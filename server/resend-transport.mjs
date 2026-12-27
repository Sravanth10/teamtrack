export function createResendTransport(config, fetchImpl = fetch) {
  return {
    async sendMail(message) {
      try {
        const payload = { from: `TeamTrack <${message.from.address}>`, to: [message.to],
          subject: message.subject, text: message.text }
        if (message.replyTo) payload.reply_to = message.replyTo
        const response = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json',
            'Idempotency-Key': message.messageId.replace(/[<>]/g, '') },
          body: JSON.stringify(payload), signal: AbortSignal.timeout(8000)
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok || typeof body.id !== 'string' || !body.id) {
          throw Object.assign(new Error('Resend did not confirm email acceptance.'), {
            provider: 'resend', status: response.status,
            resendName: body.name === 'concurrent_idempotent_requests' ? body.name : undefined
          })
        }
        return { accepted: [message.to], messageId: body.id }
      } catch (error) {
        if (error.provider === 'resend') throw error
        // Do not expose API response bodies, secrets, or message contents.
        throw Object.assign(new Error('Resend request result is unknown.'), { provider: 'resend', status: 0 })
      }
    },
    close() {}
  }
}
