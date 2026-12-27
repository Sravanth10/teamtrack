const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/
const isEmail = value => typeof value === 'string' && value.length <= 254 && emailPattern.test(value)
const header = value => String(value || '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 120)

export function readEmailConfig(env = process.env) {
  if (env.ABSENCE_EMAIL_ENABLED !== 'true') return { enabled: false }
  const provider = (env.EMAIL_PROVIDER || 'gmail').trim().toLowerCase()
  if (!['gmail', 'resend'].includes(provider)) throw new Error('EMAIL_PROVIDER must be gmail or resend.')
  const recipient = (env.EMAIL_NOTIFICATION_TO || env.GMAIL_NOTIFICATION_TO)?.trim().toLowerCase()
  if (!isEmail(recipient)) throw new Error('EMAIL_NOTIFICATION_TO must contain one fixed email address.')
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Server Supabase credentials are missing.')
  const replyTo = env.EMAIL_REPLY_TO?.trim().toLowerCase()
  if (replyTo && !isEmail(replyTo)) throw new Error('EMAIL_REPLY_TO must contain one email address.')
  if (provider === 'resend') {
    const sender = env.RESEND_FROM_EMAIL?.trim().toLowerCase()
    const domain = env.RESEND_DOMAIN?.trim().toLowerCase()
    if (!isEmail(sender) || !domain || sender.split('@')[1] !== domain || ['gmail.com', 'resend.dev'].includes(domain)) {
      throw new Error('Set RESEND_DOMAIN to your verified hostname and RESEND_FROM_EMAIL to an address on that hostname.')
    }
    if (!/^re_[A-Za-z0-9_-]{8,}$/.test(env.RESEND_API_KEY || '')) throw new Error('Set the Resend API key in the private server settings.')
    return { enabled: true, provider, sender, recipient, replyTo, apiKey: env.RESEND_API_KEY,
      url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY }
  }
  const sender = env.GMAIL_SENDER?.trim().toLowerCase()
  const password = env.GMAIL_APP_PASSWORD?.replace(/\s/g, '')
  if (!isEmail(sender) || !sender.endsWith('@gmail.com')) throw new Error('GMAIL_SENDER must be the dedicated Gmail address.')
  if (!password || !/^[A-Za-z0-9]{16}$/.test(password)) throw new Error('Set a valid 16-character Gmail App Password on the server.')
  return { enabled: true, provider, sender, recipient, password, replyTo, url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY }
}

function metadata(description = '') {
  const reason = description.match(/(?:^|\s)Reason:\s*([\s\S]*)$/i)
  const tags = reason ? description.slice(0, reason.index) : description
  const read = label => tags.match(new RegExp(`\\[${label}:\\s*([^\\]]+)\\]`, 'i'))?.[1].trim() || ''
  return { type: read('Type'), subtype: read('Subtype'), leaveId: read('Leave ID'),
    discussed: read('Discussed With'), approved: read('Approved By'), ultimatix: read('Applied in Ultimatix'), reason: reason?.[1].trim() || '' }
}

export function composeAbsenceEmail(job, config) {
  const data = job.payload
  const details = metadata(data.description)
  if (!['LEAVE', 'WFO EXCEPTION'].includes(details.type.toUpperCase())) throw new Error('Unsupported absence type.')
  if (!isEmail(job.recipient_email)) throw new Error('The claimed job has no valid fixed recipient.')
  const type = details.type.toUpperCase() === 'LEAVE' ? 'Leave' : 'WFO exception'
  const lines = [
    `A ${type.toLowerCase()} report was recorded in TeamTrack.`, '',
    `Employee: ${data.subject_name || data.subject_email}`,
    `Employee ID: ${data.employee_id || 'Not provided'}`,
    `Email: ${data.subject_email || 'Not provided'}`,
    `Build Team: ${data.lab_name}`,
    `Type: ${type}`, `Category: ${details.subtype || 'Not provided'}`,
    `From: ${data.from_date}`, `To: ${data.to_date}`, `Working days: ${data.days}`
  ]
  if (details.leaveId) lines.push(`Leave ID: ${details.leaveId}`)
  if (details.ultimatix) lines.push(`Applied in Ultimatix: ${details.ultimatix}`)
  if (details.discussed) lines.push(`Discussed with: ${details.discussed}`)
  if (details.approved) lines.push(`Approved by (as reported): ${details.approved}`)
  if (data.reported_by_name) lines.push(`Reported by: ${data.reported_by_name}${data.reported_by_employee_id ? ` (${data.reported_by_employee_id})` : ''}`)
  lines.push('', `Reason / Description: ${details.reason || 'Not provided'}`, '',
    'This is an automated notification of a recorded report; it does not grant leave approval.',
    `TeamTrack reference: ${job.report_id}`)
  return {
    from: { name: 'TeamTrack', address: config.sender }, to: job.recipient_email,
    replyTo: config.replyTo,
    subject: `[TeamTrack] ${type} reported — ${header(data.subject_name || data.employee_id)} (${data.from_date} to ${data.to_date})`,
    text: lines.join('\n'), messageId: `<teamtrack-absence-${job.id}@gmail.com>`,
    disableFileAccess: true, disableUrlAccess: true
  }
}

export function classifyDeliveryError(error) {
  if (error?.provider === 'resend') {
    if (error.status === 429 || (error.status === 409 && error.resendName === 'concurrent_idempotent_requests')) return { status: 'retry', code: 'RESEND_THROTTLED' }
    if (error.status >= 400 && error.status < 500) return { status: 'failed', code: `RESEND_HTTP_${error.status}` }
    return { status: 'uncertain', code: 'RESEND_RESULT_UNKNOWN' }
  }
  const responseCode = Number(error?.responseCode)
  if (responseCode >= 400 && responseCode < 500) return { status: 'retry', code: `SMTP_${responseCode}` }
  if (responseCode >= 500 && responseCode < 600) return { status: 'failed', code: `SMTP_${responseCode}` }
  if (error?.code === 'EAUTH') return { status: 'failed', code: 'GMAIL_AUTH_FAILED' }
  if (['CONN', 'GREETING', 'STARTTLS', 'AUTH', 'AUTH LOGIN', 'AUTH PLAIN', 'MAIL FROM', 'RCPT TO'].includes(error?.command)) {
    return { status: 'retry', code: 'SMTP_CONNECTION_FAILED' }
  }
  return { status: 'uncertain', code: 'SMTP_RESULT_UNKNOWN' }
}

async function rpc(client, name, args) {
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(`Database operation failed: ${name}`)
  return data
}

export async function runAbsenceEmailWorker({ client, transport, config, dryRun = false, now = Date.now }) {
  if (!config.enabled) return { enabled: false, sent: 0 }
  const started = now()
  const result = { enabled: true, sent: 0, retry: 0, failed: 0, uncertain: 0, cancelledOrClaimed: 0 }
  if (!dryRun) await rpc(client, 'expire_absence_email_claims')
  const { data: jobs, error } = await client.from('absence_email_outbox')
    .select('id,report_id,payload,status').in('status', ['queued', 'retry'])
    .lte('next_attempt_at', new Date(now()).toISOString()).order('created_at').limit(3)
  if (error) throw new Error('Unable to read the absence email queue. Apply migration 034 first.')
  if (dryRun) return { enabled: true, dryRun: true, queued: jobs.length, wouldSendTo: config.recipient }
  for (const pending of jobs) {
    if (now() - started >= 10000) break
    const claimed = await rpc(client, 'claim_absence_email', { p_id: pending.id, p_recipient: config.recipient })
    const job = claimed?.[0]
    if (!job) { result.cancelledOrClaimed++; continue }
    let delivery
    try {
      const message = composeAbsenceEmail(job, config)
      const info = await transport.sendMail(message)
      if (!info.accepted?.some(address => String(address).toLowerCase() === job.recipient_email.toLowerCase())) {
        delivery = { status: 'failed', code: 'RECIPIENT_REJECTED' }
      } else {
        delivery = { status: 'sent', messageId: info.messageId || message.messageId }
      }
    } catch (error) {
      delivery = classifyDeliveryError(error)
    }
    // If this acknowledgement fails, leave the lease in place. A later run
    // changes it to uncertain instead of repeating a possibly accepted email.
    const recorded = await rpc(client, 'finish_absence_email', {
      p_id: job.id, p_claim_token: job.claim_token, p_status: delivery.status,
      p_error_code: delivery.code || null, p_message_id: delivery.messageId || null
    })
    if (!recorded) throw new Error('Delivery acknowledgement was not recorded; inspect the queue before resending.')
    result[delivery.status]++
  }
  return result
}
