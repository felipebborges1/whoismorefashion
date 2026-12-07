import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, PNG, lastCode } from './helpers.js'
import { zonedToUtc } from '../src/time.js'

let env
// 2026-12-01 é dia de prêmio nesta suíte (a final do Top 20 só existe nos dias configurados)
before(async () => { env = await startApp({ env: { PRIZE_DAYS: '2026-12-01,2026-12-25' } }) })
after(() => env?.close())
const tick = (ms = 1000) => { env.clock.t += ms }

// ---------------- voto ----------------

test('voto: par, voto, sequência mantém a vencedora e ranking soma vitória', async () => {
  const browser = env.client()
  const pair = await browser.post('/mg/api/pair')
  assert.equal(pair.status, 200)
  assert.ok(pair.data.token && pair.data.a.id !== pair.data.b.id)
  const before = (await browser.get('/mg/api/ranking')).data.total
  tick()
  const vote = await browser.post('/mg/api/vote?' + new URLSearchParams({ token: pair.data.token, winner: pair.data.a.id }))
  assert.equal(vote.status, 200)
  assert.equal((await browser.get('/mg/api/ranking')).data.total, before + 1)
  tick()
  const again = await browser.post('/mg/api/vote?' + new URLSearchParams({ token: pair.data.token, winner: pair.data.a.id }))
  assert.equal(again.status, 409, 'mesmo token não vota duas vezes')
  const next = await browser.post('/mg/api/pair?previous=' + pair.data.token)
  assert.equal(next.data.kept, pair.data.a.id, 'vencedora continua no próximo duelo')
  assert.equal(next.data.a.id, pair.data.a.id, 'no mesmo lado')
  const wrong = await browser.post('/mg/api/vote?' + new URLSearchParams({ token: next.data.token, winner: 'outra' }))
  assert.equal(wrong.status, 400)
  const stolen = await env.client().post('/mg/api/vote?' + new URLSearchParams({ token: next.data.token, winner: next.data.a.id }))
  assert.equal(stolen.status, 400, 'token de outro visitante não vale')
})

// ---------------- escopo por estado ----------------

test('estado: dados isolados por UF (prefixo, subdomínio e domínio antigo)', async () => {
  const browser = env.client()
  const mg = (await browser.get('/mg/api/ranking')).data
  const sp = (await browser.get('/sp/api/ranking')).data
  assert.ok(mg.rows.every(row => row.instagram.startsWith('exemplo.mg')))
  assert.ok(sp.rows.every(row => row.instagram.startsWith('exemplo.sp')))
  const ba = await browser.post('/ba/api/pair')
  assert.equal(ba.status, 204, 'BA sem perfis não tem duelo')
  const pair = await browser.post('/mg/api/pair')
  tick()
  const cross = await browser.post('/sp/api/vote?' + new URLSearchParams({ token: pair.data.token, winner: pair.data.a.id }))
  assert.equal(cross.status, 400, 'token de MG não vale em SP')
  const html = await browser.get('/sp/')
  assert.match(html.data, /<title>Who is More Fashion SP<\/title>/)
  assert.match(html.data, /"timezone":"America\/Sao_Paulo"/)
  assert.doesNotMatch(html.data, /whoismorefashionbh/)
  const ac = await browser.get('/ac/')
  assert.match(ac.data, /"timezone":"America\/Rio_Branco"/)
  const api = await browser.get('/api/ranking')
  assert.equal(api.status, 404, 'sem UF não há API')

  const sub = await startApp({ env: { BASE_DOMAIN: 'fashion.test' }, seedStates: ['rj'] })
  try {
    const rj = await sub.client('rj.fashion.test').get('/api/ranking')
    assert.equal(rj.status, 200)
    assert.ok(rj.data.rows[0].instagram.startsWith('exemplo.rj'))
    const legacy = await sub.client('whoismorefashionbh.com').get('/ranking?x=1')
    assert.equal(legacy.status, 301)
    assert.equal(legacy.headers.location, 'http://mg.fashion.test/ranking?x=1')
    const root = await sub.client('fashion.test').get('/')
    assert.match(root.data, /Escolha seu estado/)
  } finally { await sub.close() }
})

test('estado: Fashion of the Day usa o fuso local da UF', async () => {
  const mgFinal = zonedToUtc('2026-12-01', '20:00', 'America/Sao_Paulo')
  const acFinal = zonedToUtc('2026-12-01', '20:00', 'America/Rio_Branco')
  assert.equal(acFinal - mgFinal, 2 * 3600_000, 'Acre está 2h atrás de Brasília')
  const saved = env.clock.t
  env.clock.t = Date.parse('2026-12-01T12:00:00Z')
  const mg = (await env.client().get('/mg/api/daily-clock')).data
  const am = (await env.client().get('/am/api/daily-clock')).data
  assert.equal(mg.final.opensAt, mgFinal)
  assert.equal(am.final.opensAt, zonedToUtc('2026-12-01', '20:00', 'America/Manaus'))
  assert.equal(am.final.opensAt - mg.final.opensAt, 3600_000)
  env.clock.t = saved
})

// ---------------- consentimento ----------------

async function verify(browser, instagram, cpf = '529.982.247-25') {
  let r = await browser.post('/mg/api/verificacao', { json: { action: 'inicio', instagram: '@' + instagram, email: instagram + '@example.com' } })
  assert.equal(r.data.needsConsent, true, 'pede aceite do aviso de privacidade')
  r = await browser.post('/mg/api/verificacao', { json: { action: 'inicio', instagram, email: instagram + '@example.com', privacidade: true } })
  assert.equal(r.data.step, 'email-codigo')
  r = await browser.post('/mg/api/verificacao', { json: { action: 'email-codigo', code: lastCode(env.messaging, 'email') } })
  assert.equal(r.data.step, 'telefone')
  r = await browser.post('/mg/api/verificacao', { json: { action: 'telefone', phone: '(31) 99999-0000' } })
  assert.equal(r.data.step, 'telefone-codigo')
  r = await browser.post('/mg/api/verificacao', { json: { action: 'telefone-codigo', code: lastCode(env.messaging, 'sms') } })
  assert.equal(r.data.step, 'cpf')
  r = await browser.post('/mg/api/verificacao', { json: { action: 'cpf', cpf } })
  assert.equal(r.data.step, 'cpf-confirmar')
  return browser.post('/mg/api/verificacao', { json: { action: 'cpf-confirmar' } })
}

test('consentimento: indicação não publica; só entra após 18+, termo, foto e aprovação; retirada é imediata', async () => {
  const visitor = env.client()
  const nominate = await visitor.post('/mg/api/nominate', { body: { subject: '@nova.fashion' } })
  assert.equal(nominate.status, 200)
  assert.match(nominate.data.message, /só entra no jogo se ela mesma/)
  const handles = async () => (await visitor.get('/mg/api/ranking')).data.rows.map(row => row.instagram)
  assert.ok(!(await handles()).includes('nova.fashion'), 'indicação não cria perfil público')

  const angel = env.client()
  let r = await verify(angel, 'nova.fashion')
  assert.equal(r.data.step, 'termo')
  r = await angel.post('/mg/api/verificacao', { json: { action: 'termo', aceito: true, versao: 'versao-velha' } })
  assert.equal(r.status, 409, 'termo precisa ser a versão vigente')
  r = await angel.post('/mg/api/verificacao', { json: { action: 'termo', aceito: true, versao: env.ctx.config.terms.version } })
  assert.equal(r.data.step, 'foto')
  r = await angel.post('/mg/api/verificacao/foto', { body: Buffer.from('não é imagem de verdade'), headers: { 'content-type': 'image/png' } })
  assert.equal(r.status, 400, 'rejeita arquivo que não é imagem')
  r = await angel.post('/mg/api/verificacao/foto', { body: PNG, headers: { 'content-type': 'image/png' } })
  assert.equal(r.data.step, 'em-revisao')
  assert.ok(!(await handles()).includes('nova.fashion'), 'em revisão ainda não aparece')

  const profile = await env.ctx.db.get("SELECT * FROM profiles WHERE instagram = 'nova.fashion'")
  const photoUrl = '/media/' + profile.pending_photo_id
  assert.equal((await visitor.get(photoUrl)).status, 404, 'foto em revisão não é pública')
  const own = await angel.get(photoUrl)
  assert.equal(own.status, 200, 'a dona vê a própria foto')
  assert.equal(own.headers['content-type'], 'image/png')
  assert.ok(own.raw.equals(PNG), 'BLOB volta byte a byte igual ao enviado')

  const admin = env.client()
  assert.equal((await admin.post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'approve' } })).status, 401)
  assert.equal((await admin.post('/admin/api/login', { json: { password: 'senha-admin-de-teste' } })).status, 200)
  assert.equal((await admin.post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'approve' } })).status, 200)
  const overview = (await admin.get('/admin/api/overview?state=mg')).data
  assert.ok(!overview.nominations.some(n => n.instagram === 'nova.fashion'), 'indicação vira "joined"')

  // agora está elegível (sem limite pago, contamos pelo banco)
  const { isEligible } = await import('../src/profiles.js')
  assert.ok(await isEligible(env.ctx, profile.id, 'mg'))
  assert.equal((await visitor.get(photoUrl)).status, 200, 'aprovada: foto pública')
  assert.equal((await angel.get('/mg/api/verificacao')).data.step, 'pronto')
  assert.equal((await angel.get('/mg/api/modelo')).data.instagram, 'nova.fashion')

  // impulso grátis pelo admin (fundadoras): soma duelos; valida quantidade; exige login
  assert.equal((await env.client().post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'boost', duels: 50 } })).status, 401)
  assert.equal((await admin.post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'boost', duels: 0 } })).status, 400)
  assert.equal((await admin.post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'boost', duels: 50 } })).status, 200)
  assert.equal((await admin.post('/admin/api/action', { json: { kind: 'profile', id: profile.id, action: 'boost', duels: 25 } })).status, 200)
  assert.equal((await env.ctx.db.get('SELECT boost_remaining FROM profiles WHERE id = ?', [profile.id])).boost_remaining, 75)
  assert.equal((await admin.get('/admin/api/overview?state=mg')).data.boostDuels, 50)

  r = await angel.post('/mg/api/verificacao', { json: { action: 'retirar', confirmar: true } })
  assert.equal(r.data.step, 'retirado')
  assert.ok(!(await isEligible(env.ctx, profile.id, 'mg')), 'retirada tira do jogo na hora')
  assert.equal((await visitor.get(photoUrl)).status, 404, 'foto apagada')
  for (let i = 0; i < 20; i++) {
    const pair = (await visitor.post('/mg/api/pair')).data
    assert.ok(pair.a.id !== profile.id && pair.b.id !== profile.id)
  }
})

test('consentimento: menor de 18 é barrada e mudança de termo tira do jogo até novo aceite', async () => {
  const minor = env.client()
  const r = await verify(minor, 'menor.teste', '111.444.777-35')
  assert.equal(r.data.step, 'menor')
  assert.equal((await env.ctx.db.get("SELECT status FROM profiles WHERE instagram = 'menor.teste'")).status, 'minor')

  const { isEligible } = await import('../src/profiles.js')
  const seeded = (await env.ctx.db.get("SELECT id FROM profiles WHERE state = 'sp' LIMIT 1")).id
  assert.ok(await isEligible(env.ctx, seeded, 'sp'))
  const original = env.ctx.config.terms.version
  env.ctx.config.terms.version = '2099-01-01'
  try {
    assert.ok(!(await isEligible(env.ctx, seeded, 'sp')), 'termo antigo = fora dos duelos')
    assert.equal((await env.client().post('/sp/api/pair')).status, 204)
  } finally { env.ctx.config.terms.version = original }
})

// ---------------- paywall ----------------

test('paywall: Top 7 grátis, login obrigatório, compra por UF, limite de swipes e ilimitado no Completo', async () => {
  const browser = env.client()
  let ranking = (await browser.get('/mg/api/ranking')).data
  assert.equal(ranking.limit, 7)
  assert.equal(ranking.rows.length, 7)
  assert.ok(ranking.profileCount > 7)
  assert.deepEqual(ranking.prices, { top25: 6780, lifetime: 10000, boost: 990 })

  assert.equal((await browser.post('/mg/api/unlock', { body: { tier: 'lifetime' } })).status, 401)
  assert.equal((await browser.post('/mg/api/account', { body: { action: 'register', username: 'compradora', password: 'curta' } })).status, 400)
  const reg = await browser.post('/mg/api/account', { body: { action: 'register', username: 'compradora', password: 'uma-senha-bem-longa' } })
  assert.equal(reg.status, 200)
  const hash = (await env.ctx.db.get("SELECT password_hash FROM accounts WHERE username = 'compradora'")).password_hash
  assert.match(hash, /^scrypt\$/)

  // swipes grátis (FREE_SWIPES=5 no teste) acabam
  let blocked
  for (let i = 0; i < 6; i++) {
    tick()
    const pair = (await browser.post('/mg/api/pair')).data
    const vote = await browser.post('/mg/api/vote?' + new URLSearchParams({ token: pair.token, winner: pair.a.id }))
    if (vote.status !== 200) { blocked = vote; break }
  }
  assert.equal(blocked?.status, 403)
  assert.equal(blocked.data.swipeLimit, true)
  assert.ok(blocked.data.retryAfterMs > 0)

  const checkout = await browser.post('/mg/api/unlock', { body: { tier: 'top25' } })
  assert.equal(checkout.status, 200)
  assert.match(checkout.data.url, /^\/mg\/pagamento\/simulado\?compra=/)
  const purchase = checkout.data.url.split('compra=')[1]
  assert.equal((await browser.get('/mg/api/unlock?purchase=' + purchase)).data.paid, false)
  assert.equal((await env.client().get('/mg/api/unlock?purchase=' + purchase)).status, 404, 'compra é da conta')
  const pay = await browser.get(checkout.data.url)
  assert.equal(pay.status, 303)
  assert.equal((await browser.get('/mg/api/unlock?purchase=' + purchase)).data.paid, true)
  ranking = (await browser.get('/mg/api/ranking')).data
  assert.equal(ranking.limit, 25)
  assert.equal((await browser.get('/sp/api/ranking')).data.limit, 7, 'compra em MG não libera SP')

  const lifetime = await browser.post('/mg/api/unlock', { body: { tier: 'lifetime' } })
  await browser.get(lifetime.data.url)
  ranking = (await browser.get('/mg/api/ranking')).data
  assert.equal(ranking.rows.length, ranking.profileCount, 'Completo mostra todo mundo')
  tick()
  const pair = (await browser.post('/mg/api/pair')).data
  assert.equal((await browser.post('/mg/api/vote?' + new URLSearchParams({ token: pair.token, winner: pair.a.id }))).status, 200, 'Completo = swipes ilimitados')

  // top25 expira em 30 dias
  const other = env.client()
  await other.post('/mg/api/account', { body: { action: 'register', username: 'outra.conta', password: 'outra-senha-bem-longa' } })
  const c2 = await other.post('/mg/api/unlock', { body: { tier: 'top25' } })
  await other.get(c2.data.url)
  assert.equal((await other.get('/mg/api/ranking')).data.limit, 25)
  const saved = env.clock.t
  env.clock.t += 31 * 86_400_000
  assert.equal((await other.get('/mg/api/ranking')).data.limit, 7)
  env.clock.t = saved

  // impulso: só perfil publicado; dá +50 aparições
  const bad = await browser.post('/mg/api/boost', { body: { handle: '@nao.existe' } })
  assert.equal(bad.status, 404)
  const boost = await browser.post('/mg/api/boost', { body: { handle: '@exemplo.mg01' } })
  await browser.get(boost.data.url)
  assert.equal((await env.ctx.db.get("SELECT boost_remaining FROM profiles WHERE instagram = 'exemplo.mg01'")).boost_remaining >= 49, true)

  // login/logout
  assert.equal((await browser.post('/mg/api/account', { body: { action: 'logout' } })).status, 200)
  assert.equal((await browser.get('/mg/api/account')).data.username, null)
  assert.equal((await browser.post('/mg/api/account', { body: { action: 'login', username: 'compradora', password: 'senha-errada-123' } })).status, 401)
  assert.equal((await browser.post('/mg/api/account', { body: { action: 'login', username: 'compradora', password: 'uma-senha-bem-longa' } })).data.username, 'compradora')
})

// ---------------- Fashion of the Day ----------------

test('Fashion of the Day: Top 10 às 20h, final até 21h, Top 20 com prêmio até 21h30, campeã registrada', async () => {
  const day = '2026-12-01'
  const tz = 'America/Sao_Paulo'
  const saved = env.clock.t
  env.clock.t = zonedToUtc(day, '20:10', tz)
  const browser = env.client()
  let clock = (await browser.get('/mg/api/daily-clock')).data
  assert.equal(clock.final.open, true)
  assert.equal(clock.final.prize, false)
  assert.ok(clock.final.finalists.length >= 2 && clock.final.finalists.length <= 10)
  let pair = (await browser.post('/mg/api/final/pair')).data
  const winner = pair.a.id
  pair = (await browser.post('/mg/api/final/vote?' + new URLSearchParams({ token: pair.token, winner }))).data
  assert.ok(pair.token)
  const reaction = await browser.post('/mg/api/prize/reaction?emoji=' + encodeURIComponent('🔥'))
  assert.equal(reaction.data.mine, '🔥')
  assert.equal((await browser.post('/mg/api/prize/reaction?emoji=abc')).status, 400)

  env.clock.t = zonedToUtc(day, '21:05', tz)
  clock = (await browser.get('/mg/api/daily-clock')).data
  assert.equal(clock.final.prize, true)
  assert.equal(clock.prize.open, true)
  assert.ok(clock.final.finalists.length <= 20)

  env.clock.t = zonedToUtc(day, '21:31', tz)
  const ranking = (await browser.get('/mg/api/ranking')).data
  const champion = ranking.daily.champions.find(entry => entry.day === day)
  assert.ok(champion?.instagram, 'campeã do dia registrada')
  assert.equal((await browser.post('/mg/api/final/pair')).status, 409, 'final fechada')
  env.clock.t = saved
})

test('dia sem prêmio: Top 10 normal e campeã registrada, sem final do Top 20 nem prêmio; prize aponta o próximo dia configurado', async () => {
  const day = '2026-12-07'
  const tz = 'America/Sao_Paulo'
  const app = await startApp({ env: { PRIZE_DAYS: '2026-12-25' }, seedStates: ['mg'], at: '2026-12-07T15:00:00Z' })
  try {
    const browser = app.client()
    let clock = (await browser.get('/mg/api/daily-clock')).data
    assert.equal(clock.prize.day, '2026-12-25')
    assert.equal(clock.prize.today, false)
    assert.equal(clock.prize.open, false)
    assert.equal(clock.prize.opensAt, zonedToUtc('2026-12-25', '21:00', tz))

    app.clock.t = zonedToUtc(day, '20:10', tz)
    clock = (await browser.get('/mg/api/daily-clock')).data
    assert.equal(clock.final.open, true)
    assert.equal(clock.final.prize, false)
    let pair = (await browser.post('/mg/api/final/pair')).data
    const winner = pair.a.id
    pair = (await browser.post('/mg/api/final/vote?' + new URLSearchParams({ token: pair.token, winner }))).data
    assert.ok(pair.token)
    // token do Top 20 forjado num dia sem prêmio: recusado com 409 explicando
    await app.ctx.db.run("INSERT INTO final_tokens (token, state, day, phase, visitor, a, b, streak, created_at) SELECT 'forjado', state, day, 'top20', visitor, a, b, 0, created_at FROM final_tokens WHERE token = ?", [pair.token])
    const forged = await browser.post('/mg/api/final/vote?' + new URLSearchParams({ token: 'forjado', winner: pair.a.id }))
    assert.equal(forged.status, 409)
    assert.match(forged.data.error, /não tem final do Top 20/)

    app.clock.t = zonedToUtc(day, '21:05', tz)
    clock = (await browser.get('/mg/api/daily-clock')).data
    assert.equal(clock.final.open, false, 'sem final do Top 20 aberta')
    assert.equal(clock.final.prize, false)
    assert.equal(clock.final.opensAt, zonedToUtc('2026-12-08', '20:00', tz), 'próximo evento é o Top 10 de amanhã')
    assert.equal(clock.prize.open, false)
    const closed = await browser.post('/mg/api/final/pair')
    assert.equal(closed.status, 409)
    assert.match(closed.data.error, /próxima é em 25\/12/)
    const ranking = (await browser.get('/mg/api/ranking')).data
    assert.ok(ranking.daily.champions.find(entry => entry.day === day)?.instagram, 'campeã do Top 10 registrada')
    const row = await app.ctx.db.get('SELECT * FROM daily_results WHERE state = ? AND day = ?', ['mg', day])
    assert.ok(row.champion_id)
    assert.equal(row.prize_winner_id, null)
    assert.equal(row.prize_cents, null)
  } finally { await app.close() }
})

test('sem dias de prêmio configurados: prize é null; no dia de prêmio a final do Top 20 funciona e paga', async () => {
  const tz = 'America/Sao_Paulo'
  const none = await startApp({ env: { PRIZE_DAYS: 'none' }, seedStates: ['mg'], at: '2026-12-25T15:00:00Z' })
  try {
    assert.equal((await none.client().get('/mg/api/daily-clock')).data.prize, null)
    none.clock.t = zonedToUtc('2026-12-25', '21:05', tz)
    assert.equal((await none.client().post('/mg/api/final/pair')).status, 409)
  } finally { await none.close() }

  const day = '2026-12-25'
  const app = await startApp({ env: { PRIZE_DAYS: day }, seedStates: ['mg'], at: '2026-12-25T15:00:00Z' })
  try {
    const browser = app.client()
    assert.equal((await browser.get('/mg/api/daily-clock')).data.prize.today, true)
    app.clock.t = zonedToUtc(day, '21:05', tz)
    const clock = (await browser.get('/mg/api/daily-clock')).data
    assert.equal(clock.final.prize, true)
    assert.equal(clock.final.open, true)
    assert.equal(clock.prize.open, true)
    const pair = (await browser.post('/mg/api/final/pair')).data
    const next = await browser.post('/mg/api/final/vote?' + new URLSearchParams({ token: pair.token, winner: pair.a.id }))
    assert.equal(next.status, 200)
    app.clock.t = zonedToUtc(day, '21:31', tz)
    assert.equal((await browser.get('/mg/api/daily-clock')).data.prize, null, 'depois da última final não há próxima')
    const row = await app.ctx.db.get('SELECT * FROM daily_results WHERE state = ? AND day = ?', ['mg', day])
    assert.equal(row.prize_winner_id, pair.a.id)
    assert.equal(row.prize_cents, 50000)
  } finally { await app.close() }
})

test('páginas: rotas principais renderizam com a UF e sem nome fixo de cidade', async () => {
  const browser = env.client()
  for (const path of ['/rs/', '/rs/ranking', '/rs/planos', '/rs/remover', '/rs/login', '/rs/modelo/verificar', '/rs/modelo']) {
    const page = await browser.get(path)
    assert.equal(page.status, 200, path)
    assert.doesNotMatch(page.data, /Fashion BH|de BH|whoismorefashionbh/, path)
  }
  const removal = await browser.post('/rs/api/remove', { body: { subject: '@alguem', contact: 'a@b.com' } })
  assert.equal(removal.status, 200)
  const csrf = await browser.post('/rs/api/remove', { body: { subject: '@x', contact: 'y' }, headers: { origin: 'https://malicioso.example' } })
  assert.equal(csrf.status, 403)
})

// ---------------- atomicidade (batch) ----------------

test('atomicidade: votos simultâneos no mesmo duelo contam uma vez; pagamento repetido soma o impulso uma vez', async () => {
  const browser = env.client()
  tick(60_000)
  const duel = (await browser.post('/mg/api/pair')).data
  const rating = async () => (await env.ctx.db.get('SELECT wins FROM profiles WHERE id = ?', [duel.a.id])).wins
  const winsBefore = await rating()
  const votesBefore = (await env.ctx.db.get('SELECT COUNT(*) AS n FROM votes')).n
  const query = '/mg/api/vote?' + new URLSearchParams({ token: duel.token, winner: duel.a.id })
  const results = await Promise.all([browser.post(query), browser.post(query), browser.post(query)])
  assert.equal(results.filter(r => r.status === 200).length, 1, 'só um voto aceito')
  assert.equal((await env.ctx.db.get('SELECT COUNT(*) AS n FROM votes')).n, votesBefore + 1)
  assert.equal(await rating(), winsBefore + 1)
  // direto na função: as leituras dos três acontecem antes de qualquer escrita; só a "reivindicação" do batch segura
  const { castVote } = await import('../src/game.js')
  tick(60_000)
  const second = (await browser.post('/mg/api/pair')).data
  const visitor = browser.jar.get('vid')
  const outcomes = await Promise.allSettled([1, 2, 3].map(() => castVote(env.ctx, env.ctx.config.bySlug.get('mg'), { visitor, token: second.token, winner: second.b.id })))
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1)
  assert.ok(outcomes.filter(o => o.status === 'rejected').every(o => o.reason.status === 409))
  assert.equal((await env.ctx.db.get('SELECT COUNT(*) AS n FROM votes')).n, votesBefore + 2)

  const { applyPaymentStatus } = await import('../src/purchases.js')
  const buyer = env.client()
  await buyer.post('/mg/api/account', { body: { action: 'register', username: 'impulso.duplo', password: 'senha-bem-longa-123' } })
  const target = await env.ctx.db.get("SELECT id, boost_remaining FROM profiles WHERE instagram = 'exemplo.mg02'")
  const checkout = (await buyer.post('/mg/api/boost', { body: { handle: '@exemplo.mg02' } })).data
  await Promise.all([1, 2, 3].map(() => applyPaymentStatus(env.ctx, checkout.purchase, 'paid')))
  const after = await env.ctx.db.get('SELECT boost_remaining FROM profiles WHERE id = ?', [target.id])
  assert.equal(after.boost_remaining, target.boost_remaining + env.ctx.config.plans.boostDuels)
})

test('reinício: o fechamento do dia é calculado sob demanda (sem timer), inclusive num processo novo', async () => {
  const { startApp } = await import('./helpers.js')
  const day = '2026-12-02'
  const tz = 'America/Sao_Paulo'
  const fresh = await startApp({ seedStates: ['mg'], at: '2026-12-02T15:00:00Z' })
  try {
    assert.equal((await fresh.ctx.db.get('SELECT COUNT(*) AS n FROM daily_results')).n, 0, 'nada fechado antes de alguém consultar')
    fresh.clock.t = zonedToUtc(day, '21:31', tz)
    const ranking = (await fresh.client().get('/mg/api/ranking')).data
    assert.ok(ranking.daily.champions.find(entry => entry.day === day)?.instagram, 'campeã calculada na primeira consulta após o fechamento')
    const again = (await fresh.client().get('/mg/api/ranking')).data
    assert.deepEqual(again.daily.champions, ranking.daily.champions, 'idempotente')
  } finally { await fresh.close() }
})

test('SMS desligado: e-mail confirmado vai direto para o CPF', async () => {
  const off = await startApp({ env: { SMS_ENABLED: '0' } })
  try {
    const browser = off.client()
    let r = await browser.post('/mg/api/verificacao', { json: { action: 'inicio', instagram: 'semsms', email: 'semsms@example.com', privacidade: true } })
    assert.equal(r.data.step, 'email-codigo')
    r = await browser.post('/mg/api/verificacao', { json: { action: 'email-codigo', code: lastCode(off.messaging, 'email') } })
    assert.equal(r.data.step, 'cpf')
    assert.equal(off.messaging.outbox.filter(m => m.channel === 'sms').length, 0)
  } finally { await off.close() }
})

// ---------------- CPF manual (IDENTITY_PROVIDER=manual) ----------------

test('CPF manual: adulta vai direto ao termo, CPF cifrado; admin confere, aprova com checkbox e o CPF é apagado; recusa apaga dados', async () => {
  const manual = await startApp({ env: { SMS_ENABLED: '0', IDENTITY_PROVIDER: 'manual' }, seedStates: [] })
  try {
    const cpfStep = async (instagram) => {
      const browser = manual.client()
      let r = await browser.post('/mg/api/verificacao', { json: { action: 'inicio', instagram, email: instagram + '@example.com', privacidade: true } })
      r = await browser.post('/mg/api/verificacao', { json: { action: 'email-codigo', code: lastCode(manual.messaging, 'email') } })
      assert.equal(r.data.step, 'cpf')
      assert.equal(r.data.manualCpf, true)
      assert.equal(r.data.simulatedCpf, false, 'sem nota de CPF simulado')
      return browser
    }
    const finish = async browser => {
      let r = await browser.post('/mg/api/verificacao', { json: { action: 'termo', aceito: true, versao: manual.ctx.config.terms.version } })
      assert.equal(r.data.step, 'foto')
      r = await browser.post('/mg/api/verificacao/foto', { body: PNG, headers: { 'content-type': 'image/png' } })
      assert.equal(r.data.step, 'em-revisao')
    }

    const page = await manual.client().get('/mg/modelo/verificar')
    assert.match(page.data, /name="nascimento"/)
    assert.match(page.data, /vai conferir o CPF e a idade antes de publicar/)

    // adulta
    const adult = await cpfStep('adulta.manual')
    let r = await adult.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '529.982.247-25', nome: 'Maria', nascimento: '1990-05-10' } })
    assert.equal(r.status, 400, 'nome completo obrigatório')
    r = await adult.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '529.982.247-25', nome: 'Maria da Silva', nascimento: '1990-02-30' } })
    assert.equal(r.status, 400, 'data inválida')
    r = await adult.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '529.982.247-25', nome: '  Maria   da Silva ', nascimento: '1990-05-10' } })
    assert.equal(r.data.step, 'termo', 'sem etapa cpf-confirmar')
    let row = await manual.ctx.db.get("SELECT * FROM profiles WHERE instagram = 'adulta.manual'")
    assert.equal(row.adult, 1)
    assert.equal(row.cpf_name, 'Maria da Silva')
    assert.equal(row.birth_date, '1990-05-10')
    assert.ok(row.cpf_hmac)
    assert.match(row.cpf_enc, /^v1:/)
    assert.ok(!row.cpf_enc.includes('52998224725'), 'CPF não fica em claro')
    assert.equal(row.cpf_tries, 3, 'erros de nome/data não gastam tentativa')
    await finish(adult)

    // CPF repetido no mesmo estado
    const dup = await cpfStep('duplicada.manual')
    r = await dup.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '52998224725', nome: 'Outra Pessoa', nascimento: '1991-01-01' } })
    assert.equal(r.status, 409)
    // CPF inválido gasta tentativa
    r = await dup.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '123.456.789-00', nome: 'Outra Pessoa', nascimento: '1991-01-01' } })
    assert.equal(r.status, 400)
    assert.equal((await manual.ctx.db.get("SELECT cpf_tries FROM profiles WHERE instagram = 'duplicada.manual'")).cpf_tries, 2)

    // menor pela data declarada: faz 18 amanhã (data local de MG)
    const minor = await cpfStep('menor.manual')
    r = await minor.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '111.444.777-35', nome: 'Julia Menor', nascimento: '2008-12-02' } })
    assert.equal(r.data.step, 'menor')
    row = await manual.ctx.db.get("SELECT * FROM profiles WHERE instagram = 'menor.manual'")
    assert.equal(row.status, 'minor')
    assert.equal(row.adult, 0)
    assert.equal(row.cpf_name, null)
    assert.equal(row.birth_date, null)
    assert.equal(row.cpf_enc, null)

    // segunda adulta, que será recusada
    const other = await cpfStep('recusada.manual')
    r = await other.post('/mg/api/verificacao', { json: { action: 'cpf', cpf: '935.411.347-80', nome: 'Ana Recusada', nascimento: '2000-01-01' } })
    assert.equal(r.data.step, 'termo')
    await finish(other)

    // admin
    const admin = manual.client()
    await admin.post('/admin/api/login', { json: { password: 'senha-admin-de-teste' } })
    const overview = (await admin.get('/admin/api/overview?state=mg')).data
    assert.equal(overview.manualCpf, true)
    const review = overview.review.find(item => item.instagram === 'adulta.manual')
    assert.equal(review.cpf, '529.982.247-25', 'CPF decifrado e formatado para o admin')
    assert.equal(review.cpf_name, 'Maria da Silva')
    assert.equal(review.birth_date, '1990-05-10')
    assert.equal(review.age, 36)
    assert.ok(!('cpf_enc' in review), 'texto cifrado não vai para o navegador')

    const id = (await manual.ctx.db.get("SELECT id FROM profiles WHERE instagram = 'adulta.manual'")).id
    r = await admin.post('/admin/api/action', { json: { kind: 'profile', id, action: 'approve' } })
    assert.equal(r.status, 400, 'sem o checkbox não aprova')
    assert.equal((await manual.ctx.db.get('SELECT status FROM profiles WHERE id = ?', [id])).status, 'review')
    r = await admin.post('/admin/api/action', { json: { kind: 'profile', id, action: 'approve', conferido: true } })
    assert.equal(r.status, 200)
    row = await manual.ctx.db.get('SELECT * FROM profiles WHERE id = ?', [id])
    assert.equal(row.status, 'approved')
    assert.equal(row.cpf_enc, null, 'CPF cifrado apagado após aprovar')
    assert.ok(row.cpf_hmac, 'fica só o HMAC')
    assert.equal(row.cpf_checked_at, manual.clock.t)
    const published = (await admin.get('/admin/api/overview?state=mg')).data.published.find(item => item.id === id)
    assert.equal(published.cpf_checked_at, manual.clock.t)

    const rejectId = (await manual.ctx.db.get("SELECT id FROM profiles WHERE instagram = 'recusada.manual'")).id
    r = await admin.post('/admin/api/action', { json: { kind: 'profile', id: rejectId, action: 'reject' } })
    assert.equal(r.status, 200)
    row = await manual.ctx.db.get('SELECT * FROM profiles WHERE id = ?', [rejectId])
    assert.equal(row.status, 'rejected')
    assert.equal(row.cpf_enc, null)
    assert.equal(row.cpf_name, null)
    assert.equal(row.birth_date, null)
    assert.equal(row.photo_id, null)
    assert.equal((await other.get('/mg/api/verificacao')).data.step, 'recusado')
  } finally { await manual.close() }
})

test('CPF: modo manual é permitido em produção aberta; stub continua proibido; migração é idempotente', async () => {
  const { createIdentity } = await import('../src/adapters/identity.js')
  const base = { production: true, sitePassword: '', env: {} }
  assert.equal(createIdentity({ ...base, identityProvider: 'manual' }).name, 'manual')
  assert.throws(() => createIdentity({ ...base, identityProvider: 'stub' }), /não é permitido/)
  assert.equal(createIdentity({ ...base, sitePassword: 'x', identityProvider: 'stub' }).name, 'stub')

  const { openDatabase } = await import('../src/db.js')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const dir = mkdtempSync(path.join(tmpdir(), 'fashion-mig-'))
  try {
    const url = 'file:' + path.join(dir, 'm.db')
    // simula o banco de produção antigo: tabela profiles sem as colunas novas
    const fresh = await openDatabase({ url })
    await fresh.run('ALTER TABLE profiles DROP COLUMN cpf_enc')
    await fresh.run('ALTER TABLE profiles DROP COLUMN cpf_checked_at')
    assert.ok(!(await fresh.all('PRAGMA table_info(profiles)')).some(c => c.name === 'cpf_enc'))
    fresh.close()
    for (let i = 0; i < 2; i++) {
      const db = await openDatabase({ url })
      const columns = (await db.all('PRAGMA table_info(profiles)')).map(c => c.name)
      assert.ok(columns.includes('cpf_enc') && columns.includes('cpf_checked_at'))
      db.close()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }

  const { encryptText, decryptText } = await import('../src/util.js')
  const a = encryptText('s', 'cpf-enc:v1', '52998224725', 'p1')
  assert.notEqual(a, encryptText('s', 'cpf-enc:v1', '52998224725', 'p1'), 'IV aleatório')
  assert.equal(decryptText('s', 'cpf-enc:v1', a, 'p1'), '52998224725')
  assert.equal(decryptText('s', 'cpf-enc:v1', a, 'p2'), null, 'ligado ao perfil')
  assert.equal(decryptText('outro', 'cpf-enc:v1', a, 'p1'), null)
})

test('admin em caminho secreto: /admin some, API sob o caminho, login com limite de tentativas', async () => {
  const sec = await startApp({ env: { ADMIN_PATH: '/painel-k29xq7' } })
  try {
    const c = sec.client()
    assert.equal((await c.get('/admin')).status, 404)
    assert.equal((await c.post('/admin/api/login', { json: { password: 'senha-admin-de-teste' } })).status, 404)
    const page = await c.get('/painel-k29xq7')
    assert.equal(page.status, 200)
    assert.match(page.headers['x-robots-tag'], /noindex/)
    for (let i = 0; i < 5; i++) assert.equal((await c.post('/painel-k29xq7/api/login', { json: { password: 'errada' } })).status, 401)
    assert.equal((await c.post('/painel-k29xq7/api/login', { json: { password: 'senha-admin-de-teste' } })).status, 429, 'bloqueia após 5 erros')
    const other = sec.client()
    assert.equal((await other.get('/painel-k29xq7/api/overview')).status, 401)
  } finally { await sec.close() }
})
