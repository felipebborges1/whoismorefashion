// Popula perfis de EXEMPLO com imagens ilustrativas geradas (nenhuma foto de pessoa real).
// Uso: npm run seed            (MG, SP e RJ)
//      npm run seed -- mg ba   (só as UFs indicadas)
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { id } from '../src/util.js'
import { placeholderSvg } from '../src/assets.js'

const plan = { mg: 12, sp: 9, rj: 8 }

export function seed(ctx, { states, onlyIfEmpty = false } = {}) {
  const { db, config } = ctx
  if (onlyIfEmpty && db.prepare('SELECT COUNT(*) AS n FROM profiles').get().n > 0) return 0
  const targets = states?.length ? Object.fromEntries(states.map(slug => [slug, 10])) : plan
  const now = ctx.now()
  let created = 0
  db.tx(() => {
    for (const [slug, amount] of Object.entries(targets)) {
      if (!config.bySlug.has(slug)) throw new Error('UF desconhecida: ' + slug)
      for (let index = 1; index <= amount; index++) {
        const instagram = `exemplo.${slug}${String(index).padStart(2, '0')}`
        if (db.prepare('SELECT 1 FROM profiles WHERE state = ? AND instagram = ?').get(slug, instagram)) continue
        const profileId = id(10)
        const photoId = id(12)
        const wins = Math.floor(Math.random() * 400)
        const losses = Math.floor(Math.random() * 400)
        db.prepare(`INSERT INTO profiles (id, state, instagram, email, email_verified, phone, phone_verified, adult, privacy_accepted_at,
          terms_version, terms_accepted_at, status, step, rating, wins, losses, is_seed, created_at, reviewed_at)
          VALUES (?, ?, ?, ?, 1, NULL, 1, 1, ?, ?, ?, 'approved', 'pronto', ?, ?, ?, 1, ?, ?)`)
          .run(profileId, slug, instagram, `${instagram}@example.invalid`, now, config.terms.version, now, 1000 + (wins - losses) / 4, wins, losses, now - index * 1000, now)
        db.prepare('INSERT INTO photos (id, profile_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(photoId, profileId, 'image/svg+xml', Buffer.from(placeholderSvg(instagram, '@' + instagram)), now)
        db.prepare('UPDATE profiles SET photo_id = ? WHERE id = ?').run(photoId, profileId)
        created++
      }
      // alguns votos "de hoje" para o Fashion of the Day ter finalistas
      const ids = db.prepare("SELECT id FROM profiles WHERE state = ? AND is_seed = 1").all(slug).map(row => row.id)
      for (let vote = 0; vote < ids.length * 6; vote++) {
        const winner = ids[Math.floor(Math.random() * ids.length)]
        const loser = ids.filter(other => other !== winner)[Math.floor(Math.random() * (ids.length - 1))]
        db.prepare('INSERT INTO votes (state, visitor, winner, loser, created_at) VALUES (?, ?, ?, ?, ?)').run(slug, 'seed', winner, loser, now - Math.floor(Math.random() * 3_600_000))
      }
    }
    // exemplo para o painel admin: uma indicação e um pedido de remoção
    db.prepare("INSERT INTO nominations (state, instagram, visitor, created_at) VALUES ('mg', 'indicada.exemplo', 'seed', ?)").run(now)
    db.prepare("INSERT INTO removal_requests (state, subject, contact, reason, created_at) VALUES ('mg', '@exemplo.mg99', 'contato@example.invalid', 'Exemplo de pedido', ?)").run(now)
  })
  return created
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { loadConfig } = await import('../src/config.js')
  const { openDatabase } = await import('../src/db.js')
  const config = loadConfig()
  const ctx = { config, db: openDatabase(config.dbPath), now: () => Date.now() }
  const created = seed(ctx, { states: process.argv.slice(2).map(slug => slug.toLowerCase()) })
  console.log(`Seed concluído: ${created} perfis de exemplo criados em ${config.dbPath}`)
}
