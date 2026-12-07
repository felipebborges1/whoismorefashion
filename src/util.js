import { randomBytes, createHash, createHmac, createCipheriv, createDecipheriv, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)

export const id = (bytes = 12) => randomBytes(bytes).toString('base64url')
export const sha256 = value => createHash('sha256').update(value).digest('hex')
export const hmac = (secret, value) => createHmac('sha256', secret).update(value).digest('hex')

// Cifra simétrica para dados que precisam voltar a ser lidos (ex.: CPF aguardando conferência manual).
// Chave derivada de APP_SECRET com rótulo próprio (diferente do HMAC de CPF/IP); IV aleatório por valor;
// `context` (ex.: id do perfil) entra como AAD: o texto cifrado não pode ser copiado para outro perfil.
const encryptionKey = (secret, label) => createHmac('sha256', secret).update('enc-key:' + label).digest()
export function encryptText(secret, label, plain, context = '') {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(secret, label), iv)
  cipher.setAAD(Buffer.from(context))
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  return 'v1:' + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}
export function decryptText(secret, label, stored, context = '') {
  if (!stored || !String(stored).startsWith('v1:')) return null
  try {
    const raw = Buffer.from(String(stored).slice(3), 'base64')
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(secret, label), raw.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
  } catch { return null }
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

// scrypt N=2^15, r=8, p=1 (OWASP)
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32, SCRYPT)
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password, stored) {
  const [kind, N, r, p, salt, key] = String(stored).split('$')
  if (kind !== 'scrypt') return false
  const expected = Buffer.from(key, 'base64')
  const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
  })
  return timingSafeEqual(expected, actual)
}

export function safeEqual(a, b) {
  const left = Buffer.from(sha256(String(a)))
  const right = Buffer.from(sha256(String(b)))
  return timingSafeEqual(left, right)
}

export function normalizeInstagram(value) {
  const handle = String(value || '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@+/, '').replace(/\/.*$/, '').toLowerCase()
  if (!/^[a-z0-9._]{1,30}$/.test(handle)) return null
  return handle
}

export function input(req) {
  return { ...req.query, ...(req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}) }
}

export function formatBRL(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100).replace(/ /g, ' ')
}

export function formatPrize(cents) {
  return cents % 100 === 0 ? 'R$ ' + new Intl.NumberFormat('pt-BR').format(cents / 100) : formatBRL(cents)
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

// Detecta o tipo real da imagem pelos bytes iniciais (não confia no Content-Type).
export function sniffImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}
