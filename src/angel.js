import { randomInt } from 'node:crypto'
import { id, sha256, hmac, encryptText, HttpError, normalizeInstagram, sniffImage } from './util.js'
import { termsFor } from './config.js'
import { ensureSession } from './sessions.js'
import { validCpf, validDate, ageOn, CPF_ENC_LABEL } from './adapters/identity.js'
import { withdrawProfile, REAL, publicProfile } from './profiles.js'
import { q } from './db.js'
import { localDay } from './time.js'

const CODE_TTL = 10 * 60_000
const MAX_CODE_ATTEMPTS = 5
const RESEND_GAP = 30_000

async function profileFor(ctx, req) {
  const profileId = req.session?.profile_id
  if (!profileId) return null
  return (await ctx.db.get('SELECT * FROM profiles WHERE id = ? AND state = ?', [profileId, req.state.slug])) || null
}

export function stepOf(ctx, profile) {
  if (!profile) return 'inicio'
  const current = ctx.config.terms.version
  if (profile.status === 'minor') return 'menor'
  if (profile.status === 'rejected') return 'recusado'
  if (profile.status === 'withdrawn') return 'retirado'
  if (['approved', 'review'].includes(profile.status) && profile.terms_version !== current) return 'reaceite'
  if (profile.status === 'approved') return 'pronto'
  if (profile.status === 'review') return 'em-revisao'
  if (!ctx.config.smsEnabled && ['telefone', 'telefone-codigo'].includes(profile.step)) return 'cpf'
  return profile.step
}

function view(ctx, req, profile, extra = {}) {
  const terms = termsFor(ctx.config, req.state)
  return {
    step: stepOf(ctx, profile),
    instagram: profile?.instagram || null,
    email: profile?.email || null,
    phone: profile?.phone ? `(${profile.phone.slice(0, 2)}) ${profile.phone.slice(2, -4)}-${profile.phone.slice(-4)}` : null,
    cpfName: profile?.cpf_name || null,
    cpfTriesLeft: profile?.cpf_tries ?? 3,
    termsVersion: terms.version,
    termsText: terms.terms,
    privacyText: terms.privacy,
    simulatedCpf: Boolean(ctx.identity.simulated),
    manualCpf: Boolean(ctx.identity.manual),
    needsConsent: false,
    ...extra
  }
}

async function sendCode(ctx, profile, purpose, target) {
  const last = await ctx.db.get('SELECT created_at FROM codes WHERE profile_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1', [profile.id, purpose])
  if (last && ctx.now() - last.created_at < RESEND_GAP) throw new HttpError(429, 'Aguarde alguns segundos para pedir outro código.')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await ctx.db.batch([
    q('UPDATE codes SET used = 1 WHERE profile_id = ? AND purpose = ?', [profile.id, purpose]),
    q('INSERT INTO codes (profile_id, purpose, target, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [profile.id, purpose, target, sha256(profile.id + ':' + code), ctx.now() + CODE_TTL, ctx.now()])
  ], 'write')
  const text = `Seu código ${code} — válido por 10 minutos. Se não foi você, ignore.`
  if (purpose === 'phone') await ctx.messaging.sendSms({ to: target, text })
  else await ctx.messaging.sendEmail({ to: target, subject: 'Seu código de verificação', text })
}

async function checkCode(ctx, profile, purpose, code) {
  const row = await ctx.db.get('SELECT * FROM codes WHERE profile_id = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1', [profile.id, purpose])
  if (!row || row.expires_at < ctx.now() || row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(400, 'Código expirado. Peça um novo.')
  if (row.code_hash !== sha256(profile.id + ':' + String(code || '').trim())) {
    await ctx.db.run('UPDATE codes SET attempts = attempts + 1 WHERE id = ?', [row.id])
    throw new HttpError(400, 'Código incorreto.')
  }
  // used = 0 na condição: duas requisições simultâneas com o mesmo código não passam as duas
  const used = await ctx.db.run('UPDATE codes SET used = 1 WHERE id = ? AND used = 0', [row.id])
  if (!used.changes) throw new HttpError(400, 'Código expirado. Peça um novo.')
}

const setStatement = (profile, fields) => {
  const keys = Object.keys(fields)
  return q(`UPDATE profiles SET ${keys.map(key => key + ' = :' + key).join(', ')} WHERE id = :id`, { ...fields, id: profile.id })
}
const set = async (ctx, profile, fields) => {
  const { sql, args } = setStatement(profile, fields)
  await ctx.db.run(sql, args)
  Object.assign(profile, fields)
}

function requireStep(ctx, profile, ...steps) {
  if (!profile || !steps.includes(stepOf(ctx, profile))) throw new HttpError(409, 'Etapa inválida. Atualize a página.')
}

export async function verificationState(ctx, req) {
  return view(ctx, req, await profileFor(ctx, req))
}

export async function verificationAction(ctx, req, res, body) {
  const { db } = ctx
  const state = req.state
  const action = String(body.action || '')
  let profile = await profileFor(ctx, req)

  switch (action) {
    case 'inicio': {
      const instagram = normalizeInstagram(body.instagram)
      const email = String(body.email || '').trim().toLowerCase()
      if (!instagram) throw new HttpError(400, 'Informe um @ do Instagram válido.')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) throw new HttpError(400, 'Informe um e-mail válido.')
      const existing = await db.get('SELECT * FROM profiles WHERE state = ? AND instagram = ?', [state.slug, instagram])
      if (existing && existing.email_verified && !['withdrawn'].includes(existing.status) && existing.id !== profile?.id) {
        // Já tem cadastro: login por código no e-mail. Resposta igual mesmo se o e-mail não bater (evita enumeração).
        if (existing.email === email) await sendCode(ctx, existing, 'login', email).catch(error => { if (error.status !== 429) throw error })
        return view(ctx, req, null, { step: 'login-codigo', instagram, email })
      }
      if (existing && existing.id === profile?.id && existing.status === 'draft' && existing.email === email) {
        return view(ctx, req, profile)
      }
      if (body.privacidade !== true && body.privacidade !== 'true' && body.privacidade !== 'on') {
        return view(ctx, req, null, { step: 'inicio', needsConsent: true, instagram, email })
      }
      const fresh = {
        state: state.slug, instagram, email, email_verified: 0, phone: null, phone_verified: 0, cpf_hmac: null, cpf_enc: null,
        cpf_checked_at: null, cpf_name: null, birth_date: null, adult: 0, cpf_tries: 3, privacy_accepted_at: ctx.now(), terms_version: null, terms_accepted_at: null,
        status: 'draft', step: 'email-codigo', photo_id: null, pending_photo_id: null, rating: 1000, wins: 0, losses: 0,
        boost_remaining: 0, withdrawn_at: null
      }
      if (existing) {
        // rascunho não verificado ou perfil retirado: recomeça do zero
        profile = { ...existing }
        await db.batch([q('DELETE FROM photos WHERE profile_id = ?', [existing.id]), setStatement(profile, fresh)], 'write')
        Object.assign(profile, fresh)
      } else {
        profile = { id: id(10), ...fresh, created_at: ctx.now() }
        await db.run(`INSERT INTO profiles (id, state, instagram, email, privacy_accepted_at, status, step, created_at)
          VALUES (:id, :state, :instagram, :email, :privacy_accepted_at, :status, :step, :created_at)`, {
            id: profile.id, state: profile.state, instagram, email, privacy_accepted_at: profile.privacy_accepted_at,
            status: 'draft', step: 'email-codigo', created_at: profile.created_at
          })
      }
      await ensureSession(ctx, req, res, { profile_id: profile.id })
      await sendCode(ctx, profile, 'email', email)
      return view(ctx, req, profile)
    }
    case 'entrar': {
      const instagram = normalizeInstagram(body.instagram)
      const existing = instagram && await db.get('SELECT * FROM profiles WHERE state = ? AND instagram = ?', [state.slug, instagram])
      if (!existing || existing.email !== String(body.email || '').trim().toLowerCase()) throw new HttpError(400, 'Código incorreto.')
      await checkCode(ctx, existing, 'login', body.code)
      await ensureSession(ctx, req, res, { rotate: true, profile_id: existing.id })
      return view(ctx, req, existing)
    }
    case 'email-codigo':
      requireStep(ctx, profile, 'email-codigo')
      await checkCode(ctx, profile, 'email', body.code)
      await set(ctx, profile, { email_verified: 1, step: ctx.config.smsEnabled ? 'telefone' : 'cpf' })
      return view(ctx, req, profile)
    case 'reenviar': {
      const step = stepOf(ctx, profile)
      if (step === 'email-codigo') await sendCode(ctx, profile, 'email', profile.email)
      else if (step === 'telefone-codigo') await sendCode(ctx, profile, 'phone', profile.phone)
      else throw new HttpError(409, 'Nada para reenviar.')
      return view(ctx, req, profile)
    }
    case 'telefone': {
      requireStep(ctx, profile, 'telefone', 'telefone-codigo')
      let phone = String(body.phone || '').replace(/\D/g, '')
      if (phone.length >= 12 && phone.startsWith('55')) phone = phone.slice(2)
      if (!/^[1-9][1-9]9?\d{8}$/.test(phone)) throw new HttpError(400, 'Informe o celular com DDD.')
      await set(ctx, profile, { phone, phone_verified: 0, step: 'telefone-codigo' })
      await sendCode(ctx, profile, 'phone', phone)
      return view(ctx, req, profile)
    }
    case 'telefone-codigo':
      requireStep(ctx, profile, 'telefone-codigo')
      await checkCode(ctx, profile, 'phone', body.code)
      await set(ctx, profile, { phone_verified: 1, step: 'cpf' })
      return view(ctx, req, profile)
    case 'cpf': {
      requireStep(ctx, profile, 'cpf')
      if (profile.cpf_tries <= 0) { await set(ctx, profile, { step: 'cpf-bloqueado' }); return view(ctx, req, profile) }
      const manual = Boolean(ctx.identity.manual)
      let declaredName = null
      let declaredBirth = null
      if (manual) {
        // conferidos à mão pelo admin antes de publicar; erros de digitação aqui não gastam tentativa
        declaredName = String(body.nome || '').trim().replace(/\s+/g, ' ')
        if (declaredName.length < 5 || declaredName.length > 120 || !declaredName.includes(' ') || /[^\p{L}\p{M} .'-]/u.test(declaredName)) {
          throw new HttpError(400, 'Informe seu nome completo, como está no CPF.')
        }
        declaredBirth = validDate(body.nascimento)
        const today = localDay(ctx.now(), state.timezone)
        if (!declaredBirth || declaredBirth > today || declaredBirth < '1900-01-01') throw new HttpError(400, 'Informe uma data de nascimento válida.')
      }
      const cpf = validCpf(body.cpf)
      const fail = async message => {
        const tries = profile.cpf_tries - 1
        await set(ctx, profile, { cpf_tries: tries, ...(tries <= 0 ? { step: 'cpf-bloqueado' } : {}) })
        if (tries <= 0) return view(ctx, req, profile)
        throw new HttpError(400, message)
      }
      if (!cpf) return await fail('CPF inválido. Confira os números.')
      const fingerprint = hmac(ctx.config.secret, 'cpf:' + cpf)
      const taken = await db.get("SELECT 1 FROM profiles WHERE state = ? AND cpf_hmac = ? AND id != ? AND status NOT IN ('withdrawn', 'rejected')", [state.slug, fingerprint, profile.id])
      if (taken) throw new HttpError(409, 'Este CPF já está vinculado a outro perfil neste estado.')
      if (manual) {
        const age = ageOn(declaredBirth, localDay(ctx.now(), state.timezone))
        if (age < 18) {
          // menor de idade (pela data declarada): encerra e guarda só o mínimo (sem nome/data de nascimento)
          const minor = { cpf_hmac: fingerprint, adult: 0, status: 'minor', cpf_name: null, birth_date: null, cpf_enc: null }
          await withdrawProfile(ctx, profile.id, 'minor', [setStatement(profile, minor)])
          Object.assign(profile, minor)
          return view(ctx, req, { ...profile, status: 'minor' })
        }
        // 18+ declarado: o admin confere CPF, nome e idade antes de aprovar (sem etapa 'cpf-confirmar')
        await set(ctx, profile, {
          cpf_hmac: fingerprint, cpf_enc: encryptText(ctx.config.secret, CPF_ENC_LABEL, cpf, profile.id),
          cpf_checked_at: null, cpf_name: declaredName, birth_date: declaredBirth, adult: 1, step: 'termo'
        })
        return view(ctx, req, profile)
      }
      const person = await ctx.identity.lookup(cpf)
      if (!person.found || !person.birthDate) return await fail('Não conseguimos conferir este CPF.')
      await set(ctx, profile, { cpf_hmac: fingerprint, cpf_name: person.name, birth_date: person.birthDate, step: 'cpf-confirmar' })
      return view(ctx, req, profile)
    }
    case 'cpf-corrigir':
      requireStep(ctx, profile, 'cpf-confirmar')
      await set(ctx, profile, { cpf_hmac: null, cpf_name: null, birth_date: null, step: 'cpf' })
      return view(ctx, req, profile)
    case 'cpf-confirmar': {
      requireStep(ctx, profile, 'cpf-confirmar')
      const age = ageOn(profile.birth_date, localDay(ctx.now(), state.timezone))
      if (age < 18) {
        // menor de idade: encerra e guarda só o mínimo (sem nome/data de nascimento)
        const minor = { adult: 0, status: 'minor', cpf_name: null, birth_date: null }
        await withdrawProfile(ctx, profile.id, 'minor', [setStatement(profile, minor)])
        Object.assign(profile, minor)
        return view(ctx, req, { ...profile, status: 'minor' })
      }
      await set(ctx, profile, { adult: 1, step: 'termo' })
      return view(ctx, req, profile)
    }
    case 'termo': {
      requireStep(ctx, profile, 'termo', 'reaceite')
      if (body.aceito !== true && body.aceito !== 'true' && body.aceito !== 'on') throw new HttpError(400, 'Marque que leu e aceita o termo.')
      if (body.versao !== ctx.config.terms.version) throw new HttpError(409, 'O termo mudou. Atualize a página e leia a versão atual.')
      const accepted = { terms_version: ctx.config.terms.version, terms_accepted_at: ctx.now(), ...(profile.status === 'draft' ? { step: 'foto' } : {}) }
      await db.batch([
        q('INSERT INTO terms_acceptances (profile_id, version, accepted_at, ip_hash, user_agent) VALUES (?, ?, ?, ?, ?)',
          [profile.id, ctx.config.terms.version, ctx.now(), hmac(ctx.config.secret, 'ip:' + req.ip), String(req.get('user-agent') || '').slice(0, 200)]),
        setStatement(profile, accepted)
      ], 'write')
      Object.assign(profile, accepted)
      return view(ctx, req, profile)
    }
    case 'area':
      requireStep(ctx, profile, 'pronto')
      return { redirect: req.base + '/modelo' }
    case 'retirar': {
      if (!profile) throw new HttpError(409, 'Nenhum perfil nesta sessão.')
      if (body.confirmar !== true && body.confirmar !== 'true') throw new HttpError(400, 'Confirme a retirada.')
      await withdrawProfile(ctx, profile.id)
      return view(ctx, req, { ...profile, status: 'withdrawn' })
    }
    case 'sair':
      await ensureSession(ctx, req, res, { profile_id: null })
      return view(ctx, req, null)
    default:
      throw new HttpError(400, 'Ação inválida.')
  }
}

/** Foto enviada pela própria pessoa. Vai para revisão; só aparece depois de aprovada. */
export async function uploadPhoto(ctx, req, buffer) {
  const profile = await profileFor(ctx, req)
  const step = stepOf(ctx, profile)
  if (!['foto', 'pronto', 'em-revisao'].includes(step)) throw new HttpError(409, 'Etapa inválida. Atualize a página.')
  const mime = sniffImage(buffer)
  if (!mime) throw new HttpError(400, 'Envie uma foto JPG, PNG ou WEBP.')
  if (buffer.length > 6 * 1024 * 1024) throw new HttpError(413, 'Foto grande demais (máx. 6 MB).')
  const photoId = id(12)
  // grava a foto, apaga a pendente anterior e atualiza o perfil numa transação (uma ida ao banco)
  const results = await ctx.db.batch([
    q('INSERT INTO photos (id, profile_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)', [photoId, profile.id, mime, buffer, ctx.now()]),
    profile.pending_photo_id ? q('DELETE FROM photos WHERE id = ?', [profile.pending_photo_id]) : null,
    q(`UPDATE profiles SET pending_photo_id = ?${step === 'foto' ? ", status = 'review', step = 'em-revisao'" : ''} WHERE id = ?`, [photoId, profile.id]),
    q('SELECT * FROM profiles WHERE id = ?', [profile.id])
  ], 'write')
  return view(ctx, req, results.at(-1).rows[0])
}

export async function modelArea(ctx, req) {
  const profile = await profileFor(ctx, req)
  if (stepOf(ctx, profile) !== 'pronto') return { redirect: req.base + '/modelo/verificar' }
  const terms = ctx.config.terms.version
  const [positionRes, beatenRes] = await ctx.db.batch([
    q(`SELECT COUNT(*) + 1 AS n FROM profiles p WHERE p.state = :state AND ${REAL}
      AND (p.rating > :rating OR (p.rating = :rating AND p.wins > :wins))`, { state: req.state.slug, terms, rating: profile.rating, wins: profile.wins }),
    q(`SELECT p.id, p.instagram, p.photo_id, COUNT(*) AS count FROM votes v JOIN profiles p ON p.id = v.winner
      WHERE v.loser = :me AND v.state = :state AND v.demo = 0 AND ${REAL} GROUP BY p.id ORDER BY count DESC LIMIT 10`, { me: profile.id, state: req.state.slug, terms })
  ], 'read')
  const position = positionRes.rows[0].n
  const beatenBy = beatenRes.rows.map(row => ({ ...publicProfile(row), count: row.count }))
  return {
    instagram: profile.instagram,
    photo: profile.photo_id ? '/media/' + profile.photo_id : null,
    pendingPhoto: profile.pending_photo_id ? '/media/' + profile.pending_photo_id : null,
    position, rating: Math.round(profile.rating), wins: profile.wins, losses: profile.losses,
    boostRemaining: profile.boost_remaining, beatenBy
  }
}
