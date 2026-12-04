// Popula perfis de EXEMPLO com imagens ilustrativas geradas (nenhuma foto de pessoa real).
// Uso: npm run seed            (MG, SP e RJ)
//      npm run seed -- mg ba   (só as UFs indicadas)
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { id } from '../src/util.js'
import { placeholderSvg } from '../src/assets.js'
import { q } from '../src/db.js'

const plan = { mg: 12, sp: 9, rj: 8 }

export async function seed(ctx, { states, onlyIfEmpty = false } = {}) {
  const { db, config } = ctx
  if (onlyIfEmpty && (await db.get('SELECT COUNT(*) AS n FROM profiles')).n > 0) return 0
  const targets = states?.length ? Object.fromEntries(states.map(slug => [slug, 10])) : plan
  for (const slug of Object.keys(targets)) if (!config.bySlug.has(slug)) throw new Error('UF desconhecida: ' + slug)
  const now = ctx.now()
  let created = 0
  // um batch (uma transação, uma ida ao banco) por UF
  for (const [slug, amount] of Object.entries(targets)) {
    const existing = new Set((await db.all('SELECT instagram FROM profiles WHERE state = ?', [slug])).map(row => row.instagram))
    const ids = (await db.all('SELECT id FROM profiles WHERE state = ? AND is_seed = 1', [slug])).map(row => row.id)
    const statements = []
    for (let index = 1; index <= amount; index++) {
      const instagram = `exemplo.${slug}${String(index).padStart(2, '0')}`
      if (existing.has(instagram)) continue
      const profileId = id(10)
      const photoId = id(12)
      const wins = Math.floor(Math.random() * 400)
      const losses = Math.floor(Math.random() * 400)
      statements.push(q(`INSERT INTO profiles (id, state, instagram, email, email_verified, phone, phone_verified, adult, privacy_accepted_at,
        terms_version, terms_accepted_at, status, step, rating, wins, losses, is_seed, created_at, reviewed_at, photo_id)
        VALUES (?, ?, ?, ?, 1, NULL, 1, 1, ?, ?, ?, 'approved', 'pronto', ?, ?, ?, 1, ?, ?, ?)`,
      [profileId, slug, instagram, `${instagram}@example.invalid`, now, config.terms.version, now, 1000 + (wins - losses) / 4, wins, losses, now - index * 1000, now, photoId]))
      statements.push(q('INSERT INTO photos (id, profile_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)',
        [photoId, profileId, 'image/svg+xml', Buffer.from(placeholderSvg(instagram, '@' + instagram)), now]))
      ids.push(profileId)
      created++
    }
    // alguns votos "de hoje" para o Fashion of the Day ter finalistas
    for (let vote = 0; vote < ids.length * 6; vote++) {
      const winner = ids[Math.floor(Math.random() * ids.length)]
      const loser = ids.filter(other => other !== winner)[Math.floor(Math.random() * (ids.length - 1))]
      statements.push(q('INSERT INTO votes (state, visitor, winner, loser, created_at) VALUES (?, ?, ?, ?, ?)', [slug, 'seed', winner, loser, now - Math.floor(Math.random() * 3_600_000)]))
    }
    await db.batch(statements, 'write')
  }
  // exemplo para o painel admin: uma indicação e um pedido de remoção
  await db.batch([
    q("INSERT INTO nominations (state, instagram, visitor, created_at) VALUES ('mg', 'indicada.exemplo', 'seed', ?)", [now]),
    q("INSERT INTO removal_requests (state, subject, contact, reason, created_at) VALUES ('mg', '@exemplo.mg99', 'contato@example.invalid', 'Exemplo de pedido', ?)", [now])
  ], 'write')
  return created
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { loadConfig } = await import('../src/config.js')
  const { openDatabase } = await import('../src/db.js')
  const config = loadConfig()
  const db = await openDatabase({ url: config.databaseUrl, authToken: config.databaseAuthToken })
  const ctx = { config, db, now: () => Date.now() }
  const created = await seed(ctx, { states: process.argv.slice(2).map(slug => slug.toLowerCase()) })
  console.log(`Seed concluído: ${created} perfis de exemplo criados em ${db.remote ? db.url.split('?')[0] : db.url}`)
  db.close()
}
