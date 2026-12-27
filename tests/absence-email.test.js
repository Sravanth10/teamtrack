import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { readEmailConfig, composeAbsenceEmail, classifyDeliveryError, runAbsenceEmailWorker } from '../server/absence-email.mjs'

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const member = id(1), manager = id(2), peer = id(3), stellar = id(100), workspace = id(200)
const description = '[Type: LEAVE] [Subtype: Casual Leave] [Leave ID: L-100] [Discussed With: Manager (124114)] [Approved By: Manager (124114)] Reason: Personal appointment'
let db
before(async () => {
  db = await PGlite.create()
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
    CREATE TABLE public.users(id uuid PRIMARY KEY, name text, email text, employee_id text);
    CREATE TABLE public.labs(id uuid PRIMARY KEY, name text);
    CREATE TABLE public.tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text,
      created_by uuid, description text, created_at timestamptz, leave_report_id uuid,
      leave_lab_id uuid, reported_by uuid, reported_by_name text, reported_by_employee_id text);
    CREATE POLICY unused ON public.tasks FOR ALL USING (true);
    GRANT SELECT, INSERT ON public.tasks TO authenticated, service_role;
    INSERT INTO public.users VALUES ('${member}', 'Member', 'member@example.test', '111'),
      ('${manager}', 'Manager', 'manager@example.test', '222'), ('${peer}', 'Peer', 'peer@example.test', '333');
    INSERT INTO public.labs VALUES ('${stellar}', 'Stellar');`)
  const sql = await readFile(new URL('../supabase/migrations/034_absence_email_queue.sql', import.meta.url), 'utf8')
  await db.exec(sql)
  await db.exec(sql)
}, { timeout: 60000 })
after(async () => db?.close())

async function asRole(role, user, fn) {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user || ''])
  await db.exec(`SET ROLE ${role}`)
  try { return await fn() } finally { await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claim.sub', '', false)") }
}
async function insert(report, { text = description, actor = member, subject = member, dates = ['2027-01-04', '2027-01-05'], role = 'authenticated', stamp = actor } = {}) {
  await asRole(role, actor, () => db.query(`INSERT INTO public.tasks
    (title,created_by,description,created_at,leave_report_id,leave_lab_id,reported_by,reported_by_name,reported_by_employee_id)
    SELECT 'Leave', $1, $2, value::date + time '12:00', $3, $4, $5, 'Reporter', '111'
    FROM unnest($6::text[]) value`, [subject, text, report, stellar, stamp, dates]))
}
async function getJob(report) { return (await db.query('SELECT * FROM public.absence_email_outbox WHERE report_id=$1', [report])).rows[0] }
async function claim(job, recipient = 'fixed@example.test') {
  return asRole('service_role', null, () => db.query('SELECT * FROM public.claim_absence_email($1,$2)', [job.id, recipient]))
}
async function finish(job, status, token = job.claim_token) {
  return asRole('service_role', null, () => db.query('SELECT public.finish_absence_email($1,$2,$3,$4,$5) AS saved', [job.id, token, status, null, null]))
}

test('queue is disabled by default and only new interactive leave/WFO submissions enqueue', async () => {
  await insert(id(300))
  assert.equal(await getJob(id(300)), undefined)
  await db.exec('UPDATE public.absence_email_settings SET enabled=true')
  await insert(id(301), { role: 'service_role', actor: null, stamp: member })
  await insert(id(302), { text: '[Type: HOLIDAY] [Subtype: Flexi Holidays] Reason: Festival' })
  await insert(id(303), { text: 'Legacy leave without metadata' })
  await insert(null)
  for (const n of [300, 301, 302, 303]) assert.equal(await getJob(id(n)), undefined)
})
test('multi-day member, on-behalf, and WFO reports enqueue one complete immutable snapshot each', async () => {
  await insert(id(304))
  await insert(id(305), { actor: manager, subject: member })
  await insert(id(306), { text: '[Type: WFO EXCEPTION] [Subtype: Other WFO exceptions] [Applied in Ultimatix: No] Reason: Training' })
  for (const number of [304, 305, 306]) {
    const job = await getJob(id(number))
    assert.equal(job.status, 'queued')
    assert.equal(job.subject_id, member)
    assert.equal(job.payload.days, 2)
    assert.equal(job.payload.from_date, '2027-01-04')
    assert.equal(job.payload.to_date, '2027-01-05')
    assert.equal(job.payload.subject_name, 'Member')
  }
  await insert(id(304))
  assert.equal((await db.query('SELECT * FROM public.absence_email_outbox WHERE report_id=$1', [id(304)])).rows.length, 1)
})
test('queue and delivery RPCs cannot be read, forged or used to send by members or anonymous users', async () => {
  for (const [role, user] of [['authenticated', member], ['anon', null]]) {
    await asRole(role, user, async () => {
      await assert.rejects(db.query('SELECT * FROM public.absence_email_outbox'), /permission denied/)
      await assert.rejects(db.query("UPDATE public.absence_email_settings SET enabled=true"), /permission denied/)
      await assert.rejects(db.query('SELECT * FROM public.claim_absence_email($1,$2)', [id(1), 'attacker@example.test']), /permission denied/)
      await assert.rejects(db.query('SELECT public.expire_absence_email_claims()'), /permission denied/)
      await assert.rejects(db.query('SELECT public.finish_absence_email($1,$2,$3)', [id(1), id(2), 'sent']), /permission denied/)
    })
  }
})
test('claiming is exclusive, fixes the recipient, and requires a matching token to acknowledge', async () => {
  await insert(id(310))
  const pending = await getJob(id(310))
  const first = (await claim(pending)).rows[0]
  assert.equal(first.attempts, 1)
  assert.equal(first.recipient_email, 'fixed@example.test')
  assert.equal((await claim(pending)).rows.length, 0)
  assert.equal((await finish(first, 'sent', id(999))).rows[0].saved, false)
  assert.equal((await finish(first, 'retry')).rows[0].saved, true)
  await db.query("UPDATE public.absence_email_outbox SET next_attempt_at=now() WHERE id=$1", [pending.id])
  const second = (await claim(pending, 'new-fixed@example.test')).rows[0]
  assert.equal(second.recipient_email, 'fixed@example.test')
  assert.equal(second.attempts, 2)
  assert.equal((await finish(second, 'sent')).rows[0].saved, true)
  assert.equal((await claim(pending)).rows.length, 0)
})
test('cancelled or changed reports are not sent and interrupted SMTP claims are held without automatic resend', async () => {
  await insert(id(311))
  const cancelled = await getJob(id(311))
  await db.query('DELETE FROM public.tasks WHERE leave_report_id=$1', [id(311)])
  assert.equal((await claim(cancelled)).rows.length, 0)
  assert.equal((await getJob(id(311))).status, 'cancelled')
  await insert(id(312))
  const pending = await getJob(id(312))
  await claim(pending)
  await db.query("UPDATE public.absence_email_outbox SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [pending.id])
  await asRole('service_role', null, () => db.query('SELECT public.expire_absence_email_claims()'))
  assert.equal((await getJob(id(312))).status, 'uncertain')
  assert.equal((await claim(pending)).rows.length, 0)
})
test('retry count is bounded, invalid recipient lists are rejected, and the Gmail volume cap retains queued jobs', async () => {
  await insert(id(313))
  const pending = await getJob(id(313))
  await assert.rejects(claim(pending, 'one@example.test,two@example.test'), /fixed recipient/)
  await db.query('UPDATE public.absence_email_outbox SET attempts=4 WHERE id=$1', [pending.id])
  const finalAttempt = (await claim(pending)).rows[0]
  await finish(finalAttempt, 'retry')
  assert.equal((await getJob(id(313))).status, 'failed')
  await db.exec(`INSERT INTO public.absence_email_outbox (report_id,subject_id,payload,status,sent_at)
    SELECT gen_random_uuid(), '${member}', '{}', 'sent', now() FROM generate_series(1,100)`)
  await insert(id(314))
  assert.equal((await claim(await getJob(id(314)))).rows.length, 0)
  assert.equal((await getJob(id(314))).status, 'queued')
})

const env = { ABSENCE_EMAIL_ENABLED: 'true', GMAIL_SENDER: 'teamtrack.sender@gmail.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop',
  GMAIL_NOTIFICATION_TO: 'fixed@example.test', SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-only' }
const config = readEmailConfig(env)
function sampleJob() {
  return { id: id(400), report_id: id(401), claim_token: id(402), recipient_email: 'fixed@example.test', payload: {
    subject_name: 'Member\r\nBcc: injected@example.test', employee_id: '123', subject_email: 'member@example.test', lab_name: 'Stellar',
    description, reported_by_name: 'Manager', reported_by_employee_id: '456', from_date: '2027-01-04', to_date: '2027-01-05', days: 2
  } }
}
test('server configuration is disabled by default and rejects recipient lists or ordinary Gmail passwords', () => {
  assert.deepEqual(readEmailConfig({}), { enabled: false })
  assert.equal(config.password, 'abcdefghijklmnop')
  assert.throws(() => readEmailConfig({ ...env, GMAIL_NOTIFICATION_TO: 'a@example.test,b@example.test' }), /one fixed email/)
  assert.throws(() => readEmailConfig({ ...env, GMAIL_APP_PASSWORD: 'regular-password' }), /App Password/)
  assert.throws(() => readEmailConfig({ ...env, GMAIL_SENDER: 'other@example.test' }), /dedicated Gmail/)
})
test('email uses the server recipient, has report-level details, and cannot inject headers, HTML, attachments or URLs', () => {
  const message = composeAbsenceEmail(sampleJob(), config)
  assert.equal(message.to, config.recipient)
  assert.equal(message.from.address, config.sender)
  assert(!/[\r\n]/.test(message.subject))
  assert.match(message.text, /Working days: 2/)
  assert.match(message.text, /Reported by: Manager \(456\)/)
  assert.match(message.text, /does not grant leave approval/)
  assert.equal(message.disableFileAccess, true)
  assert.equal(message.disableUrlAccess, true)
  assert.equal(message.html, undefined)
  assert.equal(message.attachments, undefined)
})
test('SMTP errors distinguish definite rejection from an uncertain DATA result', () => {
  assert.equal(classifyDeliveryError({ responseCode: 450 }).status, 'retry')
  assert.equal(classifyDeliveryError({ responseCode: 550 }).status, 'failed')
  assert.equal(classifyDeliveryError({ code: 'EAUTH' }).status, 'failed')
  assert.equal(classifyDeliveryError({ code: 'ETIMEDOUT', command: 'CONN' }).status, 'retry')
  assert.equal(classifyDeliveryError({ code: 'ETIMEDOUT', command: 'DATA' }).status, 'uncertain')
})

function mockClient({ claimable = true, failFinish = false } = {}) {
  const calls = []
  const job = sampleJob()
  return { calls, from() { return { select() { return this }, in() { return this }, lte() { return this }, order() { return this }, async limit() { return { data: [job] } } } },
    async rpc(name, args) {
      calls.push({ name, args })
      if (name === 'claim_absence_email') return { data: claimable ? [job] : [] }
      if (name === 'finish_absence_email' && failFinish) return { error: { message: 'offline' } }
      return { data: true }
    }
  }
}
test('worker sends after an exclusive claim, acknowledges success, and never changes the saved report', async () => {
  const client = mockClient()
  const messages = []
  const result = await runAbsenceEmailWorker({ client, config, transport: { async sendMail(message) { messages.push(message); return { accepted: [message.to], messageId: 'message-id' } } } })
  assert.equal(messages.length, 1)
  assert.equal(result.sent, 1)
  assert.equal(client.calls.find(call => call.name === 'finish_absence_email').args.p_status, 'sent')
  assert.equal(client.calls.find(call => call.name === 'claim_absence_email').args.p_recipient, config.recipient)
})
test('dry runs, disabled configuration, and another worker’s claim do not send mail', async () => {
  const client = mockClient()
  const transport = { async sendMail() { assert.fail('Unexpected email') } }
  assert.equal((await runAbsenceEmailWorker({ client, config, transport, dryRun: true })).queued, 1)
  assert.equal(client.calls.length, 0)
  await runAbsenceEmailWorker({ client: null, config: { enabled: false }, transport })
  await runAbsenceEmailWorker({ client: mockClient({ claimable: false }), config, transport })
})
test('worker holds ambiguous SMTP sends and does not resend when database acknowledgement fails', async () => {
  const client = mockClient()
  const result = await runAbsenceEmailWorker({ client, config, transport: { async sendMail() { throw { code: 'ETIMEDOUT', command: 'DATA' } } } })
  assert.equal(result.uncertain, 1)
  const failedClient = mockClient({ failFinish: true })
  let sends = 0
  await assert.rejects(runAbsenceEmailWorker({ client: failedClient, config, transport: { async sendMail() { sends++; return { accepted: [config.recipient] } } } }), /Database operation failed/)
  assert.equal(sends, 1)
})
