import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp } from './helpers.js'
import { zonedToUtc } from '../src/time.js'
import { profileStatements } from '../src/demo.js'
import { modelArea } from '../src/angel.js'
import { placeholderSvg } from '../src/assets.js'

// UF "limpa" (BA) para controlar quantos perfis reais existem. Dia de prêmio = 2026-12-01.
let env
let admin
const DAY = '2026-12-01'
const TZ = 'America/Sao_Paulo'
before(async () => {
  env = await startApp({ env: { PRIZE_DAYS: DAY, FREE_SWIPES: '100000' }, seedStates: [], at: '2026-12-01T15:00:00Z' })
  admin = env.client()
  assert.equal((await admin.post('/admin/api/login', { json: { password: 'senha-admin-de-teste' } })).status, 200)
})
after(() => env?.close())
const tick = (ms = 1000) => { env.clock.t += ms }
const demoAction = (action, extra = {}) => admin.post('/admin/api/action', { json: { kind: 'demo', action, state: 'ba', ...extra } })
const realIds = async () => (await env.ctx.db.all("SELECT id FROM profiles WHERE state = 'ba' AND is_seed = 0")).map(row => row.id)
const demoIds = async () => (await env.ctx.db.all("SELECT id FROM profiles WHERE state = 'ba' AND is_seed = 1")).map(row => row.id)
async function addReal(amount) {
  const { statements } = await profileStatements(env.ctx, 'ba', amount, { real: true })
  await env.ctx.db.batch(statements, 'write')
}
async function pairs(count) {
  const browser = env.client()
  const list = []
  for (let index = 0; index < count; index++) {
    const pair = await browser.post('/ba/api/pair')
    assert.equal(pair.status, 200)
    list.push(pair.data)
    await browser.post('/ba/api/pair/release?token=' + pair.data.token)
  }
  return list
}

test('demo: imagem gerada traz as marcas DEMONSTRAÇÃO e FOTO ILUSTRATIVA', () => {
  const svg = placeholderSvg('exemplo.ba01', '@exemplo.ba01')
  assert.match(svg, /DEMONSTRAÇÃO/)
  assert.match(svg, /FOTO ILUSTRATIVA/)
  assert.match(svg, /não é uma pessoa real/)
})

test('demo: admin cria até N (sem passar do limite), exige login e lista separado dos publicados', async () => {
  assert.equal((await env.client().post('/admin/api/action', { json: { kind: 'demo', action: 'create', state: 'ba' } })).status, 401)
  let result = await demoAction('create')
  assert.equal(result.status, 200)
  assert.deepEqual([result.data.created, result.data.total], [8, 8], 'padrão = 8')
  result = await demoAction('create', { count: 8 })
  assert.deepEqual([result.data.created, result.data.total], [0, 8], 'chamar de novo não duplica')
  result = await demoAction('create', { count: 10 })
  assert.deepEqual([result.data.created, result.data.total], [2, 10], 'completa até o total pedido')
  assert.equal((await demoAction('create', { count: 0 })).status, 400)
  assert.equal((await demoAction('create', { count: 51 })).status, 400)
  assert.equal((await demoAction('create', { state: 'xx' })).status, 400)
  const overview = (await admin.get('/admin/api/overview?state=ba')).data
  const ba = overview.states.find(state => state.slug === 'ba')
  assert.deepEqual([ba.published, ba.demo, ba.demoActive], [0, 10, true])
  assert.equal(overview.demoMinReal, 8)
  assert.equal(overview.published.length, 0, 'demonstração não aparece em "Perfis publicados"')
  // imagem servida tem a marca
  const photo = await env.ctx.db.get("SELECT photo_id FROM profiles WHERE state = 'ba' AND is_seed = 1 LIMIT 1")
  const media = await env.client().get('/media/' + photo.photo_id)
  assert.equal(media.status, 200)
  // fotos de IA em assets/demo já vêm carimbadas (DEMONSTRAÇÃO + "não é uma pessoa real"); sem elas, SVG com a marca
  if (media.headers['content-type'].startsWith('image/jpeg')) {
    const { readdirSync, readFileSync } = await import('node:fs')
    const files = readdirSync(new URL('../assets/demo/', import.meta.url)).filter(file => file.endsWith('.jpg'))
    assert.ok(files.some(file => readFileSync(new URL('../assets/demo/' + file, import.meta.url)).equals(media.raw)), 'é uma das fotos carimbadas')
  } else assert.match(media.raw.toString(), /DEMONSTRAÇÃO/)
})

test('demo: sem perfis reais, demonstração x demonstração; payload marca demo: true', async () => {
  for (const pair of await pairs(10)) {
    assert.equal(pair.a.demo, true)
    assert.equal(pair.b.demo, true)
  }
  const ranking = (await env.client().get('/ba/api/ranking')).data
  assert.equal(ranking.rows.length, 0, 'ranking vazio: demonstração nunca entra')
  assert.equal(ranking.profileCount, 0)
})

test('demo: com perfil real, todo par tem um real; voto contra demonstração não mexe em nota/vitórias', async () => {
  await addReal(1)
  const [real] = await realIds()
  for (const pair of await pairs(30)) {
    assert.ok(!pair.a.demo || !pair.b.demo, 'nunca demonstração x demonstração havendo real')
    assert.ok([pair.a.id, pair.b.id].includes(real))
  }
  const before = await env.ctx.db.all("SELECT id, rating, wins, losses FROM profiles WHERE state = 'ba' ORDER BY id")
  const totalBefore = (await env.client().get('/ba/api/ranking')).data.total
  const browser = env.client()
  for (const winnerIsReal of [true, false]) {
    tick()
    const pair = (await browser.post('/ba/api/pair')).data
    const winner = winnerIsReal ? [pair.a, pair.b].find(p => !p.demo) : [pair.a, pair.b].find(p => p.demo)
    const vote = await browser.post('/ba/api/vote?' + new URLSearchParams({ token: pair.token, winner: winner.id }))
    assert.equal(vote.status, 200, 'voto aceito')
  }
  const after = await env.ctx.db.all("SELECT id, rating, wins, losses FROM profiles WHERE state = 'ba' ORDER BY id")
  assert.deepEqual(after, before, 'nota, vitórias e derrotas inalteradas (real e demonstração)')
  const flagged = await env.ctx.db.get("SELECT COUNT(*) AS n FROM votes WHERE state = 'ba' AND demo = 1")
  assert.equal(flagged.n, 2, 'voto registrado e marcado demo = 1 (conta para limites de swipes)')
  const ranking = (await env.client().get('/ba/api/ranking')).data
  assert.equal(ranking.total, totalBefore, 'total de votos do ranking ignora votos de demonstração')
  assert.deepEqual(ranking.rows.map(row => row.id), [real], 'ranking só com o perfil real')
  assert.equal(ranking.profileCount, 1, '"perfis ativos" conta só reais')
  const page = (await env.client().get('/ba/planos')).data
  assert.match(page, /data-published-count>1<\/span> perfis ativos/)
  // "quem venceu você" na Angel's Area ignora demonstração
  const area = await modelArea(env.ctx, { session: { profile_id: real }, state: env.ctx.config.bySlug.get('ba'), base: '/ba' })
  assert.equal(area.position, 1)
  assert.deepEqual(area.beatenBy, [])
})

test('demo: impulso (admin e compra) recusado para demonstração', async () => {
  const [demo] = await demoIds()
  const boost = await admin.post('/admin/api/action', { json: { kind: 'profile', id: demo, action: 'boost', duels: 50 } })
  assert.equal(boost.status, 409)
  assert.equal((await env.ctx.db.get('SELECT boost_remaining FROM profiles WHERE id = ?', [demo])).boost_remaining, 0)
  const { startCheckout } = await import('../src/purchases.js')
  const handle = (await env.ctx.db.get('SELECT instagram FROM profiles WHERE id = ?', [demo])).instagram
  await assert.rejects(startCheckout(env.ctx, { state: env.ctx.config.bySlug.get('ba') }, { accountId: 'qualquer', tier: 'boost', handle }), { status: 404 })
})

test('demo: nunca entra no Top 10, Top 20, campeã nem prêmio — mesmo com mais "vitórias"', async () => {
  await addReal(2) // 3 reais
  const reals = await realIds()
  const demos = await demoIds()
  const now = env.clock.t
  // cenário adversarial: votos (sem a marca demo) em que a demonstração vence muito
  const rows = []
  for (const [index, demo] of demos.entries()) for (let n = 0; n < 20; n++) rows.push(['ba', 'x', demo, reals[n % reals.length], now - index - n])
  for (const real of reals) rows.push(['ba', 'x', real, reals.find(other => other !== real), now])
  await env.ctx.db.batch(rows.map(args => ({ sql: 'INSERT INTO votes (state, visitor, winner, loser, created_at) VALUES (?, ?, ?, ?, ?)', args })), 'write')
  const saved = env.clock.t
  const browser = env.client()
  try {
    env.clock.t = zonedToUtc(DAY, '20:10', TZ)
    let clock = (await browser.get('/ba/api/daily-clock')).data
    assert.ok(clock.final.finalists.length >= 2)
    assert.ok(clock.final.finalists.every(p => reals.includes(p.id) && !p.demo), 'Top 10 só com reais')
    const top10 = (await browser.post('/ba/api/final/pair')).data
    assert.ok(reals.includes(top10.a.id) && reals.includes(top10.b.id))
    await browser.post('/ba/api/final/vote?' + new URLSearchParams({ token: top10.token, winner: top10.a.id }))
    env.clock.t = zonedToUtc(DAY, '21:05', TZ)
    clock = (await browser.get('/ba/api/daily-clock')).data
    assert.equal(clock.final.prize, true)
    assert.ok(clock.final.finalists.every(p => reals.includes(p.id)), 'Top 20 só com reais')
    const top20 = (await browser.post('/ba/api/final/pair')).data
    await browser.post('/ba/api/final/vote?' + new URLSearchParams({ token: top20.token, winner: top20.b.id }))
    env.clock.t = zonedToUtc(DAY, '21:31', TZ)
    const ranking = (await browser.get('/ba/api/ranking')).data
    assert.ok(ranking.rows.every(row => reals.includes(row.id)))
    const result = await env.ctx.db.get('SELECT champion_id, prize_winner_id FROM daily_results WHERE state = ? AND day = ?', ['ba', DAY])
    assert.ok(reals.includes(result.champion_id), 'campeã é real')
    assert.ok(reals.includes(result.prize_winner_id), 'vencedora do prêmio é real')
  } finally { env.clock.t = saved }
})

test('demo: some sozinha quando a UF atinge DEMO_MIN_REAL reais; admin remove perfis e fotos', async () => {
  await addReal(8 - (await realIds()).length) // exatamente 8 reais
  for (const pair of await pairs(30)) assert.ok(!pair.a.demo && !pair.b.demo, 'sem demonstração com 8 reais')
  let ba = (await admin.get('/admin/api/overview?state=ba')).data.states.find(state => state.slug === 'ba')
  assert.deepEqual([ba.published, ba.demo, ba.demoActive], [8, 10, false])
  const removed = await demoAction('remove')
  assert.equal(removed.status, 200)
  assert.equal(removed.data.removed, 10)
  assert.equal((await env.ctx.db.get("SELECT COUNT(*) AS n FROM profiles WHERE state = 'ba' AND is_seed = 1")).n, 0)
  assert.equal((await env.ctx.db.get("SELECT COUNT(*) AS n FROM photos ph JOIN profiles p ON p.id = ph.profile_id WHERE p.state = 'ba'")).n, 8, 'só sobram as fotos reais')
  assert.equal((await env.ctx.db.get('SELECT COUNT(*) AS n FROM photos WHERE profile_id NOT IN (SELECT id FROM profiles)')).n, 0, 'fotos de demonstração apagadas')
  ba = (await admin.get('/admin/api/overview?state=ba')).data.states.find(state => state.slug === 'ba')
  assert.deepEqual([ba.demo, ba.demoActive], [0, false])
})

test('demo: DEMO_MIN_REAL configurável; SEED_ON_START ignorado em produção', async () => {
  const { loadConfig } = await import('../src/config.js')
  assert.equal(loadConfig({ DEMO_MIN_REAL: '3' }).demoMinReal, 3)
  assert.equal(loadConfig({}).demoMinReal, 8)
  assert.throws(() => loadConfig({ DEMO_MIN_REAL: '-1' }))
  assert.equal(loadConfig({ NODE_ENV: 'production', SEED_ON_START: '1' }).seedOnStart, false)
  assert.equal(loadConfig({ SEED_ON_START: '1' }).seedOnStart, true)
})

test('demonstração em todos os estados: cria até o total em cada UF e remove de todos', async () => {
  const fresh = await startApp({ seedStates: [] })
  try {
    const a = fresh.client()
    assert.equal((await a.post('/admin/api/login', { json: { password: 'senha-admin-de-teste' } })).status, 200)
    let r = await a.post('/admin/api/action', { json: { kind: 'demo', action: 'create', state: 'all', count: 3 } })
    assert.equal(r.status, 200)
    assert.equal(r.data.states, 27)
    assert.equal(r.data.created, 81)
    const per = await fresh.ctx.db.all('SELECT state, COUNT(*) AS n FROM profiles WHERE is_seed = 1 GROUP BY state')
    assert.equal(per.length, 27)
    assert.ok(per.every(row => Number(row.n) === 3))
    r = await a.post('/admin/api/action', { json: { kind: 'demo', action: 'create', state: 'all', count: 3 } })
    assert.equal(r.data.created, 0, 'idempotente')
    r = await a.post('/admin/api/action', { json: { kind: 'demo', action: 'remove', state: 'all' } })
    assert.equal(r.data.removed, 81)
    assert.equal(Number((await fresh.ctx.db.get('SELECT COUNT(*) AS n FROM profiles WHERE is_seed = 1')).n), 0)
  } finally { await fresh.close() }
})
