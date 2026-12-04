import { randomInt } from 'node:crypto'
import { id, sha256, hmac, HttpError, normalizeInstagram, sniffImage } from './util.js'
import { termsFor } from './config.js'
import { ensureSession } from './sessions.js'
import { validCpf, ageOn } from './adapters/identity.js'
import { withdrawProfile, ELIGIBLE, publicProfile } from './profiles.js'
import { localDay } from './time.js'

const CODE_TTL = 10 * 60_000
const MAX_CODE_ATTEMPTS = 5
const RESEND_GAP = 30_000

function profileFor(ctx, req) {
  const profileId = req.session?.profile_id
  if (!profileId) return null
  return ctx.db.prepare('SELECT * FROM profiles WHERE id = ? AND state = ?').get(profileId, req.state.slug) || null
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
    needsConsent: false,
    ...extra
  }
}

async function sendCode(ctx, profile, purpose, target) {
  const last = ctx.db.prepare('SELECT created_at FROM codes WHERE profile_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1').get(profile.id, purpose)
  if (last && ctx.now() - last.created_at < RESEND_GAP) throw new HttpError(429, 'Aguarde alguns segundos para pedir outro código.')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  ctx.db.prepare('UPDATE codes SET used = 1 WHERE profile_id = ? AND purpose = ?').run(profile.id, purpose)
  ctx.db.prepare('INSERT INTO codes (profile_id, purpose, target, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(profile.id, purpose, target, sha256(profile.id + ':' + code), ctx.now() + CODE_TTL, ctx.now())
  const text = `Seu código ${code} — válido por 10 minutos. Se não foi você, ignore.`
  if (purpose === 'phone') await ctx.messaging.sendSms({ to: target, text })
  else await ctx.messaging.sendEmail({ to: target, subject: 'Seu código de verificação', text })
}

function checkCode(ctx, profile, purpose, code) {
  const row = ctx.db.prepare('SELECT * FROM codes WHERE profile_id = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1').get(profile.id, purpose)
  if (!row || row.expires_at < ctx.now() || row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(400, 'Código expirado. Peça um novo.')
  if (row.code_hash !== sha256(profile.id + ':' + String(code || '').trim())) {
    ctx.db.prepare('UPDATE codes SET attempts = attempts + 1 WHERE id = ?').run(row.id)
    throw new HttpError(400, 'Código incorreto.')
  }
  ctx.db.prepare('UPDATE codes SET used = 1 WHERE id = ?').run(row.id)
}

const set = (ctx, profile, fields) => {
  const keys = Object.keys(fields)
  ctx.db.prepare(`UPDATE profiles SET ${keys.map(key => key + ' = :' + key).join(', ')} WHERE id = :id`).run({ ...fields, id: profile.id })
  Object.assign(profile, fields)
}

function requireStep(ctx, profile, ...steps) {
  if (!profile || !steps.includes(stepOf(ctx, profile))) throw new HttpError(409, 'Etapa inválida. Atualize a página.')
}

export function verificationState(ctx, req) {
  return view(ctx, req, profileFor(ctx, req))
}

export async function verificationAction(ctx, req, res, body) {
  const { db } = ctx
  const state = req.state
  const action = String(body.action || '')
  let profile = profileFor(ctx, req)

  switch (action) {
    case 'inicio': {
      const instagram = normalizeInstagram(body.instagram)
      const email = String(body.email || '').trim().toLowerCase()
      if (!instagram) throw new HttpError(400, 'Informe um @ do Instagram válido.')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) throw new HttpError(400, 'Informe um e-mail válido.')
      const existing = db.prepare('SELECT * FROM profiles WHERE state = ? AND instagram = ?').get(state.slug, instagram)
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
        state: state.slug, instagram, email, email_verified: 0, phone: null, phone_verified: 0, cpf_hmac: null, cpf_name: null,
        birth_date: null, adult: 0, cpf_tries: 3, privacy_accepted_at: ctx.now(), terms_version: null, terms_accepted_at: null,
        status: 'draft', step: 'email-codigo', photo_id: null, pending_photo_id: null, rating: 1000, wins: 0, losses: 0,
        boost_remaining: 0, withdrawn_at: null
      }
      if (existing) {
        // rascunho não verificado ou perfil retirado: recomeça do zero
        db.prepare('DELETE FROM photos WHERE profile_id = ?').run(existing.id)
        profile = { ...existing }
        set(ctx, profile, fresh)
      } else {
        profile = { id: id(10), ...fresh, created_at: ctx.now() }
        db.prepare(`INSERT INTO profiles (id, state, instagram, email, privacy_accepted_at, status, step, created_at)
          VALUES (:id, :state, :instagram, :email, :privacy_accepted_at, :status, :step, :created_at)`).run({
            id: profile.id, state: profile.state, instagram, email, privacy_accepted_at: profile.privacy_accepted_at,
            status: 'draft', step: 'email-codigo', created_at: profile.created_at
          })
      }
      ensureSession(ctx, req, res, { profile_id: profile.id })
      await sendCode(ctx, profile, 'email', email)
      return view(ctx, req, profile)
    }
    case 'entrar': {
      const instagram = normalizeInstagram(body.instagram)
      const existing = instagram && db.prepare('SELECT * FROM profiles WHERE state = ? AND instagram = ?').get(state.slug, instagram)
      if (!existing || existing.email !== String(body.email || '').trim().toLowerCase()) throw new HttpError(400, 'Código incorreto.')
      checkCode(ctx, existing, 'login', body.code)
      ensureSession(ctx, req, res, { rotate: true, profile_id: existing.id })
      return view(ctx, req, existing)
    }
    case 'email-codigo':
      requireStep(ctx, profile, 'email-codigo')
      checkCode(ctx, profile, 'email', body.code)
      set(ctx, profile, { email_verified: 1, step: 'telefone' })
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
      set(ctx, profile, { phone, phone_verified: 0, step: 'telefone-codigo' })
      await sendCode(ctx, profile, 'phone', phone)
      return view(ctx, req, profile)
    }
    case 'telefone-codigo':
      requireStep(ctx, profile, 'telefone-codigo')
      checkCode(ctx, profile, 'phone', body.code)
      set(ctx, profile, { phone_verified: 1, step: 'cpf' })
      return view(ctx, req, profile)
    case 'cpf': {
      requireStep(ctx, profile, 'cpf')
      if (profile.cpf_tries <= 0) { set(ctx, profile, { step: 'cpf-bloqueado' }); return view(ctx, req, profile) }
      const cpf = validCpf(body.cpf)
      const fail = message => {
        const tries = profile.cpf_tries - 1
        set(ctx, profile, { cpf_tries: tries, ...(tries <= 0 ? { step: 'cpf-bloqueado' } : {}) })
        if (tries <= 0) return view(ctx, req, profile)
        throw new HttpError(400, message)
      }
      if (!cpf) return fail('CPF inválido. Confira os números.')
      const fingerprint = hmac(ctx.config.secret, 'cpf:' + cpf)
      const taken = db.prepare("SELECT 1 FROM profiles WHERE state = ? AND cpf_hmac = ? AND id != ? AND status NOT IN ('withdrawn', 'rejected')").get(state.slug, fingerprint, profile.id)
      if (taken) throw new HttpError(409, 'Este CPF já está vinculado a outro perfil neste estado.')
      const person = await ctx.identity.lookup(cpf)
      if (!person.found || !person.birthDate) return fail('Não conseguimos conferir este CPF.')
      set(ctx, profile, { cpf_hmac: fingerprint, cpf_name: person.name, birth_date: person.birthDate, step: 'cpf-confirmar' })
      return view(ctx, req, profile)
    }
    case 'cpf-corrigir':
      requireStep(ctx, profile, 'cpf-confirmar')
      set(ctx, profile, { cpf_hmac: null, cpf_name: null, birth_date: null, step: 'cpf' })
      return view(ctx, req, profile)
    case 'cpf-confirmar': {
      requireStep(ctx, profile, 'cpf-confirmar')
      const age = ageOn(profile.birth_date, localDay(ctx.now(), state.timezone))
      if (age < 18) {
        // menor de idade: encerra e guarda só o mínimo (sem nome/data de nascimento)
        set(ctx, profile, { adult: 0, status: 'minor', cpf_name: null, birth_date: null })
        withdrawProfile(ctx, profile.id, 'minor')
        return view(ctx, req, { ...profile, status: 'minor' })
      }
      set(ctx, profile, { adult: 1, step: 'termo' })
      return view(ctx, req, profile)
    }
    case 'termo': {
      requireStep(ctx, profile, 'termo', 'reaceite')
      if (body.aceito !== true && body.aceito !== 'true' && body.aceito !== 'on') throw new HttpError(400, 'Marque que leu e aceita o termo.')
      if (body.versao !== ctx.config.terms.version) throw new HttpError(409, 'O termo mudou. Atualize a página e leia a versão atual.')
      db.prepare('INSERT INTO terms_acceptances (profile_id, version, accepted_at, ip_hash, user_agent) VALUES (?, ?, ?, ?, ?)')
        .run(profile.id, ctx.config.terms.version, ctx.now(), hmac(ctx.config.secret, 'ip:' + req.ip), String(req.get('user-agent') || '').slice(0, 200))
      set(ctx, profile, { terms_version: ctx.config.terms.version, terms_accepted_at: ctx.now(), ...(profile.status === 'draft' ? { step: 'foto' } : {}) })
      return view(ctx, req, profile)
    }
    case 'area':
      requireStep(ctx, profile, 'pronto')
      return { redirect: req.base + '/modelo' }
    case 'retirar': {
      if (!profile) throw new HttpError(409, 'Nenhum perfil nesta sessão.')
      if (body.confirmar !== true && body.confirmar !== 'true') throw new HttpError(400, 'Confirme a retirada.')
      withdrawProfile(ctx, profile.id)
      return view(ctx, req, { ...profile, status: 'withdrawn' })
    }
    case 'sair':
      ensureSession(ctx, req, res, { profile_id: null })
      return view(ctx, req, null)
    default:
      throw new HttpError(400, 'Ação inválida.')
  }
}

function storePhoto(ctx, profileId, buffer) {
  const mime = sniffImage(buffer)
  if (!mime) throw new HttpError(400, 'Envie uma foto JPG, PNG ou WEBP.')
  if (buffer.length > 6 * 1024 * 1024) throw new HttpError(413, 'Foto grande demais (máx. 6 MB).')
  const photoId = id(12)
  ctx.db.prepare('INSERT INTO photos (id, profile_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)').run(photoId, profileId, mime, buffer, ctx.now())
  return photoId
}

/** Foto enviada pela própria pessoa. Vai para revisão; só aparece depois de aprovada. */
export function uploadPhoto(ctx, req, buffer) {
  const profile = profileFor(ctx, req)
  const step = stepOf(ctx, profile)
  if (!['foto', 'pronto', 'em-revisao'].includes(step)) throw new HttpError(409, 'Etapa inválida. Atualize a página.')
  const photoId = storePhoto(ctx, profile.id, buffer)
  ctx.db.tx(() => {
    if (profile.pending_photo_id) ctx.db.prepare('DELETE FROM photos WHERE id = ?').run(profile.pending_photo_id)
    ctx.db.prepare(`UPDATE profiles SET pending_photo_id = ?${step === 'foto' ? ", status = 'review', step = 'em-revisao'" : ''} WHERE id = ?`).run(photoId, profile.id)
  })
  return view(ctx, req, ctx.db.prepare('SELECT * FROM profiles WHERE id = ?').get(profile.id))
}

export function modelArea(ctx, req) {
  const profile = profileFor(ctx, req)
  if (stepOf(ctx, profile) !== 'pronto') return { redirect: req.base + '/modelo/verificar' }
  const terms = ctx.config.terms.version
  const position = ctx.db.prepare(`SELECT COUNT(*) + 1 AS n FROM profiles p WHERE p.state = :state AND ${ELIGIBLE}
    AND (p.rating > :rating OR (p.rating = :rating AND p.wins > :wins))`).get({ state: req.state.slug, terms, rating: profile.rating, wins: profile.wins }).n
  const beatenBy = ctx.db.prepare(`SELECT p.id, p.instagram, p.photo_id, COUNT(*) AS count FROM votes v JOIN profiles p ON p.id = v.winner
    WHERE v.loser = :me AND v.state = :state AND ${ELIGIBLE} GROUP BY p.id ORDER BY count DESC LIMIT 10`)
    .all({ me: profile.id, state: req.state.slug, terms })
    .map(row => ({ ...publicProfile(row), count: row.count }))
  return {
    instagram: profile.instagram,
    photo: profile.photo_id ? '/media/' + profile.photo_id : null,
    pendingPhoto: profile.pending_photo_id ? '/media/' + profile.pending_photo_id : null,
    position, rating: Math.round(profile.rating), wins: profile.wins, losses: profile.losses,
    boostRemaining: profile.boost_remaining, beatenBy
  }
}
