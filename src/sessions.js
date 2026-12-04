import { id, sha256, hashPassword, verifyPassword, safeEqual, HttpError } from './util.js'
import { q } from './db.js'

const SESSION_DAYS = 60
const YEAR = 365 * 86_400_000

export function parseCookies(req) {
  const out = {}
  for (const part of (req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return out
}

export function setCookie(req, res, name, value, maxAgeMs) {
  const secure = req.secure ? '; Secure' : ''
  const age = maxAgeMs == null ? '' : '; Max-Age=' + Math.floor(maxAgeMs / 1000)
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${age}${secure}`)
}

/** Middleware: visitante anônimo (cookie essencial "vid") + sessão ("sid") se existir. */
export function sessionMiddleware(ctx) {
  return async (req, res, next) => {
    try {
      await loadSession(ctx, req, res)
      next()
    } catch (error) { next(error) }
  }
}

async function loadSession(ctx, req, res) {
  const cookies = parseCookies(req)
  let visitor = cookies.vid
  if (!visitor || !/^[\w-]{16,40}$/.test(visitor)) {
    visitor = id(16)
    setCookie(req, res, 'vid', visitor, YEAR)
  }
  req.visitor = visitor
  req.session = null
  if (cookies.sid) {
    const row = await ctx.db.get('SELECT * FROM sessions WHERE id = ?', [sha256(cookies.sid)])
    if (row && row.expires_at > ctx.now()) req.session = row
  }
}

export async function ensureSession(ctx, req, res, fields = {}) {
  if (req.session && !fields.rotate) {
    const updates = Object.entries(fields).filter(([key]) => ['account_id', 'profile_id', 'admin'].includes(key))
    if (updates.length) {
      await ctx.db.run(`UPDATE sessions SET ${updates.map(([key]) => key + ' = ?').join(', ')} WHERE id = ?`,
        [...updates.map(([, value]) => value), req.session.id])
      for (const [key, value] of updates) req.session[key] = value
    }
    return req.session
  }
  // cria sessão nova (e rotaciona o token no login), preservando o vínculo anterior
  const previous = req.session || {}
  const token = id(32)
  const row = {
    id: sha256(token),
    account_id: 'account_id' in fields ? fields.account_id : previous.account_id ?? null,
    profile_id: 'profile_id' in fields ? fields.profile_id : previous.profile_id ?? null,
    admin: 'admin' in fields ? fields.admin : previous.admin ?? 0,
    created_at: ctx.now(),
    expires_at: ctx.now() + SESSION_DAYS * 86_400_000
  }
  await ctx.db.batch([
    req.session ? q('DELETE FROM sessions WHERE id = ?', [req.session.id]) : null,
    q('INSERT INTO sessions (id, account_id, profile_id, admin, created_at, expires_at) VALUES (:id, :account_id, :profile_id, :admin, :created_at, :expires_at)', row)
  ], 'write')
  setCookie(req, res, 'sid', token, SESSION_DAYS * 86_400_000)
  req.session = row
  return row
}

// Limite simples de tentativas de login (memória; suficiente para uma instância). Zera quando o serviço
// reinicia/dorme (Render free) — aceitável: é só um freio contra força bruta, não guarda dado de negócio.
const attempts = new Map()
function throttle(key, now) {
  const entry = attempts.get(key)
  if (entry && entry.until > now && entry.count >= 10) throw new HttpError(429, 'Muitas tentativas. Tente de novo em alguns minutos.')
  if (!entry || entry.until <= now) attempts.set(key, { count: 1, until: now + 15 * 60_000 })
  else entry.count++
}

export async function accountAction(ctx, req, res, body) {
  const action = body.action || 'login'
  if (action === 'logout') {
    if (req.session) await ctx.db.run('DELETE FROM sessions WHERE id = ?', [req.session.id])
    setCookie(req, res, 'sid', '', 0)
    return { ok: true }
  }
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  throttle(req.ip + ':' + username.toLowerCase(), ctx.now())
  if (username.toLowerCase() === 'admin') {
    if (action !== 'login' || !ctx.config.adminPassword || !safeEqual(password, ctx.config.adminPassword)) {
      throw new HttpError(401, 'Usuário ou senha incorretos.')
    }
    await ensureSession(ctx, req, res, { rotate: true, admin: 1 })
    return { ok: true, admin: true }
  }
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) throw new HttpError(400, 'Usuário: 3 a 32 letras, números, ponto, hífen ou _.')
  if (password.length < 12) throw new HttpError(400, 'A senha precisa ter pelo menos 12 caracteres.')
  if (password.length > 128) throw new HttpError(400, 'Senha longa demais.')
  if (action === 'register') {
    if (await ctx.db.get('SELECT 1 FROM accounts WHERE username = ?', [username])) throw new HttpError(409, 'Esse usuário já existe.')
    const account = { id: id(12), username, password_hash: await hashPassword(password), created_at: ctx.now() }
    // INSERT OR IGNORE: se outro cadastro com o mesmo nome entrou durante o hash, responde 409 em vez de 500
    const inserted = await ctx.db.run('INSERT OR IGNORE INTO accounts (id, username, password_hash, created_at) VALUES (:id, :username, :password_hash, :created_at)', account)
    if (!inserted.changes) throw new HttpError(409, 'Esse usuário já existe.')
    await ensureSession(ctx, req, res, { rotate: true, account_id: account.id })
    return { ok: true, username }
  }
  const account = await ctx.db.get('SELECT * FROM accounts WHERE username = ?', [username])
  if (!account || !(await verifyPassword(password, account.password_hash))) throw new HttpError(401, 'Usuário ou senha incorretos.')
  await ensureSession(ctx, req, res, { rotate: true, account_id: account.id })
  return { ok: true, username: account.username }
}

export async function currentAccount(ctx, req) {
  if (!req.session?.account_id) return null
  return (await ctx.db.get('SELECT id, username FROM accounts WHERE id = ?', [req.session.account_id])) || null
}
