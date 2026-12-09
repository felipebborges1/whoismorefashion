// Popula perfis de EXEMPLO com imagens ilustrativas geradas (nenhuma foto de pessoa real).
// Por padrão cria perfis de DEMONSTRAÇÃO (is_seed = 1): só aparecem nos duelos enquanto a UF tem menos de
// DEMO_MIN_REAL perfis reais e nunca entram em ranking/contagens/finais (ver src/demo.js).
// Uso (só fora de produção; em produção use o painel admin → "Criar perfis de demonstração"):
//      npm run seed            (MG, SP e RJ)
//      npm run seed -- mg ba   (só as UFs indicadas)
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { q } from '../src/db.js'
import { profileStatements } from '../src/demo.js'

const plan = { mg: 12, sp: 9, rj: 8 }

/**
 * real = false (padrão): perfis de demonstração.
 * real = true: SÓ PARA TESTES — cria perfis aprovados comuns (is_seed = 0) com estatísticas e votos de hoje,
 * para a suíte exercitar ranking, finais e campeãs.
 */
export async function seed(ctx, { states, onlyIfEmpty = false, real = false } = {}) {
  const { db, config } = ctx
  if (onlyIfEmpty && (await db.get('SELECT COUNT(*) AS n FROM profiles')).n > 0) return 0
  const targets = states?.length ? Object.fromEntries(states.map(slug => [slug, 10])) : plan
  for (const slug of Object.keys(targets)) if (!config.bySlug.has(slug)) throw new Error('UF desconhecida: ' + slug)
  const now = ctx.now()
  let created = 0
  // um batch (uma transação, uma ida ao banco) por UF
  for (const [slug, amount] of Object.entries(targets)) {
    const existing = (await db.get('SELECT COUNT(*) AS n FROM profiles WHERE state = ? AND is_seed = ?', [slug, real ? 0 : 1])).n
    const { statements, ids } = await profileStatements(ctx, slug, Math.max(0, amount - existing), { real })
    created += ids.length
    if (real) {
      // alguns votos "de hoje" para o Fashion of the Day ter finalistas (só perfis reais de teste)
      for (let vote = 0; vote < ids.length * 6; vote++) {
        const winner = ids[Math.floor(Math.random() * ids.length)]
        const loser = ids.filter(other => other !== winner)[Math.floor(Math.random() * (ids.length - 1))]
        statements.push(q('INSERT INTO votes (state, visitor, winner, loser, created_at) VALUES (?, ?, ?, ?, ?)', [slug, 'seed', winner, loser, now - Math.floor(Math.random() * 3_600_000)]))
      }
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
  if (config.production || /^(libsql|https?|wss?):/i.test(config.databaseUrl)) {
    console.error('npm run seed não roda em produção nem contra banco remoto (Turso). Use o painel admin → "Criar perfis de demonstração" na UF desejada.')
    process.exit(1)
  }
  const db = await openDatabase({ url: config.databaseUrl, authToken: config.databaseAuthToken })
  const ctx = { config, db, now: () => Date.now() }
  const created = await seed(ctx, { states: process.argv.slice(2).map(slug => slug.toLowerCase()) })
  console.log(`Seed concluído: ${created} perfis de demonstração criados em ${db.remote ? db.url.split('?')[0] : db.url}`)
  db.close()
}
