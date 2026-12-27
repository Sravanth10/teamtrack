export async function createEmailTransport(config) {
  if (config.provider === 'resend') {
    const { createResendTransport } = await import('./resend-transport.mjs')
    return createResendTransport(config)
  }
  const { createGmailTransport } = await import('./gmail-transport.mjs')
  return createGmailTransport(config)
}
