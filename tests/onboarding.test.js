import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { getPasswordChangeRequired, validateNewPassword } from '../src/lib/onboarding.js'
import { temporaryPassword } from '../scripts/provision-stellar.mjs'

let db
const imported = '00000000-0000-4000-8000-000000000001'
const existing = '00000000-0000-4000-8000-000000000002'
before(async () => {
  db = await PGlite.create()
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, encrypted_password text, raw_app_meta_data jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.users(id uuid PRIMARY KEY, name text);
    CREATE TABLE public.tasks(id int PRIMARY KEY, body text);
    ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
    CREATE POLICY existing_profiles ON public.users FOR ALL TO authenticated USING (true) WITH CHECK (true);
    CREATE POLICY existing_tasks ON public.tasks FOR ALL TO authenticated USING (true) WITH CHECK (true);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.tasks TO authenticated;
    INSERT INTO auth.users VALUES
      ('${imported}', 'initial-password-value', '{"teamtrack_password_change_required":true,"teamtrack_import_batch":"test"}'),
      ('${existing}', 'existing-password-value', '{}');
    INSERT INTO public.users VALUES ('${imported}', 'Imported'), ('${existing}', 'Existing');
    INSERT INTO public.tasks VALUES (1,'private task');`)
  const migration = await readFile(new URL('../supabase/migrations/033_imported_account_onboarding.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration)
}, { timeout: 60000 })
after(async () => db?.close())
async function asUser(id, run) {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id])
  await db.exec('SET ROLE authenticated')
  try { return await run() } finally { await db.exec('RESET ROLE') }
}
test('existing accounts retain access; imported users can only read their own profile', async () => {
  await asUser(existing, async () => {
    assert.equal((await db.query('SELECT * FROM public.tasks')).rows.length, 1)
    assert.equal((await db.query('SELECT public.account_password_change_required() AS required')).rows[0].required, false)
  })
  await asUser(imported, async () => {
    assert.equal((await db.query('SELECT public.account_password_change_required() AS required')).rows[0].required, true)
    assert.equal((await db.query('SELECT * FROM public.users')).rows.length, 1)
    assert.equal((await db.query('SELECT * FROM public.tasks')).rows.length, 0)
    assert.equal((await db.query("UPDATE public.users SET name='changed' RETURNING *")).rows.length, 0)
    await assert.rejects(db.query("INSERT INTO public.tasks VALUES (2,'bypass')"), /row-level security/)
    await assert.rejects(db.query('SELECT * FROM auth.users'), /permission denied/)
    await assert.rejects(db.query('SELECT public.complete_imported_account_password_change()'), /permission denied/)
  })
})
test('only a changed nonempty native Auth password clears the requirement', async () => {
  await db.query('UPDATE auth.users SET encrypted_password=encrypted_password WHERE id=$1', [imported])
  await asUser(imported, async () => assert.equal((await db.query('SELECT public.account_password_change_required() AS r')).rows[0].r, true))
  await db.query("UPDATE auth.users SET encrypted_password='' WHERE id=$1", [imported])
  await asUser(imported, async () => assert.equal((await db.query('SELECT public.account_password_change_required() AS r')).rows[0].r, true))
  await db.query("UPDATE auth.users SET encrypted_password='new-native-auth-password-value' WHERE id=$1", [imported])
  await asUser(imported, async () => {
    assert.equal((await db.query('SELECT public.account_password_change_required() AS r')).rows[0].r, false)
    assert.equal((await db.query('SELECT * FROM public.tasks')).rows.length, 1)
    assert.equal((await db.query('SELECT * FROM public.users')).rows.length, 2)
  })
})
test('onboarding status checks fail closed and existing accounts need no new RPC', async () => {
  const user = { app_metadata: { teamtrack_import_batch: 'test' } }
  assert.equal(await getPasswordChangeRequired(null, { app_metadata: {} }), false)
  await assert.rejects(getPasswordChangeRequired({ rpc: async () => ({ error: { message: 'offline' } }) }, user))
  assert.equal(await getPasswordChangeRequired({ rpc: async () => ({ data: true }) }, user), true)
  assert.equal(await getPasswordChangeRequired({ rpc: async () => ({ data: false }) }, user), false)
  assert.match(validateNewPassword('short', 'short'), /12 characters/)
  assert.match(validateNewPassword('long-enough-password', 'different'), /match/)
  assert.equal(validateNewPassword('long-enough-password', 'long-enough-password'), null)
})
test('temporary credentials are unique and contain all password character groups', () => {
  const passwords = Array.from({ length: 100 }, temporaryPassword)
  assert.equal(new Set(passwords).size, 100)
  for (const password of passwords) {
    assert.equal(password.length, 22)
    for (const group of [/[A-Z]/, /[a-z]/, /[0-9]/, /[!@#$%*\-_+?]/]) assert.match(password, group)
    assert.doesNotMatch(password, /[|`\s]/)
  }
})
