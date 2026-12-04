import { HttpError, safeEqual } from './util.js'
import { ensureSession, setCookie } from './sessions.js'
import { withdrawProfile, countEligible } from './profiles.js'
import { settle } from './game.js'

export function requireAdmin(req) {
  if (!req.session?.admin) throw new HttpError(401, 'Acesso restrito.')
}

export function adminLogin(ctx, req, res, password) {
  if (!ctx.config.adminPassword) throw new HttpError(503, 'Defina ADMIN_PASSWORD para usar o painel.')
  if (!safeEqual(String(password || ''), ctx.config.adminPassword)) throw new HttpError(401, 'Senha incorreta.')
  ensureSession(ctx, req, res, { rotate: true, admin: 1 })
  return { ok: true }
}

export function adminLogout(ctx, req, res) {
  if (req.session) ctx.db.prepare('UPDATE sessions SET admin = 0 WHERE id = ?').run(req.session.id)
  setCookie(req, res, 'sid', '', 0)
  return { ok: true }
}

const mask = value => value ? String(value).replace(/^(.{2}).*(.{2})$/, '$1•••$2') : null

export function overview(ctx, stateFilter) {
  const { db } = ctx
  const where = stateFilter && stateFilter !== 'all' ? stateFilter : null
  const clause = column => (where ? ` AND ${column} = :state` : '')
  const params = where ? { state: where } : {}
  for (const state of ctx.config.states) if (!where || state.slug === where) settle(ctx, state)
  const media = photo => (photo ? '/media/' + photo : null)
  return {
    termsVersion: ctx.config.terms.version,
    states: ctx.config.states.map(state => ({ slug: state.slug, uf: state.uf, displayName: state.displayName, published: countEligible(ctx, state.slug) })),
    review: db.prepare(`SELECT id, state, instagram, email, phone, cpf_name, adult, terms_version, terms_accepted_at, pending_photo_id, created_at
      FROM profiles WHERE status = 'review'${clause('state')} ORDER BY created_at`).all(params)
      .map(row => ({ ...row, email: mask(row.email), phone: mask(row.phone), photo: media(row.pending_photo_id) })),
    photoUpdates: db.prepare(`SELECT id, state, instagram, photo_id, pending_photo_id FROM profiles
      WHERE status = 'approved' AND pending_photo_id IS NOT NULL${clause('state')}`).all(params)
      .map(row => ({ ...row, photo: media(row.photo_id), pending: media(row.pending_photo_id) })),
    published: db.prepare(`SELECT id, state, instagram, photo_id, rating, wins, losses, boost_remaining, is_seed, terms_version FROM profiles
      WHERE status = 'approved'${clause('state')} ORDER BY state, rating DESC LIMIT 300`).all(params)
      .map(row => ({ ...row, rating: Math.round(row.rating), photo: media(row.photo_id), currentTerms: row.terms_version === ctx.config.terms.version })),
    nominations: db.prepare(`SELECT n.id, n.state, n.instagram, n.status, n.created_at, COUNT(*) OVER (PARTITION BY n.state, n.instagram) AS times
      FROM nominations n WHERE n.status IN ('new', 'invited')${clause('n.state')} ORDER BY n.created_at DESC LIMIT 200`).all(params),
    removals: db.prepare(`SELECT * FROM removal_requests WHERE status = 'new'${clause('state')} ORDER BY created_at`).all(params),
    prizes: db.prepare(`SELECT r.state, r.day, r.prize_cents, r.prize_paid, p.instagram, r.prize_wins FROM daily_results r
      LEFT JOIN profiles p ON p.id = r.prize_winner_id WHERE r.prize_winner_id IS NOT NULL${clause('r.state')} ORDER BY r.day DESC LIMIT 60`).all(params),
    purchases: db.prepare(`SELECT pu.id, pu.state, pu.tier, pu.amount_cents, pu.status, pu.provider, pu.created_at, a.username FROM purchases pu
      JOIN accounts a ON a.id = pu.account_id WHERE 1 = 1${clause('pu.state')} ORDER BY pu.created_at DESC LIMIT 50`).all(params)
  }
}

export function adminAction(ctx, body) {
  const { db } = ctx
  const { kind, action } = body
  const target = String(body.id || '')
  if (kind === 'profile') {
    const profile = db.prepare('SELECT * FROM profiles WHERE id = ?').get(target)
    if (!profile) throw new HttpError(404, 'Perfil não encontrado.')
    if (action === 'approve') {
      // Trava de consentimento: sem 18+, termo atual e foto enviada pela própria pessoa, não publica.
      if (profile.status !== 'review') throw new HttpError(409, 'Perfil não está em revisão.')
      if (!profile.adult || profile.terms_version !== ctx.config.terms.version) throw new HttpError(409, 'Falta verificação 18+ ou aceite do termo atual.')
      const photo = profile.pending_photo_id || profile.photo_id
      if (!photo) throw new HttpError(409, 'Perfil sem foto.')
      db.prepare("UPDATE profiles SET status = 'approved', photo_id = ?, pending_photo_id = NULL, reviewed_at = ? WHERE id = ?").run(photo, ctx.now(), profile.id)
      db.prepare("UPDATE nominations SET status = 'joined' WHERE state = ? AND instagram = ?").run(profile.state, profile.instagram)
    } else if (action === 'reject') {
      withdrawProfile(ctx, profile.id, 'rejected')
    } else if (action === 'unpublish') {
      withdrawProfile(ctx, profile.id, 'withdrawn')
    } else if (action === 'approve-photo') {
      if (!profile.pending_photo_id) throw new HttpError(409, 'Sem foto nova.')
      db.tx(() => {
        if (profile.photo_id) db.prepare('DELETE FROM photos WHERE id = ?').run(profile.photo_id)
        db.prepare('UPDATE profiles SET photo_id = pending_photo_id, pending_photo_id = NULL WHERE id = ?').run(profile.id)
      })
    } else if (action === 'reject-photo') {
      if (profile.pending_photo_id) db.prepare('DELETE FROM photos WHERE id = ?').run(profile.pending_photo_id)
      db.prepare('UPDATE profiles SET pending_photo_id = NULL WHERE id = ?').run(profile.id)
    } else throw new HttpError(400, 'Ação inválida.')
  } else if (kind === 'nomination') {
    if (!['invited', 'dismissed'].includes(action)) throw new HttpError(400, 'Ação inválida.')
    const row = db.prepare('SELECT state, instagram FROM nominations WHERE id = ?').get(target)
    if (!row) throw new HttpError(404, 'Indicação não encontrada.')
    db.prepare("UPDATE nominations SET status = ? WHERE state = ? AND instagram = ? AND status IN ('new', 'invited')").run(action, row.state, row.instagram)
  } else if (kind === 'removal') {
    if (!['done', 'dismissed'].includes(action)) throw new HttpError(400, 'Ação inválida.')
    db.prepare('UPDATE removal_requests SET status = ?, resolved_at = ? WHERE id = ?').run(action, ctx.now(), target)
  } else if (kind === 'prize') {
    const [state, day] = target.split(':')
    db.prepare('UPDATE daily_results SET prize_paid = 1 WHERE state = ? AND day = ?').run(state, day)
  } else throw new HttpError(400, 'Tipo inválido.')
  return { ok: true }
}
