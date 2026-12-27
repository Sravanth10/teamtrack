import { createClient } from '@supabase/supabase-js'
import { readEmailConfig, runAbsenceEmailWorker } from '../../server/absence-email.mjs'
import { createEmailTransport } from '../../server/email-transport.mjs'

export default async () => {
  let transport
  try {
    const config = readEmailConfig()
    if (!config.enabled) return
    const client = createClient(config.url, config.key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(3000) }) }
    })
    transport = await createEmailTransport(config)
    const result = await runAbsenceEmailWorker({ client, transport, config })
    console.log('Absence email worker:', JSON.stringify(result))
  } catch {
    // Never put email credentials, provider responses, leave reasons or recipient
    // details in Netlify logs. The private outbox records safe result codes.
    console.error('Absence email worker stopped. Check server settings and the private delivery queue.')
  } finally { transport?.close() }
}

// Disabled template: this directory is not included in Netlify's functions deployment.
// Move to netlify/functions only when email delivery is explicitly enabled and tested.
export const config = { schedule: '* * * * *' }
