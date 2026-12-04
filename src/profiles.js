// Regra de consentimento (consent-first): um perfil só aparece em duelos, ranking, finais e mídia pública
// se a própria pessoa verificou 18+, aceitou a versão ATUAL do termo, enviou a foto e foi aprovada pelo admin.
export const ELIGIBLE = `p.status = 'approved' AND p.adult = 1 AND p.photo_id IS NOT NULL AND p.terms_version = :terms`

export function publicProfile(row) {
  return { id: row.id, name: '@' + row.instagram, instagram: row.instagram, photo: '/media/' + row.photo_id }
}

export function eligibleProfiles(ctx, state) {
  return ctx.db.prepare(`SELECT p.id, p.instagram, p.photo_id, p.rating, p.wins, p.losses, p.boost_remaining
    FROM profiles p WHERE p.state = :state AND ${ELIGIBLE}`).all({ state, terms: ctx.config.terms.version })
}

export function isEligible(ctx, profileId, state) {
  return Boolean(ctx.db.prepare(`SELECT 1 FROM profiles p WHERE p.id = :id AND p.state = :state AND ${ELIGIBLE}`)
    .get({ id: profileId, state, terms: ctx.config.terms.version }))
}

export function countEligible(ctx, state) {
  return ctx.db.prepare(`SELECT COUNT(*) AS n FROM profiles p WHERE p.state = :state AND ${ELIGIBLE}`)
    .get({ state, terms: ctx.config.terms.version }).n
}

/** Retira o perfil imediatamente: sai de duelos/ranking e as fotos são apagadas. */
export function withdrawProfile(ctx, profileId, status = 'withdrawn') {
  ctx.db.tx(() => {
    ctx.db.prepare(`UPDATE profiles SET status = ?, withdrawn_at = ?, photo_id = NULL, pending_photo_id = NULL,
      boost_remaining = 0 WHERE id = ?`).run(status, ctx.now(), profileId)
    ctx.db.prepare('DELETE FROM photos WHERE profile_id = ?').run(profileId)
    ctx.db.prepare('DELETE FROM duels WHERE winner IS NULL AND (a = ? OR b = ?)').run(profileId, profileId)
  })
}
