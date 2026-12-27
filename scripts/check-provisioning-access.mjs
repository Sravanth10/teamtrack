import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import ExcelJS from 'exceljs'

export const projectRef = 'yegspuedcdzywmdgooyx'
export const cli = 'C:/Users/SRAVANTHMIRTIPATI/AppData/Local/npm-cache/_npx/aa8e5c70f9d8d161/node_modules/supabase/dist/supabase.js'
export async function adminClient() {
  let output
  try {
    output = execFileSync(process.execPath, [cli, 'projects', 'api-keys', '--project-ref', projectRef, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 })
  } catch {
    throw new Error('The signed-in Supabase CLI could not retrieve project admin access. No credentials were displayed.')
  }
  const keys = JSON.parse(output)
  const serviceKey = keys.find(k => k.name === 'service_role')?.api_key
  if (!serviceKey) throw new Error('Supabase service-role access unavailable.')
  return createClient(`https://${projectRef}.supabase.co`, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
}
export async function employees() {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile('docs/Employees_Leaves_WFOs.xlsx')
  const sheet = workbook.worksheets[0]
  const text = c => String(c.value?.text ?? c.value ?? '').trim()
  const rows = []
  for (let n = 2; n <= sheet.rowCount; n++) {
    const r = sheet.getRow(n)
    if (!text(r.getCell(2)) && !text(r.getCell(3)) && !text(r.getCell(4))) continue
    rows.push({ employee_id: text(r.getCell(2)), name: text(r.getCell(3)), email: text(r.getCell(4)).toLowerCase(), row: n })
  }
  for (const field of ['employee_id', 'email']) {
    if (new Set(rows.map(r => r[field])).size !== rows.length) throw new Error(`Duplicate ${field}`)
  }
  if (rows.some(r => !r.name || !r.employee_id || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email))) throw new Error('Incomplete employee data')
  if (rows.length !== 24 || rows.filter(r => r.employee_id === '2170725').length !== 1) throw new Error('Unexpected source roster')
  return rows
}
export async function listAuthUsers(client) {
  const result = []
  for (let page = 1; ; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error
    result.push(...data.users)
    if (data.users.length < 1000) return result
  }
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/check-provisioning-access.mjs')) {
  try {
    console.log(JSON.stringify({ cliAvailable: existsSync(cli), environmentVariableNames: readFileSync('.env', 'utf8').split(/\r?\n/).filter(l => /^[A-Za-z_]+=/.test(l)).map(l => l.split('=')[0]) }))
    const roster = await employees()
    const client = await adminClient()
    const auth = await listAuthUsers(client)
    const profiles = await client.from('users').select('id,name,email,employee_id,role,approved_status')
    if (profiles.error) throw profiles.error
    const labs = await client.from('labs').select('id,name').ilike('name', 'Stellar')
    if (labs.error) throw labs.error
    if (labs.data.length !== 1) throw new Error('Expected exactly one Stellar build team')
    const teams = await client.from('teams').select('id,name,lab_id,is_active').eq('lab_id', labs.data[0].id).eq('category', 'general').ilike('name', 'Common')
    if (teams.error) throw teams.error
    const matches = roster.map(r => ({ ...r, profiles: profiles.data.filter(p => p.email?.toLowerCase() === r.email || String(p.employee_id) === r.employee_id).map(p => ({ id: p.id, role: p.role, employee_id: p.employee_id, approved_status: p.approved_status })), authMatches: auth.filter(u => u.email?.toLowerCase() === r.email).map(u => ({ id: u.id })) }))
    console.log(JSON.stringify({ rosterCount: roster.length, newCount: matches.filter(r => r.employee_id !== '2170725').length, stellar: labs.data, general: teams.data, existingMatches: matches.filter(r => r.profiles.length || r.authMatches.length), gmailRows: roster.filter(r => r.email.endsWith('@gmail.com')).map(r => ({ row: r.row, name: r.name })), unexpectedConflicts: matches.filter(r => r.employee_id !== '2170725' && (r.profiles.length || r.authMatches.length)) }, null, 2))
  } catch (error) {
    console.error('Read-only provisioning check failed:', error.message?.replace(/eyJ[A-Za-z0-9_.-]+/g, '[redacted]'))
    process.exitCode = 1
  }
}
