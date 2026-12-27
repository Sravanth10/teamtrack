import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { projectRef } from './check-provisioning-access.mjs'

export async function managementQuery(query, readOnly = false) {
  // Reuse only the existing Supabase CLI credential; never persist or log it.
  const encoded = execFileSync('powershell.exe', ['-NoProfile', '-File', fileURLToPath(new URL('./read-supabase-cli-credential.ps1', import.meta.url))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 })
  const bytes = Buffer.from(encoded.trim(), 'base64')
  const token = bytes.includes(0) ? bytes.toString('utf16le').replace(/\0+$/, '') : bytes.toString('utf8')
  if (!token.startsWith('sbp_')) throw new Error('Unsupported cached Supabase credential format; no token was displayed.')
  const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, read_only: readOnly }), signal: AbortSignal.timeout(45000)
  })
  if (!response.ok) throw new Error(`Management SQL request failed (${response.status}); response omitted to protect credentials.`)
  return response.json()
}
if (process.argv.includes('--check')) {
  try { console.log(JSON.stringify(await managementQuery('SELECT 1 AS access_check', true))) }
  catch (error) { console.error(error.status ? `Management check failed (${error.status})` : error.message.split('\n')[0]); process.exitCode = 1 }
}
if (process.argv.includes('--apply-onboarding')) {
  try {
    const query = await readFile(new URL('../supabase/migrations/033_imported_account_onboarding.sql', import.meta.url), 'utf8')
    await managementQuery(query)
    console.log('Applied migration 033: imported-account password change requirement.')
  } catch (error) { console.error(error.message.split('\n')[0]); process.exitCode = 1 }
}
