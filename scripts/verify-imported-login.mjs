import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createClient } from '@supabase/supabase-js'

// Verify a newly created account without changing its password or profile.
const state = JSON.parse(await readFile('.private/stellar-onboarding/credentials.json', 'utf8'))
const row = state.rows[0]
const env = Object.fromEntries((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => /^[A-Z_]+=/.test(line)).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '')]
}))
const client = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
try {
  const login = await client.auth.signInWithPassword({ email: row.email, password: row.password })
  assert.ifError(login.error)
  assert.equal(login.data.user.id, row.userId)
  assert.equal(login.data.user.app_metadata.teamtrack_password_change_required, true)
  const status = await client.rpc('account_password_change_required')
  assert.ifError(status.error)
  assert.equal(status.data, true)
  const profile = await client.from('users').select('id,role,approved_status,team_members(team_id,teams(id,name,category,lab_id,labs(name))),lab_admins(lab_id,labs(name)))').eq('id', row.userId).single()
  assert.ifError(profile.error)
  assert.equal(profile.data.approved_status, 'approved')
  assert.equal(profile.data.role, 'member')
  assert.deepEqual(profile.data.team_members, [])
  for (const table of ['tasks', 'team_members', 'teams']) {
    const result = await client.from(table).select('id').limit(1)
    assert.ifError(result.error)
    assert.deepEqual(result.data, [])
  }
  const samePassword = await client.auth.updateUser({ password: row.password })
  assert(samePassword.error && /different|same.password/i.test(samePassword.error.message), 'Native Auth must reject reusing the temporary password')
  assert.equal((await client.rpc('account_password_change_required')).data, true)
  console.log(JSON.stringify({ temporaryLoginVerified: true, firstLoginRequirementVerified: true, embeddedProfileReadVerified: true, applicationDataBlockedUntilPasswordChange: true, samePasswordRejected: true, employeeId: row.employee_id, credentialsDisplayed: false }))
} catch (error) {
  console.error('Imported-account login verification failed:', error.code || error.message.split('\n')[0])
  process.exitCode = 1
} finally {
  await client.auth.signOut()
}
