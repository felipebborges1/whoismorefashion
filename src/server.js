import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { loadConfig, ROOT } from './config.js'
import { openDatabase } from './db.js'
import { HttpError, input, normalizeInstagram, escapeHtml, safeEqual } from './util.js'
import { createPayment } from './adapters/payment.js'
import { createMessaging } from './adapters/messaging.js'
import { createIdentity } from './adapters/identity.js'
import { sessionMiddleware, accountAction, currentAccount } from './sessions.js'
import { createPair, releasePair, castVote, ranking, daily, finalPair, finalVote, reactions, react } from './game.js'
import { startCheckout, applyPaymentStatus, purchaseStatus } from './purchases.js'
import { verificationState, verificationAction, uploadPhoto, modelArea } from './angel.js'
import { requireAdmin, adminLogin, adminLogout, overview, adminAction } from './admin.js'
import { ELIGIBLE, REAL } from './profiles.js'
import { render, stateVars } from './views.js'
import { soundtrackWav } from './assets.js'

/** Resolve a UF por: domínio próprio (states.json/STATE_DOMAINS) → subdomínio de BASE_DOMAIN → prefixo /uf. */
export function stateResolver(config) {
  return (req, res, next) => {
    const host = (req.hostname || '').toLowerCase()
    const legacy = config.legacyDomains[host]
    if (legacy && config.baseDomain && config.bySlug.has(legacy)) {
      return res.redirect(301, `${config.publicScheme}://${legacy}.${config.baseDomain}${req.originalUrl}`)
    }
    if (config.publicHost && !config.baseDomain) {
      if (legacy && config.bySlug.has(legacy)) {
        return res.redirect(301, `${config.publicScheme}://${config.publicHost}/${legacy}${req.originalUrl === '/' ? '/' : req.originalUrl}`)
      }
      if (host === 'www.' + config.publicHost) {
        return res.redirect(301, `${config.publicScheme}://${config.publicHost}${req.originalUrl}`)
      }
    }
    let slug = legacy || config.domainMap.get(host) || null
    if (!slug && config.baseDomain && host.endsWith('.' + config.baseDomain)) {
      const sub = host.slice(0, -(config.baseDomain.length + 1))
      if (config.bySlug.has(sub)) slug = sub
    }
    req.base = ''
    if (!slug) {
      const match = req.url.match(/^\/([a-z]{2})(?=\/|\?|$)/)
      if (match && config.bySlug.has(match[1])) {
        slug = match[1]
        req.base = '/' + slug
        req.url = req.url.slice(3)
        if (!req.url.startsWith('/')) req.url = '/' + req.url
      }
    }
    if (!slug && config.defaultState) slug = config.defaultState
    req.state = slug ? config.bySlug.get(slug) : null
    next()
  }
}

export async function createApp(options = {}) {
  const config = options.config || loadConfig(options.env)
  const ctx = {
    config,
    db: options.db || await openDatabase({ url: options.databaseUrl || config.databaseUrl, authToken: config.databaseAuthToken }),
    now: options.now || (() => Date.now()),
    log: options.log || console.log,
    payment: options.payment || createPayment(config),
    identity: options.identity || createIdentity(config),
    messaging: null
  }
  ctx.messaging = options.messaging || createMessaging(config, ctx.log)
  if (config.production && !config.secret) throw new Error('Defina APP_SECRET em produção.')
  if (config.production && !ctx.db.remote) {
    ctx.log('[aviso] DATABASE_URL aponta para arquivo local. No Render free o disco é apagado a cada deploy/reinício: use o Turso (libsql://...).')
  }

  const app = express()
  app.locals.ctx = ctx
  app.set('trust proxy', Number(config.env.TRUST_PROXY ?? 1))
  app.disable('x-powered-by')

  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' })
    next()
  })
  app.use('/static', express.static(path.join(ROOT, 'public/static'), { maxAge: config.production ? '7d' : 0 }))
  app.get('/static/duel-soundtrack.wav', (req, res) => res.type('audio/wav').set('Cache-Control', 'public, max-age=604800').send(soundtrackWav()))
  app.get('/healthz', (req, res) => res.json({ ok: true }))
  app.get('/favicon.ico', (req, res) => res.status(204).end())

  app.use(stateResolver(config))
  if (config.sitePassword) app.use(sitePasswordGate(config.sitePassword))
  app.use(sessionMiddleware(ctx))

  // Proteção CSRF simples: POST de outra origem é recusado (webhooks ficam de fora).
  app.use((req, res, next) => {
    if (req.method !== 'POST' || req.path.startsWith('/api/webhooks/')) return next()
    const origin = req.get('origin')
    let host = null
    try { host = origin && new URL(origin).host } catch { host = 'invalid' }
    if (origin && host !== req.get('host')) return res.status(403).json({ error: 'Origem não permitida.' })
    next()
  })
  app.use(express.urlencoded({ extended: false, limit: '20kb' }))
  app.use(express.json({ limit: '20kb' }))

  const wrap = handler => async (req, res, next) => {
    try {
      const result = await handler(req, res)
      if (result === undefined || res.headersSent) return
      if (result === null) return res.status(204).end()
      res.set('Cache-Control', 'no-store').json(result)
    } catch (error) { next(error) }
  }
  const needState = (req, res, next) => (req.state ? next() : next(new HttpError(404, 'Estado não identificado.')))
  // Express 4 não captura promessas rejeitadas: todo handler assíncrono fora do wrap passa por aqui.
  const handle = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
  const page = (template, pageName) => handle(async (req, res) => {
    if (!req.state) return res.status(404).send(render('estados', chooserVars(req)))
    const vars = await stateVars(ctx, req, pageName)
    res.set('Cache-Control', 'no-store').type('html').send(render(template, vars))
  })

  // ---------- admin (global, todas as UFs) ----------
  // Painel admin: em ADMIN_PATH (secreto) — página e API ficam sob esse caminho; /admin só existe se for o padrão.
  const adminBase = config.adminPath
  const noIndex = (req, res, next) => { res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' }); next() }
  app.get(adminBase, noIndex, (req, res) => res.type('html').send(render('admin', { authed: req.session?.admin ? '1' : '', adminBase })))
  app.post(adminBase + '/api/login', noIndex, wrap((req, res) => {
    const key = 'admin:' + (req.ip || '')
    if (adminLoginBlocked(key)) throw new HttpError(429, 'Muitas tentativas. Tente de novo em 15 minutos.')
    return adminLogin(ctx, req, res, input(req).password).then(ok => { adminLoginReset(key); return ok }, error => { if (error.status === 401) adminLoginFailed(key); throw error })
  }))
  app.post(adminBase + '/api/logout', noIndex, wrap((req, res) => adminLogout(ctx, req, res)))
  app.get(adminBase + '/api/overview', noIndex, wrap(req => { requireAdmin(req); return overview(ctx, req.query.state) }))
  app.post(adminBase + '/api/action', noIndex, wrap(req => { requireAdmin(req); return adminAction(ctx, input(req)) }))
  app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /api/\n'))

  // ---------- mídia (só perfis elegíveis são públicos) ----------
  app.get('/media/:id', handle(async (req, res) => {
    // foto + "é pública?" numa consulta só
    const photo = await ctx.db.get(`SELECT ph.id, ph.mime, ph.data, ph.profile_id,
      EXISTS (SELECT 1 FROM profiles p WHERE p.id = ph.profile_id AND p.photo_id = ph.id AND ${ELIGIBLE}) AS public
      FROM photos ph WHERE ph.id = :photo`, { photo: req.params.id, terms: config.terms.version })
    if (!photo) return res.status(404).end()
    const isPublic = Boolean(photo.public)
    const owner = req.session?.profile_id && req.session.profile_id === photo.profile_id
    if (!isPublic && !owner && !req.session?.admin) return res.status(404).end()
    res.set({
      'Content-Type': photo.mime,
      'Cache-Control': isPublic ? 'public, max-age=300' : 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    }).send(Buffer.from(photo.data))
  }))

  // ---------- pagamentos ----------
  app.post('/api/webhooks/mercadopago', express.json(), wrap(async req => {
    const secret = config.env.MP_WEBHOOK_SECRET
    if (secret) {
      const signature = Object.fromEntries(String(req.get('x-signature') || '').split(',').map(part => part.trim().split('=')))
      const dataId = req.query['data.id'] || req.body?.data?.id || ''
      const manifest = `id:${String(dataId).toLowerCase()};request-id:${req.get('x-request-id') || ''};ts:${signature.ts};`
      const expected = createHmac('sha256', secret).update(manifest).digest('hex')
      if (!signature.v1 || !safeEqual(signature.v1, expected)) throw new HttpError(401, 'Assinatura inválida.')
    }
    const event = await ctx.payment.parseWebhook(req)
    if (event?.purchaseId) await applyPaymentStatus(ctx, event.purchaseId, event.status, { amount: event.status === 'paid' ? event.amount : undefined })
    return { ok: true }
  }))

  // Rotas por estado
  const api = express.Router()
  api.use(needState)

  api.post('/pair', wrap(req => createPair(ctx, req.state, req.visitor, input(req).previous)))
  api.post('/pair/release', wrap(async req => { await releasePair(ctx, req.state, req.visitor, input(req).token); return null }))
  api.post('/vote', wrap(req => {
    const { token, winner } = input(req)
    return castVote(ctx, req.state, { visitor: req.visitor, accountId: req.session?.account_id, token, winner })
  }))
  api.get('/ranking', wrap(req => ranking(ctx, req.state, req.session?.account_id)))
  api.get('/daily-clock', wrap(async req => {
    const { now, closesAt, final, prize } = await daily(ctx, req.state)
    return { now, closesAt, final, prize }
  }))
  api.post('/final/pair', wrap(req => finalPair(ctx, req.state, req.visitor)))
  api.post('/final/vote', wrap(req => finalVote(ctx, req.state, req.visitor, input(req).token, input(req).winner)))
  api.get('/prize/reaction', wrap(req => reactions(ctx, req.state, req.visitor)))
  api.post('/prize/reaction', wrap(req => react(ctx, req.state, req.visitor, input(req).emoji)))

  api.get('/account', wrap(async req => ({ username: (await currentAccount(ctx, req))?.username || null })))
  api.post('/account', wrap((req, res) => accountAction(ctx, req, res, input(req))))

  const campaignOf = body => {
    const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'src', 'sck']
    const tracked = Object.fromEntries(keys.filter(key => body[key]).map(key => [key, String(body[key]).slice(0, 300)]))
    return Object.keys(tracked).length ? JSON.stringify(tracked) : null
  }
  api.post('/unlock', wrap(req => {
    const body = input(req)
    return startCheckout(ctx, req, { accountId: req.session?.account_id, tier: body.tier, campaign: campaignOf(body) })
  }))
  api.get('/unlock', wrap(async req => {
    const status = await purchaseStatus(ctx, req.session?.account_id, req.query.purchase)
    if (!status) throw new HttpError(404, 'Compra não encontrada.')
    return status
  }))
  api.post('/boost', wrap(req => {
    const body = input(req)
    return startCheckout(ctx, req, { accountId: req.session?.account_id, tier: 'boost', handle: body.handle, campaign: campaignOf(body) })
  }))

  // "Indique uma fashion": só registra o @ para convite. NUNCA publica foto de terceiros.
  api.post('/nominate', wrap(async req => {
    const instagram = normalizeInstagram(input(req).subject)
    if (!instagram) throw new HttpError(400, 'Informe um @ do Instagram válido.')
    const check = await ctx.db.get(`SELECT
        (SELECT COUNT(*) FROM nominations WHERE visitor = :visitor AND created_at > :since) AS recent,
        EXISTS (SELECT 1 FROM profiles p WHERE p.state = :state AND p.instagram = :instagram AND ${REAL}) AS live`,
    { visitor: req.visitor, since: ctx.now() - 3_600_000, state: req.state.slug, instagram, terms: config.terms.version })
    if (check.recent >= 10) throw new HttpError(429, 'Muitas indicações. Tente mais tarde.')
    if (check.live) return { ok: true, message: '@' + instagram + ' já está no jogo.' }
    await ctx.db.run('INSERT INTO nominations (state, instagram, visitor, account_id, created_at) VALUES (?, ?, ?, ?, ?)',
      [req.state.slug, instagram, req.visitor, req.session?.account_id || null, ctx.now()])
    return { ok: true, message: `Indicação recebida! Vamos convidar @${instagram}. A foto só entra no jogo se ela mesma se cadastrar na Angel’s Area e aceitar o termo.` }
  }))
  api.post('/remove', wrap(async req => {
    const body = input(req)
    const subject = String(body.subject || '').trim().slice(0, 500)
    const contact = String(body.contact || '').trim().slice(0, 160)
    if (!subject || !contact) throw new HttpError(400, 'Preencha qual foto e seu contato.')
    await ctx.db.run('INSERT INTO removal_requests (state, subject, contact, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      [req.state.slug, subject, contact, String(body.reason || '').slice(0, 800) || null, ctx.now()])
    return { ok: true }
  }))

  // Angel's Area
  api.get('/verificacao', wrap(req => verificationState(ctx, req)))
  api.post('/verificacao', wrap((req, res) => verificationAction(ctx, req, res, input(req))))
  const rawImage = express.raw({ type: () => true, limit: '7mb' })
  api.post('/verificacao/foto', rawImage, wrap(req => uploadPhoto(ctx, req, req.body)))
  api.get('/modelo', wrap(req => modelArea(ctx, req)))
  api.post('/modelo/foto', rawImage, wrap(async req => { await uploadPhoto(ctx, req, req.body); return modelArea(ctx, req) }))

  app.use('/api', api)

  // [STUB DEV] checkout simulado: aprova na hora e volta para o ranking.
  app.get('/pagamento/simulado', needState, handle(async (req, res, next) => {
    if (ctx.payment.name !== 'stub') return next(new HttpError(404, 'Indisponível.'))
    const status = await purchaseStatus(ctx, req.session?.account_id, req.query.compra)
    if (!status) return next(new HttpError(404, 'Compra não encontrada.'))
    await applyPaymentStatus(ctx, req.query.compra, 'paid')
    ctx.log(`[DEV pagamento] compra ${req.query.compra} aprovada automaticamente (stub)`)
    res.redirect(303, `${req.base}/ranking?pagamento=retorno&compra=${encodeURIComponent(req.query.compra)}`)
  }))

  // ---------- páginas ----------
  function chooserVars(req) {
    const link = state => config.baseDomain ? `${config.publicScheme}://${state.slug}.${config.baseDomain}/` : `/${state.slug}/`
    const items = config.states.map(state => `<li><a href="${escapeHtml(link(state))}"><strong>${escapeHtml(state.uf)}</strong><span>${escapeHtml(state.displayName)}</span><small>${escapeHtml(state.capital)}</small></a></li>`).join('')
    return { items }
  }
  const home = page('app', 'duelo')
  app.get('/', (req, res, next) => {
    if (!req.state) return res.type('html').send(render('estados', chooserVars(req)))
    return home(req, res, next)
  })
  for (const [route, name] of [['ranking', 'ranking'], ['planos', 'planos'], ['remover', 'remover']]) {
    app.get(['/' + route, '/' + route + '.html'], page('app', name))
  }
  app.get('/index.html', (req, res) => res.redirect(301, req.base + '/'))
  app.get(['/login', '/login.html'], page('login', 'login'))
  app.get(['/modelo/verificar', '/modelo/verificar.html'], page('verificar', 'verificar'))
  app.get('/modelo', page('modelo', 'modelo'))

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Não encontrado.' })
    res.status(404).type('html').send(render('estados', chooserVars(req)))
  })
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    const status = error.status || error.statusCode || 500
    if (status >= 500) ctx.log('[erro]', error)
    const message = status >= 500 ? 'Erro interno. Tente de novo.' : error.message
    if (req.path.startsWith('/api/') || req.path.startsWith('/pagamento/')) res.status(status).json({ error: message, ...(error.extra || {}) })
    else res.status(status).type('text').send(message)
  })
  return app
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const config = loadConfig()
  const app = await createApp({ config })
  if (config.seedOnStart) { // nunca em produção (config.seedOnStart já é false com NODE_ENV=production)
    const { seed } = await import('../scripts/seed.js')
    await seed(app.locals.ctx, { onlyIfEmpty: true })
  }
  app.listen(config.port, () => {
    const { db } = app.locals.ctx
    const where = db.remote ? db.url.replace(/^(\w+:\/\/)([^/?]+).*$/, '$1$2') : db.url
    console.log(`Who is More Fashion rodando em http://localhost:${config.port}  (banco: ${where}, pagamento: ${app.locals.ctx.payment.name}, mensagens: ${app.locals.ctx.messaging.name}, CPF: ${app.locals.ctx.identity.name})`)
    if (!config.baseDomain) console.log(`Sem BASE_DOMAIN: use prefixo de UF, ex. http://localhost:${config.port}/mg/`)
  })
}


// Pré-lançamento fechado: HTTP Basic com qualquer usuário e a senha SITE_PASSWORD.
function sitePasswordGate(password) {
  const expected = createHash('sha256').update(password).digest()
  return (req, res, next) => {
    if (req.path.startsWith('/api/webhooks/')) return next() // Mercado Pago não manda senha; a assinatura é conferida na rota
    const header = req.get('authorization') || ''
    const [scheme, encoded] = header.split(' ')
    if (scheme === 'Basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8')
      const given = createHash('sha256').update(decoded.slice(decoded.indexOf(':') + 1)).digest()
      if (timingSafeEqual(given, expected)) return next()
    }
    res.set('WWW-Authenticate', 'Basic realm="Pre-lancamento", charset="UTF-8"').status(401).send('Acesso restrito (pré-lançamento).')
  }
}


// Limite de tentativas de login do admin: 5 erros por IP a cada 15 min (em memória; zera ao reiniciar).
const adminFailures = new Map()
const ADMIN_WINDOW_MS = 15 * 60_000
function adminLoginBlocked(key) {
  const entry = adminFailures.get(key)
  if (!entry) return false
  if (Date.now() - entry.first > ADMIN_WINDOW_MS) { adminFailures.delete(key); return false }
  return entry.count >= 5
}
function adminLoginFailed(key) {
  const entry = adminFailures.get(key)
  if (!entry || Date.now() - entry.first > ADMIN_WINDOW_MS) adminFailures.set(key, { first: Date.now(), count: 1 })
  else entry.count++
  if (adminFailures.size > 10_000) adminFailures.clear()
}
function adminLoginReset(key) { adminFailures.delete(key) }
