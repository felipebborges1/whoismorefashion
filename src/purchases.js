import { id, HttpError, normalizeInstagram } from './util.js'
import { ELIGIBLE } from './profiles.js'

const DAY = 86_400_000

/** Acesso pago é por conta E por estado. */
export function accessFor(ctx, accountId, state) {
  const free = { limit: ctx.config.plans.freeLimit, unlimited: false, tier: null }
  if (!accountId) return free
  const rows = ctx.db.prepare(`SELECT tier, expires_at FROM purchases WHERE account_id = ? AND state = ? AND status = 'paid'
    AND tier IN ('top25', 'lifetime')`).all(accountId, state)
  if (rows.some(row => row.tier === 'lifetime')) return { limit: Infinity, unlimited: true, tier: 'lifetime' }
  if (rows.some(row => row.tier === 'top25' && row.expires_at > ctx.now())) return { limit: 25, unlimited: false, tier: 'top25' }
  return free
}

const descriptions = {
  top25: state => `${state.displayName} · Ranking Top 25 (${30} dias)`,
  lifetime: state => `${state.displayName} · Ranking completo vitalício`,
  boost: state => `${state.displayName} · Impulso de 50 duelos`
}

export async function startCheckout(ctx, req, { accountId, tier, handle, campaign }) {
  const state = req.state
  if (!accountId) throw new HttpError(401, 'Entre na sua conta para comprar.')
  if (!['top25', 'lifetime', 'boost'].includes(tier)) throw new HttpError(400, 'Plano inválido.')
  const access = accessFor(ctx, accountId, state.slug)
  if (tier !== 'boost' && access.unlimited) throw new HttpError(409, 'Você já tem o ranking completo neste estado.')
  let target = null
  if (tier === 'boost') {
    const instagram = normalizeInstagram(handle)
    if (!instagram) throw new HttpError(400, 'Informe o @ do perfil.')
    target = ctx.db.prepare(`SELECT p.id FROM profiles p WHERE p.state = :state AND p.instagram = :instagram AND ${ELIGIBLE}`)
      .get({ state: state.slug, instagram, terms: ctx.config.terms.version })
    if (!target) throw new HttpError(404, 'Esse perfil não está no jogo. Só dá para impulsionar perfis publicados.')
  }
  const purchase = {
    id: id(12), state: state.slug, account_id: accountId, tier, amount_cents: ctx.config.prices[tier],
    provider: ctx.payment.name, target_profile_id: target?.id || null, campaign: campaign || null, created_at: ctx.now()
  }
  ctx.db.prepare(`INSERT INTO purchases (id, state, account_id, tier, amount_cents, provider, target_profile_id, campaign, created_at)
    VALUES (:id, :state, :account_id, :tier, :amount_cents, :provider, :target_profile_id, :campaign, :created_at)`).run(purchase)
  const origin = req.protocol + '://' + req.get('host')
  const base = origin + req.base
  const checkout = await ctx.payment.createCheckout({
    purchase,
    description: descriptions[tier](state),
    returnUrl: `${base}/ranking?pagamento=retorno&compra=${purchase.id}`,
    cancelUrl: `${base}/planos?pagamento=cancelado`,
    notificationUrl: `${origin}/api/webhooks/mercadopago`,
    stubUrl: `${req.base}/pagamento/simulado?compra=${purchase.id}`
  })
  ctx.db.prepare('UPDATE purchases SET provider_ref = ? WHERE id = ?').run(checkout.providerRef || null, purchase.id)
  return { url: checkout.url, purchase: purchase.id }
}

export function applyPaymentStatus(ctx, purchaseId, status, { amount } = {}) {
  const { db } = ctx
  const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(String(purchaseId || ''))
  if (!purchase) return null
  if (status === 'paid') {
    if (amount != null && amount !== purchase.amount_cents) throw new HttpError(400, 'Valor pago diferente do esperado.')
    if (purchase.status === 'paid') return purchase
    db.tx(() => {
      const now = ctx.now()
      const expires = purchase.tier === 'top25' ? now + ctx.config.plans.top25Days * DAY : null
      db.prepare("UPDATE purchases SET status = 'paid', paid_at = ?, expires_at = ? WHERE id = ?").run(now, expires, purchase.id)
      if (purchase.tier === 'boost' && purchase.target_profile_id) {
        db.prepare('UPDATE profiles SET boost_remaining = boost_remaining + ? WHERE id = ?').run(ctx.config.plans.boostDuels, purchase.target_profile_id)
      }
    })
  } else if (status === 'refunded' && purchase.status === 'paid') {
    db.prepare("UPDATE purchases SET status = 'refunded' WHERE id = ?").run(purchase.id)
  } else if (status === 'failed' && purchase.status === 'pending') {
    db.prepare("UPDATE purchases SET status = 'failed' WHERE id = ?").run(purchase.id)
  }
  return db.prepare('SELECT * FROM purchases WHERE id = ?').get(purchase.id)
}

export function purchaseStatus(ctx, accountId, purchaseId) {
  const purchase = ctx.db.prepare('SELECT * FROM purchases WHERE id = ?').get(String(purchaseId || ''))
  if (!purchase || !accountId || purchase.account_id !== accountId) return null
  return { paid: purchase.status === 'paid', refunded: purchase.status === 'refunded', tier: purchase.tier, loginRequired: false }
}
