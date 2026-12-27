import nodemailer from 'nodemailer'

export function createGmailTransport(config) {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: config.sender, pass: config.password },
    connectionTimeout: 4000, greetingTimeout: 4000, socketTimeout: 6000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false
  })
  return {
    verify() { return transport.verify() },
    async sendMail(message) {
      let timer
      try {
        return await Promise.race([
          transport.sendMail(message),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              transport.close()
              reject(Object.assign(new Error('SMTP result unknown'), { code: 'ETIMEDOUT' }))
            }, 8000)
          })
        ])
      } finally { clearTimeout(timer) }
    },
    close() { transport.close() }
  }
}
