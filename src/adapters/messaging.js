/**
 * Envio de códigos por e-mail e SMS.
 *
 * Interface: sendEmail({ to, subject, text }) / sendSms({ to, text }) -> Promise<void>
 *
 * "console" -> [STUB DEV] só escreve o código no log do servidor.
 * "http"    -> e-mail via Resend (RESEND_API_KEY, EMAIL_FROM) e SMS via Twilio
 *              (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM). Troque por Zenvia/SES etc. se preferir.
 */
export function consoleMessaging(log = console.log) {
  const outbox = []
  return {
    name: 'console',
    outbox, // usado pelos testes
    async sendEmail(message) { outbox.push({ channel: 'email', ...message }); log(`[DEV e-mail] para ${message.to}: ${message.text}`) },
    async sendSms(message) { outbox.push({ channel: 'sms', ...message }); log(`[DEV SMS] para ${message.to}: ${message.text}`) }
  }
}

export function httpMessaging(env) {
  const required = ['RESEND_API_KEY', 'EMAIL_FROM', ...(env.SMS_ENABLED === '1' ? ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'] : [])]
  for (const key of required) {
    if (!env[key]) throw new Error('MESSAGING_PROVIDER=http exige ' + key)
  }
  return {
    name: 'http',
    async sendEmail({ to, subject, text }) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, text })
      })
      if (!response.ok) throw new Error('Falha ao enviar e-mail')
    },
    async sendSms({ to, text }) {
      if (env.SMS_ENABLED !== '1') throw new Error('SMS desligado (SMS_ENABLED=0)')
      const auth = Buffer.from(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN).toString('base64')
      const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + auth },
        body: new URLSearchParams({ To: '+55' + to, From: env.TWILIO_FROM, Body: text })
      })
      if (!response.ok) throw new Error('Falha ao enviar SMS')
    }
  }
}

export function createMessaging(config, log) {
  if (config.messagingProvider === 'http') return httpMessaging(config.env)
  if (config.production && !config.sitePassword) {
    throw new Error('Códigos no console não são permitidos em produção aberta. Configure MESSAGING_PROVIDER=http (ou SITE_PASSWORD para pré-lançamento fechado).')
  }
  return consoleMessaging(log)
}
