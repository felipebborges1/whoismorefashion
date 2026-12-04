/**
 * Adaptadores de pagamento.
 *
 * Interface:
 *   createCheckout({ purchase, description, returnUrl, cancelUrl, notificationUrl, stubUrl })
 *     -> Promise<{ url, providerRef }>
 *   parseWebhook(req) -> Promise<{ purchaseId, status: 'paid'|'refunded'|'failed'|'pending', providerRef } | null>
 *
 * "stub"        -> DEV: checkout simulado que aprova automaticamente. NUNCA usar em produção.
 * "mercadopago" -> Checkout Pro (Pix/cartão) via API REST. Requer MP_ACCESS_TOKEN.
 */

export function stubPayment() {
  return {
    name: 'stub',
    // [STUB DEV] Não cobra nada: manda para /pagamento/simulado, que aprova na hora.
    async createCheckout({ purchase, stubUrl }) {
      return { url: stubUrl, providerRef: 'stub-' + purchase.id }
    },
    async parseWebhook() { return null }
  }
}

export function mercadoPagoPayment(env) {
  const token = env.MP_ACCESS_TOKEN
  if (!token) throw new Error('PAYMENT_PROVIDER=mercadopago exige MP_ACCESS_TOKEN')
  const api = env.MP_API_URL || 'https://api.mercadopago.com'
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  return {
    name: 'mercadopago',
    async createCheckout({ purchase, description, returnUrl, cancelUrl, notificationUrl }) {
      const response = await fetch(api + '/checkout/preferences', {
        method: 'POST',
        headers: { ...headers, 'X-Idempotency-Key': purchase.id },
        body: JSON.stringify({
          items: [{ id: purchase.tier, title: description, quantity: 1, currency_id: 'BRL', unit_price: purchase.amount_cents / 100 }],
          external_reference: purchase.id,
          back_urls: { success: returnUrl, pending: returnUrl, failure: cancelUrl },
          auto_return: 'approved',
          notification_url: notificationUrl,
          payment_methods: { installments: 1 },
          statement_descriptor: (env.MP_STATEMENT || 'MOREFASHION').slice(0, 13)
        })
      })
      if (!response.ok) throw new Error('Mercado Pago recusou o checkout (' + response.status + ')')
      const data = await response.json()
      return { url: env.MP_SANDBOX === '1' ? data.sandbox_init_point : data.init_point, providerRef: data.id }
    },
    // Webhook: só confiamos no status depois de consultar o pagamento na API do Mercado Pago.
    async parseWebhook(req) {
      const type = req.query.type || req.query.topic || req.body?.type
      const paymentId = req.query['data.id'] || req.body?.data?.id || (type === 'payment' && req.query.id)
      if (type !== 'payment' || !paymentId) return null
      const response = await fetch(api + '/v1/payments/' + encodeURIComponent(paymentId), { headers })
      if (!response.ok) return null
      const payment = await response.json()
      const status = payment.status === 'approved' ? 'paid'
        : ['refunded', 'charged_back'].includes(payment.status) ? 'refunded'
        : ['rejected', 'cancelled'].includes(payment.status) ? 'failed' : 'pending'
      return { purchaseId: payment.external_reference, status, providerRef: String(payment.id), amount: Math.round(payment.transaction_amount * 100) }
    }
  }
}

export function createPayment(config) {
  if (config.paymentProvider === 'mercadopago') return mercadoPagoPayment(config.env)
  if (config.production && config.env.ALLOW_STUB_PAYMENTS !== '1' && !config.sitePassword) {
    throw new Error('Pagamento stub não é permitido com NODE_ENV=production. Configure PAYMENT_PROVIDER=mercadopago (ou SITE_PASSWORD para pré-lançamento fechado).')
  }
  return stubPayment()
}
