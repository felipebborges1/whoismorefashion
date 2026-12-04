import { id, HttpError, normalizeInstagram } from './util.js'
import { ELIGIBLE } from './profiles.js'
import { q } from './db.js'

const DAY = 86_400_000

/** Query das compras que liberam ranking (para usar em Promise.all/batch junto com outras leituras). */
export function accessQuery(accountId, state) {
  return q(`SELECT tier, expires_at FROM purchases WHERE account_id = ? AND state = ? AND status = 'paid'
    AND tier IN ('top25', 'lifetime')`, [accountId, state])
}

/** Converte as linhas de accessQuery no nível de acesso. Acesso pago é por conta E por estado. */
export function accessFromRows(ctx, rows) {
  if (rows.some(row => row.tier === 'lifetime')) return { limit: Infinity, unlimited: true, tier: 'lifetime' }
  if (rows.some(row => row.tier === 'top25' && row.expires_at > ctx.now())) return { limit: 25, unlimited: false, tier: 'top25' }
  return { limit: ctx.config.plans.freeLimit, unlimited: false, tier: null }
}

export async function accessFor(ctx, accountId, state) {
  if (!accountId) return accessFromRows(ctx, [])
  const { sql, args } = accessQuery(accountId, state)
  return accessFromRows(ctx, await ctx.db.all(sql, args))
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
  let target = null
  if (tier === 'boost') {
    const instagram = normalizeInstagram(handle)
    if (!instagram) throw new HttpError(400, 'Informe o @ do perfil.')
    target = await ctx.db.get(`SELECT p.id FROM profiles p WHERE p.state = :state AND p.instagram = :instagram AND ${ELIGIBLE}`,
      { state: state.slug, instagram, terms: ctx.config.terms.version })
    if (!target) throw new HttpError(404, 'Esse perfil não está no jogo. Só dá para impulsionar perfis publicados.')
  } else if ((await accessFor(ctx, accountId, state.slug)).unlimited) {
    throw new HttpError(409, 'Você já tem o ranking completo neste estado.')
  }
  const purchase = {
    id: id(12), state: state.slug, account_id: accountId, tier, amount_cents: ctx.config.prices[tier],
    provider: ctx.payment.name, target_profile_id: target?.id || null, campaign: campaign || null, created_at: ctx.now()
  }
  await ctx.db.run(`INSERT INTO purchases (id, state, account_id, tier, amount_cents, provider, target_profile_id, campaign, created_at)
    VALUES (:id, :state, :account_id, :tier, :amount_cents, :provider, :target_profile_id, :campaign, :created_at)`, purchase)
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
  if (checkout.providerRef) await ctx.db.run('UPDATE purchases SET provider_ref = ? WHERE id = ?', [checkout.providerRef, purchase.id])
  return { url: checkout.url, purchase: purchase.id }
}

export async function applyPaymentStatus(ctx, purchaseId, status, { amount } = {}) {
  const { db } = ctx
  const purchase = await db.get('SELECT * FROM purchases WHERE id = ?', [String(purchaseId || '')])
  if (!purchase) return null
  const reread = q('SELECT * FROM purchases WHERE id = ?', [purchase.id])
  let results
  if (status === 'paid') {
    if (amount != null && amount !== purchase.amount_cents) throw new HttpError(400, 'Valor pago diferente do esperado.')
    if (purchase.status === 'paid') return purchase
    const now = ctx.now()
    const expires = purchase.tier === 'top25' ? now + ctx.config.plans.top25Days * DAY : null
    // Atômico e idempotente (webhook + retorno podem chegar juntos): o impulso só soma se ESTA chamada
    // mudou o status para 'paid' — changes() devolve as linhas alteradas pelo statement anterior do batch.
    results = await db.batch([
      q("UPDATE purchases SET status = 'paid', paid_at = ?, expires_at = ? WHERE id = ? AND status != 'paid'", [now, expires, purchase.id]),
      purchase.tier === 'boost' && purchase.target_profile_id
        ? q('UPDATE profiles SET boost_remaining = boost_remaining + ? WHERE id = ? AND changes() = 1', [ctx.config.plans.boostDuels, purchase.target_profile_id])
        : null,
      reread
    ], 'write')
  } else if (status === 'refunded' && purchase.status === 'paid') {
    results = await db.batch([q("UPDATE purchases SET status = 'refunded' WHERE id = ? AND status = 'paid'", [purchase.id]), reread], 'write')
  } else if (status === 'failed' && purchase.status === 'pending') {
    results = await db.batch([q("UPDATE purchases SET status = 'failed' WHERE id = ? AND status = 'pending'", [purchase.id]), reread], 'write')
  } else {
    return purchase
  }
  return results.at(-1).rows[0]
}

export async function purchaseStatus(ctx, accountId, purchaseId) {
  const purchase = await ctx.db.get('SELECT * FROM purchases WHERE id = ?', [String(purchaseId || '')])
  if (!purchase || !accountId || purchase.account_id !== accountId) return null
  return { paid: purchase.status === 'paid', refunded: purchase.status === 'refunded', tier: purchase.tier, loginRequired: false }
}
