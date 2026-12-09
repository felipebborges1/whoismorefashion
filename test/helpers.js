import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../src/server.js'
import { loadConfig } from '../src/config.js'
import { consoleMessaging } from '../src/adapters/messaging.js'
import { seed } from '../scripts/seed.js'

// 1x1 PNG válido
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64')

export async function startApp({ env = {}, seedStates = ['mg', 'sp'], at = '2026-12-01T15:00:00Z' } = {}) {
  const clock = { t: Date.parse(at) }
  const config = loadConfig({ NODE_ENV: 'test', ADMIN_PASSWORD: 'senha-admin-de-teste', FREE_SWIPES: '5', SMS_ENABLED: '1', ...env })
  const messaging = consoleMessaging(() => {})
  // Banco em arquivo temporário (file:). TEST_DATABASE_URL permite rodar a suíte contra um sqld/Turso local.
  const dir = process.env.TEST_DATABASE_URL ? null : mkdtempSync(path.join(tmpdir(), 'fashion-test-'))
  const databaseUrl = process.env.TEST_DATABASE_URL || 'file:' + path.join(dir, 'test.db')
  const app = await createApp({ config, databaseUrl, now: () => clock.t, messaging, log: () => {} })
  const ctx = app.locals.ctx
  // perfis "reais" aprovados de teste (is_seed = 0): a demonstração é exercitada em testes próprios
  if (seedStates.length) await seed(ctx, { states: seedStates, real: true })
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)) })
  const port = server.address().port
  const close = async () => {
    await new Promise(resolve => server.close(resolve))
    ctx.db.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
  return { app, ctx, clock, messaging, port, close, client: (host) => client(port, host) }
}

/** Cliente HTTP com cookie jar (um por "navegador"). */
export function client(port, host = 'localhost') {
  const jar = new Map()
  async function request(method, path, { body, json, headers = {} } = {}) {
    let payload = null
    const sendHeaders = { host, ...headers }
    if (json !== undefined) { payload = Buffer.from(JSON.stringify(json)); sendHeaders['content-type'] = 'application/json' }
    else if (body instanceof Buffer) payload = body
    else if (body) { payload = Buffer.from(new URLSearchParams(body).toString()); sendHeaders['content-type'] = 'application/x-www-form-urlencoded' }
    if (jar.size) sendHeaders.cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ')
    return new Promise((resolve, reject) => {
      const req = http.request({ port, path, method, headers: sendHeaders }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          for (const cookie of [].concat(res.headers['set-cookie'] || [])) {
            const [pair] = cookie.split(';')
            const [k, ...v] = pair.split('=')
            if (/Max-Age=0/.test(cookie)) jar.delete(k)
            else jar.set(k, v.join('='))
          }
          const text = Buffer.concat(chunks).toString()
          let data = null
          try { data = JSON.parse(text) } catch { data = text }
          resolve({ status: res.statusCode, headers: res.headers, data, raw: Buffer.concat(chunks) })
        })
      })
      req.on('error', reject)
      if (payload) req.write(payload)
      req.end()
    })
  }
  return {
    jar,
    get: (path, options) => request('GET', path, options),
    post: (path, options) => request('POST', path, options)
  }
}

export function lastCode(messaging, channel) {
  const message = [...messaging.outbox].reverse().find(item => item.channel === channel)
  return message.text.match(/\d{6}/)[0]
}
