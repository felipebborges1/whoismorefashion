import { q } from './db.js'

// Regra de consentimento (consent-first): um perfil só aparece em duelos, ranking, finais e mídia pública
// se a própria pessoa verificou 18+, aceitou a versão ATUAL do termo, enviou a foto e foi aprovada pelo admin.
export const ELIGIBLE = `p.status = 'approved' AND p.adult = 1 AND p.photo_id IS NOT NULL AND p.terms_version = :terms`

export function publicProfile(row) {
  return { id: row.id, name: '@' + row.instagram, instagram: row.instagram, photo: '/media/' + row.photo_id }
}

export function eligibleProfilesQuery(ctx, state) {
  return q(`SELECT p.id, p.instagram, p.photo_id, p.rating, p.wins, p.losses, p.boost_remaining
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

export async function countEligible(ctx, state) {
  return (await ctx.db.get(`SELECT COUNT(*) AS n FROM profiles p WHERE p.state = :state AND ${ELIGIBLE}`,
    { state, terms: ctx.config.terms.version })).n
}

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
