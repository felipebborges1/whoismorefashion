import { HttpError, safeEqual, decryptText } from './util.js'
import { formatCpf, ageOn, CPF_ENC_LABEL } from './adapters/identity.js'
import { localDay } from './time.js'
import { ensureSession, setCookie } from './sessions.js'
import { withdrawProfile, REAL, demoActive } from './profiles.js'
import { createDemoProfiles, removeDemoProfiles, DEMO_DEFAULT, DEMO_MAX } from './demo.js'
import { settle } from './game.js'
import { q } from './db.js'

export function requireAdmin(req) {
  if (!req.session?.admin) throw new HttpError(401, 'Acesso restrito.')
}

export async function adminLogin(ctx, req, res, password) {
  if (!ctx.config.adminPassword) throw new HttpError(503, 'Defina ADMIN_PASSWORD para usar o painel.')
  if (!safeEqual(String(password || ''), ctx.config.adminPassword)) throw new HttpError(401, 'Senha incorreta.')
  await ensureSession(ctx, req, res, { rotate: true, admin: 1 })
  return { ok: true }
}

export async function adminLogout(ctx, req, res) {
  if (req.session) await ctx.db.run('UPDATE sessions SET admin = 0 WHERE id = ?', [req.session.id])
  setCookie(req, res, 'sid', '', 0)
  return { ok: true }
}

const mask = value => value ? String(value).replace(/^(.{2}).*(.{2})$/, '$1•••$2') : null

export async function overview(ctx, stateFilter) {
  const { db } = ctx
  const where = stateFilter && stateFilter !== 'all' ? stateFilter : null
  const clause = column => (where ? ` AND ${column} = :state` : '')
  const params = where ? { state: where } : {}
  await Promise.all(ctx.config.states.filter(state => !where || state.slug === where).map(state => settle(ctx, state)))
  const media = photo => (photo ? '/media/' + photo : null)
  // todas as listas numa ida só ao banco
  const [counts, demoCounts, review, photoUpdates, published, nominations, removals, prizes, purchases] = (await db.batch([
    q(`SELECT p.state, COUNT(*) AS n FROM profiles p WHERE ${REAL} GROUP BY p.state`, { terms: ctx.config.terms.version }),
    q('SELECT state, COUNT(*) AS n FROM profiles WHERE is_seed = 1 GROUP BY state'),
    q(`SELECT id, state, instagram, email, phone, cpf_name, cpf_enc, birth_date, adult, terms_version, terms_accepted_at, pending_photo_id, created_at
      FROM profiles WHERE status = 'review'${clause('state')} ORDER BY created_at`, params),
    q(`SELECT id, state, instagram, photo_id, pending_photo_id FROM profiles
      WHERE status = 'approved' AND pending_photo_id IS NOT NULL${clause('state')}`, params),
    q(`SELECT id, state, instagram, photo_id, rating, wins, losses, boost_remaining, is_seed, terms_version, cpf_checked_at FROM profiles
      WHERE status = 'approved' AND is_seed = 0${clause('state')} ORDER BY state, rating DESC LIMIT 300`, params),
    q(`SELECT n.id, n.state, n.instagram, n.status, n.created_at, COUNT(*) OVER (PARTITION BY n.state, n.instagram) AS times
      FROM nominations n WHERE n.status IN ('new', 'invited')${clause('n.state')} ORDER BY n.created_at DESC LIMIT 200`, params),
    q(`SELECT * FROM removal_requests WHERE status = 'new'${clause('state')} ORDER BY created_at`, params),
    q(`SELECT r.state, r.day, r.prize_cents, r.prize_paid, p.instagram, r.prize_wins FROM daily_results r
      LEFT JOIN profiles p ON p.id = r.prize_winner_id WHERE r.prize_winner_id IS NOT NULL${clause('r.state')} ORDER BY r.day DESC LIMIT 60`, params),
    q(`SELECT pu.id, pu.state, pu.tier, pu.amount_cents, pu.status, pu.provider, pu.created_at, a.username FROM purchases pu
      JOIN accounts a ON a.id = pu.account_id WHERE 1 = 1${clause('pu.state')} ORDER BY pu.created_at DESC LIMIT 50`, params)
  ], 'read')).map(result => result.rows)
  const publishedBy = new Map(counts.map(row => [row.state, row.n]))
  const demoBy = new Map(demoCounts.map(row => [row.state, row.n]))
  // Conferência manual: o admin vê o CPF completo (decifrado só aqui, atrás do login) para checar por fora.
  const identityCheck = ({ cpf_enc, ...row }) => {
    const cpf = decryptText(ctx.config.secret, CPF_ENC_LABEL, cpf_enc, row.id)
    const timezone = ctx.config.bySlug.get(row.state)?.timezone || 'America/Sao_Paulo'
    return {
      ...row,
      cpf: cpf ? formatCpf(cpf) : null,
      age: row.birth_date ? ageOn(row.birth_date, localDay(ctx.now(), timezone)) : null
    }
  }
  return {
    termsVersion: ctx.config.terms.version,
    identityProvider: ctx.identity.name,
    manualCpf: Boolean(ctx.identity.manual),
    boostDuels: ctx.config.plans.boostDuels,
    // Convite por DM: o painel monta a mensagem e abre a conversa no Instagram; o envio é manual (a API não permite iniciar DMs).
    inviteMessage: ctx.config.inviteMessage,
    siteUrl: ctx.config.publicHost ? `${ctx.config.publicScheme}://${ctx.config.publicHost}` : '',
    demoMinReal: ctx.config.demoMinReal,
    demoDefault: DEMO_DEFAULT,
    demoMax: DEMO_MAX,
    // published = perfis REAIS; demo = perfis de demonstração; demoActive = estão aparecendo nos duelos agora
    states: ctx.config.states.map(state => {
      const published = publishedBy.get(state.slug) || 0
      const demo = demoBy.get(state.slug) || 0
      return { slug: state.slug, uf: state.uf, displayName: state.displayName, published, demo, demoActive: demo > 0 && demoActive(ctx, published) }
    }),
    review: review.map(identityCheck).map(row => ({ ...row, email: mask(row.email), phone: mask(row.phone), photo: media(row.pending_photo_id) })),
    photoUpdates: photoUpdates.map(row => ({ ...row, photo: media(row.photo_id), pending: media(row.pending_photo_id) })),
    published: published.map(row => ({ ...row, rating: Math.round(row.rating), photo: media(row.photo_id), currentTerms: row.terms_version === ctx.config.terms.version })),
    nominations,
    removals,
    prizes,
    purchases
  }
}

export async function adminAction(ctx, body) {
  const { db } = ctx
  const { kind, action } = body
  const target = String(body.id || '')
  if (kind === 'profile') {
    const profile = await db.get('SELECT * FROM profiles WHERE id = ?', [target])
    if (!profile) throw new HttpError(404, 'Perfil não encontrado.')
    if (action === 'approve') {
      // Trava de consentimento: sem 18+, termo atual e foto enviada pela própria pessoa, não publica.
      if (profile.status !== 'review') throw new HttpError(409, 'Perfil não está em revisão.')
      if (!profile.adult || profile.terms_version !== ctx.config.terms.version) throw new HttpError(409, 'Falta verificação 18+ ou aceite do termo atual.')
      const photo = profile.pending_photo_id || profile.photo_id
      if (!photo) throw new HttpError(409, 'Perfil sem foto.')
      // Conferência manual de CPF: o admin precisa declarar que conferiu CPF, nome e idade por fora.
      const checked = [true, 'true', 'on', '1'].includes(body.conferido)
      if (ctx.identity.manual && !checked) throw new HttpError(400, 'Marque "CPF, nome e idade conferidos" antes de aprovar.')
      // status = 'review' na condição: se a pessoa retirou o perfil nesse meio-tempo, não publica.
      // Aprovado: o CPF cifrado é apagado (minimização); fica só o HMAC.
      await db.batch([
        q(`UPDATE profiles SET status = 'approved', photo_id = ?, pending_photo_id = NULL, reviewed_at = ?, cpf_enc = NULL,
          cpf_checked_at = ? WHERE id = ? AND status = 'review'`, [photo, ctx.now(), checked ? ctx.now() : null, profile.id]),
        q("UPDATE nominations SET status = 'joined' WHERE state = ? AND instagram = ?", [profile.state, profile.instagram])
      ], 'write')
    } else if (action === 'reject') {
      // apaga fotos, CPF cifrado, nome e data de nascimento (withdrawStatements); fica só o HMAC do CPF
      await withdrawProfile(ctx, profile.id, 'rejected')
    } else if (action === 'boost') {
      // Impulso grátis (ex.: fundadoras): soma duelos extras sem compra. Só para perfis publicados.
      const duels = Math.trunc(Number(body.duels ?? ctx.config.plans.boostDuels))
      if (!Number.isFinite(duels) || duels < 1 || duels > 1000) throw new HttpError(400, 'Informe de 1 a 1000 duelos.')
      if (profile.is_seed) throw new HttpError(409, 'Perfis de demonstração não recebem impulso.')
      if (profile.status !== 'approved') throw new HttpError(409, 'Só perfis publicados podem receber impulso.')
      await db.run("UPDATE profiles SET boost_remaining = boost_remaining + ? WHERE id = ? AND status = 'approved' AND is_seed = 0", [duels, profile.id])
      ctx.log?.(`[admin] impulso grátis de ${duels} duelos para @${profile.instagram} (${profile.state})`)
    } else if (action === 'unpublish') {
      await withdrawProfile(ctx, profile.id, 'withdrawn')
    } else if (action === 'approve-photo') {
      if (!profile.pending_photo_id) throw new HttpError(409, 'Sem foto nova.')
      await db.batch([
        profile.photo_id ? q('DELETE FROM photos WHERE id = ?', [profile.photo_id]) : null,
        q('UPDATE profiles SET photo_id = pending_photo_id, pending_photo_id = NULL WHERE id = ?', [profile.id])
      ], 'write')
    } else if (action === 'reject-photo') {
      await db.batch([
        profile.pending_photo_id ? q('DELETE FROM photos WHERE id = ?', [profile.pending_photo_id]) : null,
        q('UPDATE profiles SET pending_photo_id = NULL WHERE id = ?', [profile.id])
      ], 'write')
    } else throw new HttpError(400, 'Ação inválida.')
  } else if (kind === 'demo') {
    // Perfis de demonstração por UF (body.state). Em produção, este é o ÚNICO jeito de criá-los.
    // state = 'all': aplica em todas as UFs, uma de cada vez (idempotente: só completa até o total pedido)
    if (body.state === 'all') {
      const totals = { created: 0, removed: 0, states: 0 }
      for (const state of ctx.config.states) {
        const result = action === 'create' ? await createDemoProfiles(ctx, state.slug, body.count ?? DEMO_DEFAULT)
          : action === 'remove' ? await removeDemoProfiles(ctx, state.slug) : null
        if (!result) throw new HttpError(400, 'Ação inválida.')
        totals.created += result.created || 0
        totals.removed += result.removed || 0
        totals.states++
      }
      return { ok: true, ...totals }
    }
    if (action === 'create') return { ok: true, ...(await createDemoProfiles(ctx, body.state, body.count ?? DEMO_DEFAULT)) }
    if (action === 'remove') return { ok: true, ...(await removeDemoProfiles(ctx, body.state)) }
    throw new HttpError(400, 'Ação inválida.')
  } else if (kind === 'nomination') {
    if (action === 'reset-invited') {
      // volta TODAS as indicações "invited" para "new" (ex.: para convidar de novo pelo botão do Instagram)
      await db.run("UPDATE nominations SET status = 'new' WHERE status = 'invited'")
      return { ok: true }
    }
    if (!['invited', 'dismissed', 'new'].includes(action)) throw new HttpError(400, 'Ação inválida.')
    const row = await db.get('SELECT state, instagram FROM nominations WHERE id = ?', [target])
    if (!row) throw new HttpError(404, 'Indicação não encontrada.')
    await db.run("UPDATE nominations SET status = ? WHERE state = ? AND instagram = ? AND status IN ('new', 'invited')", [action, row.state, row.instagram])
  } else if (kind === 'removal') {
    if (!['done', 'dismissed'].includes(action)) throw new HttpError(400, 'Ação inválida.')
    await db.run('UPDATE removal_requests SET status = ?, resolved_at = ? WHERE id = ?', [action, ctx.now(), target])
  } else if (kind === 'prize') {
    const [state, day] = target.split(':')
    await db.run('UPDATE daily_results SET prize_paid = 1 WHERE state = ? AND day = ?', [state, day])
  } else throw new HttpError(400, 'Tipo inválido.')
  return { ok: true }
}
