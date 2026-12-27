import { readEmailConfig, runAbsenceEmailWorker } from '../server/absence-email.mjs'
import { createEmailTransport } from '../server/email-transport.mjs'
import { adminClient } from './check-provisioning-access.mjs'

// Local review defaults to a read-only dry run. Real sending must be explicit.
let transport
try {
  const config = readEmailConfig({ ...process.env, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || 'local-cli-client' })
  if (!config.enabled) console.log('Absence emails are disabled. No message sent.')
  else {
    const client = await adminClient()
    const dryRun = !process.argv.includes('--send')
    if (!dryRun) transport = await createEmailTransport(config)
    console.log(JSON.stringify(await runAbsenceEmailWorker({ client, transport, config, dryRun })))
  }
} catch (error) {
  console.error(error.message.split('\n')[0])
  process.exitCode = 1
} finally { transport?.close() }
