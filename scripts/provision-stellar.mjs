import { randomInt, randomUUID, createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { adminClient, employees, listAuthUsers } from './check-provisioning-access.mjs'
import { managementQuery } from './supabase-management.mjs'

const folder = '.private/stellar-onboarding'
const statePath = `${folder}/credentials.json`
const reportPath = `${folder}/Temporary-passwords.md`
const excludedEmployeeId = '2170725'
export function temporaryPassword() {
  const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%*-_+?']
  const all = groups.join('')
  const chars = groups.map(group => group[randomInt(group.length)])
  while (chars.length < 22) chars.push(all[randomInt(all.length)])
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}
function assert(condition, message) { if (!condition) throw new Error(message) }
async function checked(request) {
  const { data, error } = await request
  if (error) throw new Error(error.message)
  return data
}
async function save(state) {
  await writeFile(statePath, JSON.stringify(state, null, 2), { mode: 0o600 })
}
async function main() {
  assert(process.argv.includes('--execute'), 'Run with --execute to create the approved roster. No action taken.')
  execFileSync('git', ['check-ignore', statePath], { stdio: 'pipe' })
  const roster = await employees()
  const sourceDigest = createHash('sha256').update(await readFile('docs/Employees_Leaves_WFOs.xlsx')).digest('hex')
  const client = await adminClient()
  const authUsers = await listAuthUsers(client)
  const profiles = await checked(client.from('users').select('id,name,email,employee_id,role,approved_status'))
  const labs = await checked(client.from('labs').select('id,name').ilike('name', 'Stellar'))
  assert(labs.length === 1, 'Expected exactly one Stellar Build Team.')
  const teams = await checked(client.from('teams').select('id,name,is_active').eq('lab_id', labs[0].id).eq('category', 'general').ilike('name', 'Common'))
  assert(teams.length === 1 && teams[0].is_active, 'Expected one active Stellar Common space.')
  const excluded = roster.find(row => row.employee_id === excludedEmployeeId)
  const sanitha = profiles.filter(row => row.employee_id === excludedEmployeeId)
  assert(sanitha.length === 1 && sanitha[0].email.toLowerCase() === excluded.email && sanitha[0].role === 'admin', 'Existing Sanitha lead-admin account did not match. No accounts changed.')
  const preservedAccount = await checked(client.auth.admin.getUserById(sanitha[0].id))
  const preservedMemberships = await checked(client.from('team_members').select('id,team_id,email,user_id').eq('user_id', sanitha[0].id).order('id'))
  const newRows = roster.filter(row => row.employee_id !== excludedEmployeeId)
  let state
  try { state = JSON.parse(await readFile(statePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (state) {
    assert(state.sourceDigest === sourceDigest && state.teamId === teams[0].id, 'Roster or target space changed; refusing to reuse credentials.')
    assert(state.rows.length === newRows.length && newRows.every(row => state.rows.some(saved => saved.email === row.email && saved.employee_id === row.employee_id)), 'Saved roster mismatch.')
  }
  // Check all identities before any writes. Resume only accounts belonging to
  // this exact saved batch; never reset or modify an unrelated existing user.
  for (const row of newRows) {
    const auth = authUsers.filter(user => user.email?.toLowerCase() === row.email)
    const matches = profiles.filter(user => user.email?.toLowerCase() === row.email || String(user.employee_id) === row.employee_id)
    if (auth.length || matches.length) {
      assert(state && auth.length === 1 && auth[0].app_metadata?.teamtrack_import_batch === state.batchId && matches.every(profile => profile.id === auth[0].id), `Existing account conflict for employee ${row.employee_id}; no passwords will be reset.`)
    }
  }
  const installed = await managementQuery(`SELECT
    to_regprocedure('public.account_password_change_required()') IS NOT NULL AS status_function,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='teamtrack_complete_first_password_change' AND tgrelid='auth.users'::regclass AND tgenabled='O') AS password_trigger,
    EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tasks' AND policyname='Complete first login before access') AS data_gate`, true)
  assert(installed[0]?.status_function && installed[0]?.password_trigger && installed[0]?.data_gate, 'Apply migration 033 before provisioning.')
  await mkdir(folder, { recursive: true })
  if (!state) {
    state = { batchId: randomUUID(), sourceDigest, teamId: teams[0].id, labId: labs[0].id, createdAt: new Date().toISOString(), rows: newRows.map(row => ({ ...row, password: temporaryPassword(), status: 'prepared' })) }
    assert(new Set(state.rows.map(row => row.password)).size === state.rows.length, 'Temporary passwords must be unique.')
    await save(state)
  }
  for (const row of state.rows) {
    let account = authUsers.find(user => user.email?.toLowerCase() === row.email)
    if (!account) {
      const created = await checked(client.auth.admin.createUser({
        email: row.email, password: row.password, email_confirm: true,
        user_metadata: { name: row.name, employee_id: row.employee_id, role: 'member' },
        app_metadata: { teamtrack_import_batch: state.batchId, teamtrack_password_change_required: true }
      }))
      account = created.user
      assert(account?.id, `Missing newly created account for employee ${row.employee_id}`)
      authUsers.push(account)
      row.userId = account.id
      row.status = 'account created'
      await save(state)
    }
    row.userId = account.id
    const passwordAlreadyChanged = account.app_metadata?.teamtrack_password_change_required !== true
    const approved = await checked(client.from('users').update({ approved_status: 'approved', role: 'member' }).eq('id', account.id).select('id'))
    assert(approved.length === 1, `Profile approval failed for employee ${row.employee_id}`)
    const members = await checked(client.from('team_members').select('id,user_id,email').eq('team_id', state.teamId).ilike('email', row.email))
    assert(members.length <= 1 && members.every(member => !member.user_id || member.user_id === account.id), `Membership conflict for employee ${row.employee_id}`)
    if (!members.length) await checked(client.from('team_members').insert({ team_id: state.teamId, user_id: account.id, email: row.email }))
    else if (!members[0].user_id) await checked(client.from('team_members').update({ user_id: account.id }).eq('id', members[0].id))
    const verifiedProfile = await checked(client.from('users').select('id,email,employee_id,role,approved_status').eq('id', account.id).single())
    const verifiedMember = await checked(client.from('team_members').select('id').eq('team_id', state.teamId).eq('user_id', account.id))
    assert(verifiedProfile.email.toLowerCase() === row.email && String(verifiedProfile.employee_id) === row.employee_id && verifiedProfile.role === 'member' && verifiedProfile.approved_status === 'approved' && verifiedMember.length === 1, `Final verification failed for employee ${row.employee_id}`)
    row.status = passwordAlreadyChanged ? 'password already changed; do not use temporary password' : 'ready — password change required'
    await save(state)
    console.log(`Verified employee ${row.employee_id}: approved member in Stellar / Common.`)
  }
  const afterSanitha = await checked(client.auth.admin.getUserById(sanitha[0].id))
  const afterMemberships = await checked(client.from('team_members').select('id,team_id,email,user_id').eq('user_id', sanitha[0].id).order('id'))
  const afterProfile = await checked(client.from('users').select('id,name,email,employee_id,role,approved_status').eq('id', sanitha[0].id).single())
  assert(JSON.stringify(preservedAccount) === JSON.stringify(afterSanitha) && JSON.stringify(preservedMemberships) === JSON.stringify(afterMemberships) && JSON.stringify(sanitha[0]) === JSON.stringify(afterProfile), 'Sanitha preservation verification failed.')
  const line = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')
  const report = [
    '# TeamTrack — Stellar temporary login credentials', '',
    `Created: ${state.createdAt}. Build Team: Stellar. Space: Common.`, '',
    'The new first-login screen must be deployed before these accounts are used on the live site. For local review: http://127.0.0.1:3000.', '',
    'Each user signs in with the email and temporary password below, chooses a new password on screen, then can enable MFA or continue. Give each person only their own row. These passwords are sensitive; this file is excluded from Git.', '',
    'Sanitha M.A (2170725) was excluded; her existing lead-admin account, password, MFA and memberships were preserved.', '',
    '| Employee ID | Name | Email | Temporary password | Status |',
    '| --- | --- | --- | --- | --- |',
    ...state.rows.map(row => `| ${line(row.employee_id)} | ${line(row.name)} | ${line(row.email)} | ${row.status.startsWith('password already') ? 'Already changed' : '`' + row.password + '`'} | ${line(row.status)} |`), '',
    'Source: docs/Employees_Leaves_WFOs.xlsx, Employees sheet, A1:D25. No leaves or WFO records were imported.', ''
  ].join('\n')
  await writeFile(reportPath, report, { mode: 0o600 })
  state.verifiedAt = new Date().toISOString()
  await save(state)
  console.log(JSON.stringify({ verifiedAccounts: state.rows.length, sanithaPreserved: true, credentialFile: reportPath, passwordsLogged: false }))
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('/provision-stellar.mjs')) {
  main().catch(error => { console.error('Provisioning stopped:', error.message.split('\n')[0].replace(/eyJ[A-Za-z0-9_.-]+/g, '[redacted]')); process.exitCode = 1 })
}
