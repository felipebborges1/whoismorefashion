import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'))
}

export function loadConfig(env = process.env) {
  const site = readJson('config/states.json')
  const terms = readJson('config/terms.json')
  const states = site.states.map(state => ({ ...state, slug: state.slug.toLowerCase() }))
  const bySlug = new Map(states.map(state => [state.slug, state]))
  if (states.length !== 27) throw new Error('states.json deve ter as 27 UFs')

  // LEGACY_DOMAINS="velho.com=mg,www.velho.com=mg" complementa legacyDomains do states.json
  const legacyDomains = { ...(site.legacyDomains || {}) }
  for (const pair of (env.LEGACY_DOMAINS || '').split(',').map(item => item.trim()).filter(Boolean)) {
    const [host, slug] = pair.split('=')
    if (host && slug) legacyDomains[host.toLowerCase()] = slug.toLowerCase()
  }
  // STATE_DOMAINS="fashionbh.com.br=mg,fashionsp.com.br=sp" — domínio próprio por UF
  const domainMap = new Map()
  for (const state of states) for (const domain of state.domains || []) domainMap.set(domain.toLowerCase(), state.slug)
  for (const pair of (env.STATE_DOMAINS || '').split(',').map(item => item.trim()).filter(Boolean)) {
    const [host, slug] = pair.split('=')
    if (host && bySlug.has(slug?.toLowerCase())) domainMap.set(host.toLowerCase(), slug.toLowerCase())
  }

  // Dias com final do Top 20 valendo prêmio (data local da UF, 'AAAA-MM-DD').
  // PRIZE_DAYS (env, separado por vírgula) substitui o "prizeDays" do states.json; PRIZE_DAYS=none desliga.
  // Vazio/ausente: vale o states.json ("prizeDays" do site; uma UF pode ter o seu próprio "prizeDays").
  const envPrizeDays = (env.PRIZE_DAYS || '').trim()
  const prizeDaysOverride = envPrizeDays ? parsePrizeDays(envPrizeDays.toLowerCase() === 'none' ? [] : envPrizeDays.split(','), 'PRIZE_DAYS') : null
  const sitePrizeDays = parsePrizeDays(site.prizeDays || [], 'states.json prizeDays')
  for (const state of states) {
    state.prizeDays = prizeDaysOverride || (Array.isArray(state.prizeDays) ? parsePrizeDays(state.prizeDays, `states.json ${state.slug}.prizeDays`) : sitePrizeDays)
  }

  const production = env.NODE_ENV === 'production'
  return {
    production,
    port: Number(env.PORT || 3000),
    // DATABASE_URL: file:... (dev/testes) ou libsql://...turso.io (produção). DB_PATH antigo ainda vale como file:.
    databaseUrl: env.DATABASE_URL || 'file:' + (env.DB_PATH ? path.resolve(env.DB_PATH) : path.join(ROOT, 'data', 'fashion.db')),
    databaseAuthToken: env.DATABASE_AUTH_TOKEN || '',
    baseDomain: (env.BASE_DOMAIN || '').toLowerCase().replace(/^\.+/, ''),
    // Modo caminho (sem BASE_DOMAIN): host canônico. www.<PUBLIC_HOST> e domínios antigos recebem 301 para https://<PUBLIC_HOST>/<uf>/...
    publicHost: (env.PUBLIC_HOST || '').toLowerCase().replace(/^www\./, ''),
    publicScheme: env.PUBLIC_SCHEME || (production ? 'https' : 'http'),
    adminPassword: env.ADMIN_PASSWORD || '',
    // Endereço secreto do painel (ex.: /painel-k29xq7). Com ele definido, /admin responde 404.
    adminPath: (() => {
      const raw = String(env.ADMIN_PATH || '/admin').trim().replace(/\/+$/, '')
      const value = raw.startsWith('/') ? raw : '/' + raw
      if (!/^\/[A-Za-z0-9_-]{4,64}$/.test(value)) throw new Error('ADMIN_PATH inválido: use só letras, números, - e _ (4 a 64), ex.: /painel-k29xq7')
      return value
    })(),
    // Pré-lançamento fechado: com SITE_PASSWORD o site inteiro pede senha (HTTP Basic) e os stubs são permitidos em produção.
    sitePassword: env.SITE_PASSWORD || '',
    secret: env.APP_SECRET || (production ? '' : 'dev-secret-nao-use-em-producao'),
    gtmId: env.GTM_ID || '',
    contactEmail: env.CONTACT_EMAIL || 'contato@example.com',
    freeSwipes: Number(env.FREE_SWIPES || 40),
    freeWindowMs: Number(env.FREE_WINDOW_MINUTES || 30) * 60_000,
    paymentProvider: env.PAYMENT_PROVIDER || 'stub',
    messagingProvider: env.MESSAGING_PROVIDER || 'console',
    // SMS_ENABLED=1 liga a etapa do celular na Angel's Area (Twilio). Desligado: e-mail → CPF direto.
    smsEnabled: env.SMS_ENABLED === '1',
    identityProvider: env.IDENTITY_PROVIDER || 'stub',
    // SEED_ON_START=1 só vale fora de produção (dev/demo local). Em produção, demonstração só pelo painel admin.
    seedOnStart: env.SEED_ON_START === '1' && !production,
    // Perfis de demonstração aparecem nos duelos de uma UF enquanto ela tiver menos que DEMO_MIN_REAL perfis reais.
    demoMinReal: (() => {
      const raw = String(env.DEMO_MIN_REAL ?? '').trim()
      const value = raw === '' ? 8 : Number(raw)
      if (!Number.isInteger(value) || value < 0) throw new Error('DEMO_MIN_REAL inválido: use um inteiro >= 0 (padrão 8)')
      return value
    })(),
    env,
    states,
    bySlug,
    legacyDomains,
    domainMap,
    defaultState: site.defaultState || null,
    schedule: site.schedule,
    prizeDays: prizeDaysOverride || sitePrizeDays,
    inviteMessage: site.inviteMessage || '',
    prices: site.prices,
    plans: site.plans,
    terms
  }
}

function parsePrizeDays(list, source) {
  const days = list.map(item => String(item).trim()).filter(Boolean)
  for (const day of days) {
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day
    if (!valid) throw new Error(`${source}: data inválida "${day}" (use AAAA-MM-DD)`)
  }
  return [...new Set(days)].sort()
}

export function termsFor(config, state) {
  const fill = text => text
    .replaceAll('{displayName}', state.displayName)
    .replaceAll('{stateName}', state.name)
    .replaceAll('{cityShort}', state.cityShort)
    .replaceAll('{contactEmail}', config.contactEmail)
    .replaceAll('{version}', config.terms.version)
  return { version: config.terms.version, terms: fill(config.terms.terms), privacy: fill(config.terms.privacy) }
}
