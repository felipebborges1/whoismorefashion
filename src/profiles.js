import { q } from './db.js'

// Regra de consentimento (consent-first): um perfil só aparece em duelos, ranking, finais e mídia pública
// se a própria pessoa verificou 18+, aceitou a versão ATUAL do termo, enviou a foto e foi aprovada pelo admin.
export const ELIGIBLE = `p.status = 'approved' AND p.adult = 1 AND p.photo_id IS NOT NULL AND p.terms_version = :terms`

// Perfis de DEMONSTRAÇÃO (is_seed = 1): imagens ilustrativas geradas, sem pessoas reais. Só aparecem nos duelos
// enquanto a UF tem menos de DEMO_MIN_REAL perfis reais; NUNCA entram em ranking, contagens, finais, campeãs,
// prêmios, impulsos ou estatísticas. REAL = elegível E não é demonstração — use em tudo que não é o duelo.
export const REAL = `${ELIGIBLE} AND p.is_seed = 0`

export function publicProfile(row) {
  const profile = { id: row.id, name: '@' + row.instagram, instagram: row.instagram, photo: '/media/' + row.photo_id }
  if (row.is_seed) profile.demo = true
  return profile
}

/** Candidatas aos duelos: reais + demonstração (createPair decide se a demonstração está ativa). */
export function eligibleProfilesQuery(ctx, state) {
  return q(`SELECT p.id, p.instagram, p.photo_id, p.rating, p.wins, p.losses, p.boost_remaining, p.is_seed
    FROM profiles p WHERE p.state = :state AND ${ELIGIBLE}`, { state, terms: ctx.config.terms.version })
}

export function eligibleProfiles(ctx, state) {
  const { sql, args } = eligibleProfilesQuery(ctx, state)
  return ctx.db.all(sql, args)
}

export async function isEligible(ctx, profileId, state) {
  return Boolean(await ctx.db.get(`SELECT 1 FROM profiles p WHERE p.id = :id AND p.state = :state AND ${ELIGIBLE}`,
    { id: profileId, state, terms: ctx.config.terms.version }))
}

/** Perfis REAIS ativos (o número mostrado a compradores: "N perfis ativos"). Demonstração não conta. */
export async function countEligible(ctx, state) {
  return (await ctx.db.get(`SELECT COUNT(*) AS n FROM profiles p WHERE p.state = :state AND ${REAL}`,
    { state, terms: ctx.config.terms.version })).n
}

/** A demonstração está ligada na UF? (menos de DEMO_MIN_REAL perfis reais elegíveis) */
export const demoActive = (ctx, realCount) => realCount < ctx.config.demoMinReal

/**
 * Statements que retiram o perfil: sai de duelos/ranking e as fotos são apagadas.
 * Minimização: o CPF cifrado (conferência manual), o nome declarado e a data de nascimento são apagados;
 * fica só o HMAC do CPF (impede reuso do mesmo CPF por outro perfil enquanto o status bloquear).
 */
export function withdrawStatements(ctx, profileId, status = 'withdrawn') {
  return [
    q(`UPDATE profiles SET status = ?, withdrawn_at = ?, photo_id = NULL, pending_photo_id = NULL,
      boost_remaining = 0, cpf_enc = NULL, cpf_name = NULL, birth_date = NULL WHERE id = ?`, [status, ctx.now(), profileId]),
    q('DELETE FROM photos WHERE profile_id = ?', [profileId]),
    q('DELETE FROM duels WHERE winner IS NULL AND (a = ? OR b = ?)', [profileId, profileId])
  ]
}

/** Retira o perfil imediatamente (atômico). */
export async function withdrawProfile(ctx, profileId, status = 'withdrawn', extra = []) {
  await ctx.db.batch([...extra, ...withdrawStatements(ctx, profileId, status)], 'write')
}
