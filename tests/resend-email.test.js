import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readEmailConfig, composeAbsenceEmail, classifyDeliveryError } from '../server/absence-email.mjs'
import { createResendTransport } from '../server/resend-transport.mjs'
import { createEmailTransport } from '../server/email-transport.mjs'

const env = { ABSENCE_EMAIL_ENABLED: 'true', EMAIL_PROVIDER: 'resend',
  EMAIL_NOTIFICATION_TO: 'fixed@example.test', EMAIL_REPLY_TO: 'sender@gmail.com',
  RESEND_DOMAIN: 'registered.example.test', RESEND_FROM_EMAIL: 'notifications@registered.example.test',
  RESEND_API_KEY: 're_example_test_key', SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-only' }
const config = readEmailConfig(env)
const job = { id: 'job-uuid', report_id: 'report-uuid', recipient_email: config.recipient, payload: {
  subject_name: 'Member', employee_id: '123', subject_email: 'member@example.test', lab_name: 'Stellar',
  description: '[Type: LEAVE] [Subtype: Casual Leave] Reason: Appointment', from_date: '2027-01-04', to_date: '2027-01-05', days: 2
} }

test('Resend setup requires a domain sender and key while Gmail credentials are unnecessary', async () => {
  assert.equal(config.provider, 'resend')
  assert.equal(config.sender, env.RESEND_FROM_EMAIL)
  assert.equal(config.replyTo, env.EMAIL_REPLY_TO)
  assert.equal(config.password, undefined)
  for (const changes of [{ RESEND_API_KEY: '' }, { RESEND_DOMAIN: '' }, { RESEND_FROM_EMAIL: 'sender@gmail.com' }, { EMAIL_REPLY_TO: 'bad address' }, { EMAIL_PROVIDER: 'unknown' }]) {
    assert.throws(() => readEmailConfig({ ...env, ...changes }))
  }
  const transport = await createEmailTransport(config)
  assert.equal(typeof transport.sendMail, 'function')
  transport.close()
})
test('Resend sends via HTTPS with a stable idempotency key, fixed recipient and Gmail Reply-To', async () => {
  const calls = []
  const transport = createResendTransport(config, async (url, options) => {
    calls.push({ url, options })
    return { ok: true, status: 200, json: async () => ({ id: 'resend-email-id' }) }
  })
  const message = composeAbsenceEmail(job, config)
  assert.deepEqual(await transport.sendMail(message), { accepted: [config.recipient], messageId: 'resend-email-id' })
  await transport.sendMail(message)
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(calls[0].options.headers['Idempotency-Key'], calls[1].options.headers['Idempotency-Key'])
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${env.RESEND_API_KEY}`)
  const body = JSON.parse(calls[0].options.body)
  assert.deepEqual(body.to, [config.recipient])
  assert.equal(body.reply_to, env.EMAIL_REPLY_TO)
  assert.equal(body.from, `TeamTrack <${env.RESEND_FROM_EMAIL}>`)
  assert.equal(body.attachments, undefined)
  assert.equal(body.html, undefined)
  assert(!calls[0].options.body.includes(env.RESEND_API_KEY))
})
test('Resend holds unknown outcomes, retries explicit throttling and fails permanent rejections without exposing response data', async () => {
  for (const [status, expected] of [[429, 'retry'], [403, 'failed'], [401, 'failed'], [500, 'uncertain'], [503, 'uncertain']]) {
    const transport = createResendTransport(config, async () => ({ ok: false, status, json: async () => ({ message: 'private provider response' }) }))
    await assert.rejects(transport.sendMail(composeAbsenceEmail(job, config)), error => {
      assert.equal(classifyDeliveryError(error).status, expected)
      assert(!error.message.includes('private provider response'))
      return true
    })
  }
  const timeout = createResendTransport(config, async () => { throw new Error('network timeout') })
  await assert.rejects(timeout.sendMail(composeAbsenceEmail(job, config)), error => classifyDeliveryError(error).status === 'uncertain')
  const noId = createResendTransport(config, async () => ({ ok: true, status: 200, json: async () => ({}) }))
  await assert.rejects(noId.sendMail(composeAbsenceEmail(job, config)), error => classifyDeliveryError(error).status === 'uncertain')
})
