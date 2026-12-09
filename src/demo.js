// Perfis de DEMONSTRAÇÃO (is_seed = 1): para uma UF nova não parecer vazia enquanto as fundadoras reais se cadastram.
// Imagens geradas (fotos de IA em assets/demo, ou manequim em SVG), sem pessoa real, sempre com a marca "DEMONSTRAÇÃO". Regras (ver profiles.js → REAL / demoActive e game.js → createPair):
//  - só aparecem nos DUELOS e só enquanto a UF tem menos de DEMO_MIN_REAL perfis reais elegíveis;
//  - havendo ao menos um perfil real, todo par tem um real; votos contra demonstração não mexem em nota/vitórias;
//  - nunca entram em ranking, contagens, finais, campeãs, prêmios, impulsos nem "quem venceu você".
import { id, HttpError } from './util.js'
import { placeholderSvg } from './assets.js'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.js'

// Fotos de demonstração (geradas por IA, sem pessoa real), já carimbadas com "DEMONSTRAÇÃO" e
// "Imagem gerada por IA · não é uma pessoa real" na própria imagem (assets/demo/*.jpg). Sem arquivos: volta ao SVG.
const DEMO_DIR = path.join(ROOT, 'assets', 'demo')
let demoPhotos = []
try { demoPhotos = readdirSync(DEMO_DIR).filter(file => /\.jpe?g$/i.test(file)).sort().map(file => readFileSync(path.join(DEMO_DIR, file))) } catch {}
import { q } from './db.js'

export const DEMO_DEFAULT = 8
export const DEMO_MAX = 50

/**
 * Statements que criam `amount` perfis com handles exemplo.<uf>NN livres.
 * real = false → demonstração (is_seed = 1, sem estatísticas). real = true só é usado pela suíte de testes
 * (perfis "reais" aprovados para exercitar ranking/finais).
 */
export async function profileStatements(ctx, slug, amount, { real = false } = {}) {
  const { db, config } = ctx
  const taken = new Set((await db.all('SELECT instagram FROM profiles WHERE state = ?', [slug])).map(row => row.instagram.toLowerCase()))
  const now = ctx.now()
  const statements = []
  const ids = []
  for (let index = 1; ids.length < amount && index < 1000; index++) {
    const instagram = `exemplo.${slug}${String(index).padStart(2, '0')}`
    if (taken.has(instagram)) continue
    const profileId = id(10)
    const photoId = id(12)
    const wins = real ? Math.floor(Math.random() * 400) : 0
    const losses = real ? Math.floor(Math.random() * 400) : 0
    statements.push(q(`INSERT INTO profiles (id, state, instagram, email, email_verified, phone, phone_verified, adult, privacy_accepted_at,
      terms_version, terms_accepted_at, status, step, rating, wins, losses, is_seed, created_at, reviewed_at, photo_id)
      VALUES (?, ?, ?, ?, 1, NULL, 1, 1, ?, ?, ?, 'approved', 'pronto', ?, ?, ?, ?, ?, ?, ?)`,
    [profileId, slug, instagram, `${instagram}@example.invalid`, now, config.terms.version, now, 1000 + (wins - losses) / 4, wins, losses,
      real ? 0 : 1, now - index * 1000, now, photoId]))
    const photo = !real && demoPhotos.length
      ? { mime: 'image/jpeg', data: demoPhotos[(index - 1) % demoPhotos.length] }
      : { mime: 'image/svg+xml', data: Buffer.from(placeholderSvg(instagram, '@' + instagram)) }
    statements.push(q('INSERT INTO photos (id, profile_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)',
      [photoId, profileId, photo.mime, photo.data, now]))
    ids.push(profileId)
  }
  return { statements, ids }
}

function checkState(ctx, slug) {
  const state = ctx.config.bySlug.get(String(slug || '').toLowerCase())
  if (!state) throw new HttpError(400, 'UF inválida.')
  return state
}

/** Garante até `target` perfis de demonstração na UF (nunca passa disso; chamar de novo não duplica). */
export async function createDemoProfiles(ctx, slug, target = DEMO_DEFAULT) {
  const state = checkState(ctx, slug)
  const wanted = Math.trunc(Number(target ?? DEMO_DEFAULT))
  if (!Number.isFinite(wanted) || wanted < 1 || wanted > DEMO_MAX) throw new HttpError(400, `Informe de 1 a ${DEMO_MAX} perfis.`)
  const existing = (await ctx.db.get('SELECT COUNT(*) AS n FROM profiles WHERE state = ? AND is_seed = 1', [state.slug])).n
  const missing = Math.max(0, wanted - existing)
  if (missing) {
    const { statements } = await profileStatements(ctx, state.slug, missing)
    await ctx.db.batch(statements, 'write')
  }
  ctx.log?.(`[admin] demonstração ${state.uf}: ${missing} criados (total ${existing + missing})`)
  return { created: missing, total: existing + missing }
}

/** Apaga os perfis de demonstração da UF, as fotos e os duelos em que aparecem. */
export async function removeDemoProfiles(ctx, slug) {
  const state = checkState(ctx, slug)
  const demo = 'SELECT id FROM profiles WHERE state = ? AND is_seed = 1'
  const [, , , removed] = await ctx.db.batch([
    q(`DELETE FROM photos WHERE profile_id IN (${demo})`, [state.slug]),
    q(`DELETE FROM duels WHERE a IN (${demo}) OR b IN (${demo})`, [state.slug, state.slug]),
    q(`DELETE FROM terms_acceptances WHERE profile_id IN (${demo})`, [state.slug]),
    q('DELETE FROM profiles WHERE state = ? AND is_seed = 1', [state.slug])
  ], 'write')
  ctx.log?.(`[admin] demonstração ${state.uf}: ${removed.changes} removidos`)
  return { removed: removed.changes }
}
