// Configuração da UF injetada pelo servidor (base = '' em subdomínio ou '/uf' em prefixo de caminho)
const CFG = window.FASHION || { base: '', page: 'duelo', timezone: 'America/Sao_Paulo', cityShort: '', displayName: '', prizeLabel: '' }
const BASE = CFG.base
const PAGE = CFG.page
const CITY = CFG.cityShort
const byId = id => document.getElementById(id)
const frames = byId('frames')
const retry = byId('retry')
const status = byId('duel-status')
const locale = new Intl.NumberFormat('pt-BR')
let active = null
let runWinner = null
let runLength = 0
const milestones = [10, 25, 50, 100]
let celebrationTimer
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
const query = new URLSearchParams(location.search)
const campaignFields = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'src', 'sck']
const currentCampaign = new URLSearchParams()
for (const key of campaignFields) {
  const value = query.get(key)?.trim()
  if (value) currentCampaign.set(key, value.slice(0, 300))
}
let campaignChoice
let checkoutCampaign = ''
try {
  campaignChoice = localStorage.getItem('fashion-campaign-choice')
  if (campaignChoice === 'allow') {
    checkoutCampaign = currentCampaign.toString() || sessionStorage.getItem('fashion-campaign') || ''
    if (currentCampaign.size) sessionStorage.setItem('fashion-campaign', checkoutCampaign)
  }
} catch { /* Checkout works when browser storage is unavailable. */ }

function checkoutFields(data) {
  const fields = new URLSearchParams(data)
  const tracked = new URLSearchParams(checkoutCampaign)
  for (const key of campaignFields) {
    if (tracked.has(key)) fields.set(key, tracked.get(key))
  }
  return fields
}

const campaignNotice = byId('campaign-notice')
campaignNotice.hidden = !currentCampaign.size || Boolean(campaignChoice)
campaignNotice.addEventListener('click', event => {
  const choice = event.target.closest('[data-campaign-choice]')?.dataset.campaignChoice
  if (!choice) return
  checkoutCampaign = choice === 'allow' ? currentCampaign.toString() : ''
  try {
    localStorage.setItem('fashion-campaign-choice', choice)
    if (checkoutCampaign) sessionStorage.setItem('fashion-campaign', checkoutCampaign)
    else sessionStorage.removeItem('fashion-campaign')
  } catch { /* The current page still honors the choice. */ }
  campaignNotice.hidden = true
})
let pendingPurchase = query.get('pagamento') === 'retorno' && query.get('compra')
const analyticsId = document.querySelector('meta[name="fashion-analytics"]').content
const analyticsPage = PAGE === 'duelo' ? 'duelo' : PAGE === 'ranking' ? 'ranking' : ''
const analyticsNotice = byId('analytics-notice')
const analyticsKey = 'fashion-analytics-choice-v2'
const rankingClickKey = 'fashion-ranking-click'
let analyticsChoice
let analyticsStarted = false
function measure(event, parameters = {}) {
  if (!analyticsStarted) return
  window.dataLayer.push({ event, fashion_page: analyticsPage, ...parameters })
  window.clarity('event', (parameters.fashion_page || analyticsPage) + '_' + parameters.fashion_action)
}
function startAnalytics() {
  if (analyticsStarted || analyticsChoice !== 'allow') return
  window.dataLayer ||= []
  function googleConsent() { window.dataLayer.push(arguments) }
  googleConsent('consent', 'default', {
    analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied'
  })
  window.clarity ||= function () { (window.clarity.q ||= []).push(arguments) }
  window.clarity('consentv2', { analytics_Storage: 'granted', ad_Storage: 'denied' })
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
  window.dataLayer.push({ event: 'fashion_clarity_ready' })
  const script = document.createElement('script')
  script.async = true
  script.src = 'https://www.googletagmanager.com/gtm.js?id=' + analyticsId
  document.head.append(script)
  analyticsStarted = true
  if (analyticsPage === 'ranking') {
    try {
      const clickedAt = Number(sessionStorage.getItem(rankingClickKey))
      sessionStorage.removeItem(rankingClickKey)
      if (clickedAt && Date.now() - clickedAt < 10_000) {
        measure('fashion_click', { fashion_page: 'duelo', fashion_action: 'open_ranking' })
      }
    } catch {}
  }
}
if (analyticsId && analyticsPage && [...query.keys()].every(key => campaignFields.includes(key))) {
  try { analyticsChoice = localStorage.getItem(analyticsKey) } catch {}
  analyticsNotice.hidden = Boolean(analyticsChoice)
  for (const settings of document.querySelectorAll('.analytics-settings')) {
    settings.hidden = false
    settings.addEventListener('click', () => { analyticsNotice.hidden = !analyticsNotice.hidden })
  }
  analyticsNotice.addEventListener('click', event => {
    const choice = event.target.closest('[data-analytics-choice]')?.dataset.analyticsChoice
    if (!choice) return
    analyticsChoice = choice
    try { localStorage.setItem(analyticsKey, choice) } catch {}
    analyticsNotice.hidden = true
    if (choice === 'deny' && analyticsStarted) {
      analyticsStarted = false
      window.clarity('consentv2', { analytics_Storage: 'denied', ad_Storage: 'denied' })
      location.reload()
    }
    else startAnalytics()
  })
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-analytics-click], .duel-instagram, #ranking a[href*="instagram.com"], #ranking .unlock, #shortcut-top25, #shortcut-lifetime, #ranking [data-tier]')
    if (!target) return
    const action = target.dataset.analyticsClick || (target.matches('.duel-instagram, a[href*="instagram.com"]') ? 'open_instagram' : 'open_plans')
    if (analyticsStarted && action === 'open_ranking' && event.button === 0 &&
        !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      try {
        sessionStorage.setItem(rankingClickKey, String(Date.now()))
        return
      } catch {}
    }
    measure('fashion_click', { fashion_action: action })
    if (analyticsPage === 'ranking' && target.matches('a.unlock, #shortcut-top25, #shortcut-lifetime')) {
      measure('fashion_unlock_click', { fashion_action: 'unlock_click' })
    }
  }, { capture: true })
  startAnalytics()
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const spring = 'cubic-bezier(.34,1.56,.64,1)'
const vs = document.createElement('span')
vs.className = 'vs'
vs.textContent = 'vs'
vs.setAttribute('aria-hidden', 'true')
const slots = () => [...frames.querySelectorAll(':scope > .frame')]
let drag = null
let lastFly = { x: 0, y: -1 }
let hinted = false
const store = {
  get: key => { try { return localStorage.getItem(key) } catch { return null } },
  set: (key, value) => { try { localStorage.setItem(key, value) } catch {} }
}

// android vibra direto. no iphone (ios 18+) não existe vibrate, mas clicar num
// <input switch> nativo dispara o háptico do sistema — só funciona dentro de um
// gesto do usuário (pointerup/click), então o "tic" de armar só rola no android
const haptic = (() => {
  if (typeof navigator.vibrate === 'function') return pattern => { try { navigator.vibrate(pattern) } catch {} }
  const label = document.createElement('label')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.setAttribute('switch', '')
  input.tabIndex = -1
  label.setAttribute('aria-hidden', 'true')
  label.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden'
  label.append(input)
  document.body.append(label)
  return () => label.click()
})()


async function post(path, params = {}, keepalive = false) {
  const response = await fetch(BASE + path + '?' + new URLSearchParams(params), { method: 'POST', keepalive })
  if (response.status === 204) return null
  const data = await response.json()
  if (!response.ok) throw new Error(data.error)
  return data
}

async function sendVote(token, winner) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(BASE + '/api/vote?' + new URLSearchParams({ token, winner }), { method: 'POST', keepalive: true })
    const data = await response.json().catch(() => ({}))
    if (response.ok) return data
    // votou rápido demais: o servidor diz quanto falta e o token continua valendo
    if (response.status === 429 && data.wait) { await sleep(data.wait + 40); continue }
    throw Object.assign(new Error(data.error || 'Não foi possível registrar o voto.'), { cooldownMs: data.cooldownMs, swipeLimit: data.swipeLimit, retryAfterMs: data.retryAfterMs })
  }
  throw new Error('Não foi possível registrar o voto.')
}

function picture(profile) {
  const image = document.createElement('img')
  image.src = profile.photo
  image.alt = 'Foto de ' + profile.name
  image.draggable = false
  return image
}

async function load(previous, winner, upcoming) {
  retry.hidden = true
  if (!previous) {
    frames.hidden = true
    runWinner = null
    runLength = 0
  }
  if (!upcoming) status.textContent = 'Carregando duelo…'
  try {
    active = await (upcoming || post('/api/pair', previous ? { previous } : {}))
    if (!active) {
      frames.hidden = true
      status.textContent = previous ? 'Sem uma nova adversária disponível. Comece outro duelo.' : 'O primeiro duelo começa quando houver duas modelos publicadas.'
      retry.hidden = false
      return
    }
    const kept = active.kept === winner && winner
    if (previous && !kept) { runWinner = null; runLength = 0 }
    const current = slots()
    const entries = [active.a, active.b].map((profile, index) => {
      const existing = current[index]
      if (kept && profile.id === winner && existing?.dataset.profile === winner) {
        const button = existing.querySelector('.pick')
        updateRunBadge(button, runLength)
        return { frame: existing, button, voteButton: existing.querySelector('.duel-vote'), reused: true }
      }
      const button = document.createElement('button')
      button.className = 'pick'
      button.setAttribute('aria-label', 'Votar em ' + profile.name)
      const stamp = document.createElement('b')
      stamp.className = 'stamp'
      stamp.textContent = 'more fashion'
      stamp.setAttribute('aria-hidden', 'true')
      const photo = picture(profile)
      button.append(photo, stamp)
      if (profile.demo) {
        // perfil de demonstração: imagem gerada, não é pessoa real
        const badge = document.createElement('span')
        badge.className = 'demo-badge'
        badge.textContent = 'DEMONSTRAÇÃO'
        badge.title = 'Perfil de demonstração: imagem ilustrativa gerada, não é uma pessoa real.'
        button.append(badge)
        photo.alt = 'Imagem ilustrativa de demonstração'
        button.setAttribute('aria-label', 'Votar no perfil de demonstração')
      }
      wire(button, profile.id)
      const frame = document.createElement('div')
      frame.className = 'frame'
      frame.dataset.profile = profile.id
      const instagram = instagramLink(profile, 'duel-instagram')
      instagram.textContent = 'Acessar Insta'
      instagram.setAttribute('aria-label', 'Acessar Instagram de ' + profile.name)
      const voteButton = document.createElement('button')
      voteButton.type = 'button'
      voteButton.className = 'duel-vote'
      voteButton.textContent = 'Votar'
      voteButton.setAttribute('aria-label', 'Votar em ' + profile.name)
      voteButton.addEventListener('click', () => vote(profile.id, button, null))
      const actions = document.createElement('div')
      actions.className = 'duel-actions'
      // demonstração não tem Instagram real: no lugar do link, um aviso
      if (profile.demo) {
        const note = document.createElement('span')
        note.className = 'duel-instagram demo-note'
        note.textContent = 'Perfil de demonstração'
        actions.append(voteButton, note)
      } else actions.append(voteButton, instagram)
      frame.append(button, actions)
      return { frame, photo, button, voteButton }
    })
    await Promise.race([
      Promise.allSettled(entries.filter(entry => entry.photo).map(({ photo }) => photo.decode())),
      new Promise(resolve => setTimeout(resolve, 2500))
    ])
    delete frames.dataset.voting
    if (entries.some(entry => entry.reused)) {
      for (const [index, entry] of entries.entries()) {
        if (!entry.reused) frames.replaceChild(entry.frame, current[index])
      }
    } else frames.replaceChildren(...entries.map(({ frame }) => frame), vs)
    for (const { button, voteButton, reused } of entries) {
      button.disabled = false
      voteButton.disabled = false
      delete button.dataset.selected
      button.style.removeProperty('--p')
      // a desafiante nova entra pelo lado em que a perdedora saiu
      if (previous && !reused && !reduceMotion.matches) {
        button.animate([
          { transform: `translate(${lastFly.x * 70}px,${lastFly.y * 70}px) scale(.82) rotate(${lastFly.x * 6}deg)`, opacity: 0 },
          { transform: 'none', opacity: 1 }
        ], { duration: 420, easing: spring })
      }
    }
    frames.hidden = false
    status.textContent = ''
    if (!hinted && !store.get('arrastou')) {
      hinted = true
      setTimeout(() => nudge(entries[1].button), 650)
    }
  } catch {
    status.textContent = 'Não foi possível carregar o duelo.'
    retry.hidden = false
  }
}

function wire(button, id) {
  button.addEventListener('pointerdown', event => startDrag(event, button, id))
  button.addEventListener('pointermove', moveDrag)
  button.addEventListener('pointerup', endDrag)
  button.addEventListener('pointercancel', endDrag)
  button.addEventListener('contextmenu', event => event.preventDefault())
  button.addEventListener('click', event => {
    // detail 0 = teclado ou leitor de tela: vota direto, sem gesto
    if (event.detail === 0) { vote(id, button, null); return }
    if (button.dataset.dragged !== undefined) { delete button.dataset.dragged; return }
    // toque simples não vota: só mostra o gesto
    nudge(button)
  })
}

function opponentOf(button) {
  return slots().map(frame => frame.querySelector('.pick')).find(pick => pick && pick !== button)
}

function direction(from, to) {
  const a = from.getBoundingClientRect()
  const b = to.getBoundingClientRect()
  const x = b.left + b.width / 2 - (a.left + a.width / 2)
  const y = b.top + b.height / 2 - (a.top + a.height / 2)
  const distance = Math.hypot(x, y) || 1
  return { x: x / distance, y: y / distance, distance }
}

function startDrag(event, button, id) {
  if (!active || button.disabled || drag || event.button > 0 || event.target.closest('a')) return
  const other = opponentOf(button)
  if (!other) return
  const way = direction(button, other)
  drag = {
    id, button, other, pointer: event.pointerId, x0: event.clientX, y0: event.clientY,
    ux: way.x, uy: way.y, reach: clamp(way.distance * .45, 70, 190),
    p: 0, armed: false, moved: false, samples: [{ x: event.clientX, y: event.clientY, t: event.timeStamp }]
  }
  button.setPointerCapture(event.pointerId)
  button.closest('.frame').dataset.dragging = ''
  frames.dataset.dragging = ''
  button.getAnimations().forEach(animation => animation.cancel())
}

function moveDrag(event) {
  if (!drag || event.pointerId !== drag.pointer) return
  const d = drag
  const dx = event.clientX - d.x0
  const dy = event.clientY - d.y0
  if (!d.moved && Math.hypot(dx, dy) > 6) d.moved = true
  d.samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp })
  while (d.samples.length > 2 && event.timeStamp - d.samples[0].t > 90) d.samples.shift()
  const along = dx * d.ux + dy * d.uy
  const across = -dx * d.uy + dy * d.ux
  // pra frente segue o dedo; pra trás e pro lado tem elástico
  const forward = along > 0 ? along : along * .22
  const side = across * .38
  const tx = forward * d.ux - side * d.uy
  const ty = forward * d.uy + side * d.ux
  d.p = Math.max(0, along) / d.reach
  const q = Math.min(d.p, 1)
  const tilt = clamp(dx * .07, -13, 13)
  d.button.style.transform = `translate(${tx}px,${ty}px) rotate(${tilt}deg) scale(${1 + q * .05})`
  d.button.style.setProperty('--p', q.toFixed(3))
  d.other.style.transform = `scale(${1 - q * .12}) rotate(${-tilt * .35}deg)`
  d.other.style.filter = `brightness(${1 - q * .5}) saturate(${1 - q * .6})`
  vs.style.transform = `translate(-50%,-50%) scale(${1 + q * .55}) rotate(${-q * 14}deg)`
  if (!d.armed && d.p >= 1) {
    d.armed = true
    frames.dataset.armed = ''
    haptic(9)
  } else if (d.armed && d.p < .85) {
    d.armed = false
    delete frames.dataset.armed
  }
}

function endDrag(event) {
  if (!drag || event.pointerId !== drag.pointer) return
  const d = drag
  drag = null
  delete frames.dataset.dragging
  delete frames.dataset.armed
  delete d.button.closest('.frame')?.dataset.dragging
  if (d.moved) d.button.dataset.dragged = ''
  const first = d.samples[0]
  const last = d.samples.at(-1)
  const speed = ((last.x - first.x) * d.ux + (last.y - first.y) * d.uy) / Math.max(1, last.t - first.t)
  // arrastou até a metade do caminho, ou deu um peteleco rápido na direção certa
  const flick = speed > .75 && d.p > .3
  if (event.type === 'pointerup' && active && (d.p >= 1 || flick)) {
    store.set('arrastou', '1')
    vote(d.id, d.button, d)
  } else settle(d)
}

function settle(d) {
  const moves = [[d.button, d.button.style.transform, ''], [d.other, d.other.style.transform, d.other.style.filter], [vs, vs.style.transform, '']]
  d.button.style.transform = ''
  d.button.style.removeProperty('--p')
  d.other.style.transform = ''
  d.other.style.filter = ''
  vs.style.transform = ''
  if (reduceMotion.matches) return
  for (const [element, transform, filter] of moves) {
    if (!transform) continue
    const base = element === vs ? 'translate(-50%,-50%)' : 'none'
    element.animate([{ transform, filter: filter || 'none' }, { transform: base, filter: 'none' }], { duration: 460, easing: spring })
  }
}

function nudge(button) {
  if (!active || button.disabled || reduceMotion.matches || button.getAnimations().length) return
  const other = opponentOf(button)
  if (!other) return
  const way = direction(button, other)
  const step = (distance, turn) => `translate(${way.x * distance}px,${way.y * distance}px) rotate(${turn}deg)`
  button.animate([
    { transform: 'none' }, { transform: step(34, way.x ? 0 : 3) }, { transform: 'none' },
    { transform: step(22, way.x ? 0 : -2) }, { transform: 'none' }
  ], { duration: 900, easing: 'ease-in-out' })
  byId('duel-hint').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.08)', color: '#fff' }, { transform: 'scale(1)' }], { duration: 520, easing: 'ease-out' })
}

function knockout(button, loser, d) {
  const way = d ? { x: d.ux, y: d.uy } : loser ? direction(button, loser) : { x: 0, y: -1 }
  lastFly = { x: way.x, y: way.y }
  const from = button.style.transform || 'none'
  const loserFrom = loser?.style.transform || 'none'
  const loserFilter = loser?.style.filter || 'none'
  button.style.transform = ''
  if (loser) { loser.style.transform = ''; loser.style.filter = '' }
  vs.style.transform = ''
  button.style.setProperty('--p', '1')
  if (reduceMotion.matches) {
    loser?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' })
    return sleep(120)
  }
  button.animate([
    { transform: from }, { transform: 'scale(1.07)', offset: .55 }, { transform: 'none' }
  ], { duration: 480, easing: spring })
  vs.animate([
    { transform: 'translate(-50%,-50%) scale(1)' }, { transform: 'translate(-50%,-50%) scale(1.9) rotate(-20deg)', opacity: 0 }
  ], { duration: 360, easing: 'ease-out' })
  burst(button)
  if (!loser) return sleep(300)
  const far = Math.max(innerWidth, innerHeight) * .75
  const spin = (way.x >= 0 ? 1 : -1) * (18 + Math.random() * 14)
  return loser.animate([
    { transform: loserFrom, filter: loserFilter, opacity: 1 },
    { transform: `translate(${way.x * far}px,${way.y * far}px) rotate(${spin}deg) scale(.7)`, filter: 'brightness(.4)', opacity: 0 }
  ], { duration: 380, easing: 'cubic-bezier(.45,0,.85,.35)', fill: 'forwards' }).finished.catch(() => {})
}

function burst(button) {
  const frame = button.closest('.frame')
  const box = button.getBoundingClientRect()
  const host = frame.getBoundingClientRect()
  const cx = box.left - host.left + box.width / 2
  const cy = box.top - host.top + box.height / 2
  for (let index = 0; index < 14; index++) {
    const spark = document.createElement('i')
    spark.className = 'spark'
    spark.style.left = cx + 'px'
    spark.style.top = cy + 'px'
    frame.append(spark)
    const angle = (index / 14) * Math.PI * 2 + Math.random() * .4
    const reach = Math.min(box.width, box.height) * (.45 + Math.random() * .35)
    spark.animate([
      { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 },
      { transform: `translate(calc(-50% + ${Math.cos(angle) * reach}px),calc(-50% + ${Math.sin(angle) * reach}px)) scale(.2)`, opacity: 0 }
    ], { duration: 520 + Math.random() * 220, easing: 'cubic-bezier(.2,.7,.3,1)' }).finished.then(() => spark.remove(), () => spark.remove())
  }
}

async function vote(winner, button, d) {
  if (!active) return
  const { token } = active
  active = null
  const loser = opponentOf(button)
  for (const option of frames.querySelectorAll('.pick, .duel-vote')) option.disabled = true
  frames.dataset.voting = ''
  button.dataset.selected = ''
  const counted = sendVote(token, winner)
  // já pede a próxima adversária enquanto a perdedora voa
  const upcoming = counted.then(() => post('/api/pair', { previous: token }))
  upcoming.catch(() => {})
  try {
    await counted
    haptic([14, 40, 24])
    await knockout(button, loser, d)
    measure('fashion_vote', { fashion_action: d ? 'drag' : 'button' })
    runLength = winner === runWinner ? runLength + 1 : 1
    runWinner = winner
    updateRunBadge(button, runLength, true)
    if (milestones.includes(runLength)) celebrateRun(runLength)
    await load(token, winner, upcoming)
  } catch (error) {
    status.textContent = error.message || 'Não foi possível registrar o voto.'
    if (error.swipeLimit) {
      retry.hidden = false
      showSwipeRecharge(error.retryAfterMs)
    } else if (error.cooldownMs > 0) voteCooldown(error.cooldownMs)
    else retry.hidden = false
  }
}

let rechargeTimer
function showSwipeRecharge(duration) {
  const sheet = byId('recharge-sheet')
  const countdown = byId('recharge-countdown')
  const deadline = Date.now() + Math.max(0, duration || 0)
  clearTimeout(rechargeTimer)
  function tick() {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
    countdown.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    if (seconds) rechargeTimer = setTimeout(tick, 250)
    else {
      if (sheet.open) sheet.close()
      if (!finalSheet.open && !retry.hidden) void load()
    }
  }
  if (!sheet.open) sheet.showModal()
  tick()
}

function voteCooldown(duration) {
  const deadline = performance.now() + duration
  function tick() {
    const seconds = Math.ceil((deadline - performance.now()) / 1000)
    if (seconds <= 0) { void load(); return }
    status.textContent = 'Limite de 250 votos em dois minutos. Próximo voto em ' +
      Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '.'
    setTimeout(tick, Math.min(1000, seconds * 1000))
  }
  tick()
}

function updateRunBadge(button, count, fresh) {
  if (count < 2) return
  let badge = button.querySelector('.streak')
  if (!badge) {
    badge = document.createElement('small')
    badge.className = 'streak'
    button.append(badge)
  }
  badge.textContent = count + '× vitórias seguidas'
  badge.dataset.milestone = String(milestones.findLast(level => count >= level) || 0)
  if (fresh && !reduceMotion.matches) badge.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 380, easing: spring })
}

function celebrateRun(count) {
  const celebration = byId('duel-milestone')
  clearTimeout(celebrationTimer)
  celebration.hidden = false
  celebration.dataset.level = String(count)
  celebration.querySelector('strong').textContent = count + '×'
  celebrationTimer = setTimeout(() => { celebration.hidden = true }, {10:1000,25:1250,50:1500,100:1900}[count])
}

function instagramLink(profile, className = '') {
  const link = document.createElement('a')
  link.href = 'https://www.instagram.com/' + encodeURIComponent(profile.instagram) + '/'
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = '@' + profile.instagram
  link.className = className
  return link
}

function rankCard(profile, day = null) {
  const item = document.createElement('li')
  item.className = 'rank-card'
  item.dataset.profile = profile.id
  const position = document.createElement('span')
  position.className = 'position'
  position.textContent = String(profile.position).padStart(2, '0') + (profile.position === 1 ? ' /' : '')
  const stats = document.createElement('span')
  stats.className = 'rank-details'
  stats.textContent = locale.format(profile.duels) + ' duelos'
  const points = locale.format(profile.rating ?? profile.wins)
  const link = instagramLink(profile)
  if (profile.position === 1) {
    const figure = document.createElement('figure')
    const portrait = document.createElement('button')
    portrait.className = 'leader-photo'
    portrait.setAttribute('aria-label', 'Celebrar a liderança de ' + profile.name)
    const photo = picture(profile)
    if (day) photo.loading = 'lazy'
    portrait.append(photo)
    const angel = document.createElement('span')
    angel.className = 'leader-angel'
    angel.textContent = 'Angel'
    portrait.addEventListener('click', () => {
      portrait.setAttribute('data-celebrate', '')
      setTimeout(() => portrait.removeAttribute('data-celebrate'), 650)
    })
    figure.append(portrait)
    const leader = document.createElement('span')
    leader.className = 'leader-title'
    leader.textContent = day ? '✦ ' + day.slice(5).split('-').reverse().join('/') + ' ✦' : '✦ Nº 1 ✦'
    stats.textContent = day
      ? profile.uniqueVoters != null
        ? locale.format(profile.uniqueVoters) + (profile.uniqueVoters === 1 ? ' votante único' : ' votantes únicos')
        : profile.angelMs == null
        ? locale.format(profile.wins) + (profile.wins === 1 ? ' vitória' : ' vitórias')
        : 'Tempo como Angel · ' + angelDuration(profile.angelMs)
      : 'Nº 1 · ' + points + ' pontos · ' + stats.textContent
    const meta = document.createElement('div')
    meta.className = 'leader-meta'
    meta.append(link, stats)
    if (!day) {
      const timer = document.createElement('span')
      timer.id = 'angel-timer'
      timer.className = 'angel-timer'
      timer.hidden = true
      meta.append(timer)
    }
    const aura = document.createElement('span')
    aura.className = 'leader-aura'
    aura.setAttribute('aria-hidden', 'true')
    for (let side = 0; side < 2; side++) {
      const wing = document.createElement('span')
      wing.className = 'leader-wing'
      for (let feather = 0; feather < 6; feather++) wing.append(document.createElement('i'))
      aura.append(wing)
    }
    const frame = document.createElement('div')
    frame.className = 'leader-frame'
    frame.append(figure, angel)
    item.append(leader, aura, frame, meta)
  } else {
    const info = document.createElement('span')
    info.className = 'rank-handle'
    info.append(link, stats)
    const photo = picture(profile)
    photo.loading = 'lazy'
    photo.alt = 'Foto de ' + profile.name
    const thumbnail = document.createElement('figure')
    thumbnail.className = 'rank-thumb'
    thumbnail.append(photo)
    const score = document.createElement('span')
    score.className = 'rank-score'
    const value = document.createElement('strong')
    value.textContent = points
    const label = document.createElement('small')
    label.textContent = 'Pontos'
    score.append(value, label)
    item.append(position, thumbnail, info, score)
  }
  return item
}

let nextLockedRank = 0
let lastLockedRank = 0
let publishedRanks = 0
const lockedBatch = 24

function appendLockedRanks(list, first, last) {
  const positions = document.createDocumentFragment()
  for (let rank = first; rank <= last; rank++) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    link.href = 'planos'
    const future = rank > publishedRanks
    link.setAttribute('aria-label', future ? 'Posição ' + rank + ' em breve. Ver planos' : 'Posição ' + rank + ' bloqueada. Ver planos')
    const number = document.createElement('strong')
    number.textContent = String(rank).padStart(2, '0')
    const hint = document.createElement('small')
    hint.textContent = 'Quem é?'
    link.append(number, byId('locked-icon').content.cloneNode(true), hint)
    if (future) {
      const label = document.createElement('span')
      label.className = 'future-rank'
      label.textContent = 'Em breve'
      link.append(label)
    }
    item.append(link)
    positions.append(item)
  }
  list.append(positions)
}

function loadLockedBatch() {
  const end = Math.min(nextLockedRank + lockedBatch - 1, lastLockedRank)
  if (nextLockedRank > end) return
  appendLockedRanks(byId('locked-more'), nextLockedRank, end)
  nextLockedRank = end + 1
  byId('locked-sentinel').hidden = nextLockedRank > lastLockedRank
}

function lockedRanks(target, first, last) {
  const list = byId(target)
  const key = first + ':' + last + ':' + publishedRanks
  if (list.dataset.key === key) return
  list.dataset.key = key
  list.hidden = first > last
  list.replaceChildren()
  if (target === 'locked-more') {
    nextLockedRank = first
    lastLockedRank = last
    byId('locked-sentinel').hidden = first > last
    loadLockedBatch()
  } else appendLockedRanks(list, first, last)
}

function publicForm(id, statusId, endpoint, submit) {
  const form = byId(id)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const button = form.querySelector('button[type="submit"], button:not([type])')
    if (button.disabled) return
    button.disabled = true
    const message = byId(statusId)
    message.textContent = 'Enviando…'
    try {
      const response = await fetch(BASE + endpoint, { method: 'POST', body: new URLSearchParams(submit(new FormData(form))) })
      if (response.status === 401) { requestLogin(byId('boost-sheet')); return }
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      if (result.url) { location.href = result.url; return }
      form.reset()
      message.textContent = result.message || 'Recebido. A equipe vai revisar o pedido.'
    } catch (error) { message.textContent = error.message }
    finally {
      if (message.textContent === 'Enviando…') message.textContent = ''
      button.disabled = false
    }
  })
}

const pricesInReais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const rankingClock = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'medium', timeZone: CFG.timezone })
let dailyDeadline = 0
let prizeClock
const prizeCards = [...document.querySelectorAll('[data-prize-card]')]
const prizeDayInBh = new Intl.DateTimeFormat('en-CA', { timeZone: CFG.timezone, dateStyle: 'short' })

function updatePrize(prize, now, final) {
  const wasOpen = prizeClock?.phase === 'A final termina em'
  prizeClock = prize && {
    deadline: performance.now() + (prize.open ? prize.closesAt : prize.opensAt) - now,
    phase: prize.open ? 'A final termina em' : 'A final começa em',
    // prize só vem quando há final com prêmio agendada (dias configurados); null esconde o card
    date: (prizeDayInBh.format(prize.opensAt) === prizeDayInBh.format(now) ? 'Hoje · ' : 'Grande final · ') +
      prize.day.slice(8) + '/' + prize.day.slice(5, 7),
    canVote: prize.open && final?.prize && final.finalists.length >= 2
  }
  if (wasOpen && !prize?.open && finalSheet.open) finalSheet.close()
  if (prize?.open) {
    byId('final-title').textContent = 'Fashion of the Day · Final do Top 20'
    byId('final-intro').textContent = 'Vote até as 21h30 de ' + CITY + '. A fashion com mais vitórias nesta final leva ' + CFG.prizeLabel + '.'
  }
}

/** HH:MM:SS; com 1 dia ou mais, "18d 03:12:45". */
function clockText(seconds) {
  const days = Math.floor(seconds / 86400)
  const time = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60].map(part => String(part).padStart(2, '0')).join(':')
  return days ? days + 'd ' + time : time
}

function tickPrize() {
  const seconds = prizeClock ? Math.max(0, Math.ceil((prizeClock.deadline - performance.now()) / 1000)) : 0
  for (const card of prizeCards) {
    card.hidden = !prizeClock || (!seconds && prizeClock.phase === 'A final termina em')
    if (card.hidden) continue
    card.querySelector('[data-prize-countdown]').textContent = clockText(seconds)
    card.querySelector('[data-prize-date]').textContent = prizeClock.date
    card.querySelector('[data-prize-phase]').textContent = prizeClock.phase
    card.querySelector('[data-prize-enter]').hidden = !seconds || !prizeClock.canVote
  }
}

let reactionState = { items: [], mine: null }
let reactionsBusy = false
let nextReactionRead = 0

function renderReactions(next) {
  reactionState = next
  const key = JSON.stringify(next)
  for (const root of document.querySelectorAll('[data-prize-reactions]')) {
    root.querySelector('[data-remove-emoji]').hidden = !next.mine
    const list = root.querySelector('[data-reaction-counts]')
    if (list.dataset.key === key) continue
    list.dataset.key = key
    list.replaceChildren(...next.items.map(({ emoji, count }) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = emoji + ' ' + count
      button.setAttribute('aria-label', emoji + ', ' + count + (count === 1 ? ' reação' : ' reações'))
      button.setAttribute('aria-pressed', String(next.mine === emoji))
      button.addEventListener('click', () => submitReaction(root, next.mine === emoji ? '' : emoji))
      return button
    }))
  }
}

async function refreshReactions() {
  if (reactionsBusy || !prizeClock || document.hidden || performance.now() < nextReactionRead) return
  nextReactionRead = performance.now() + 10000
  reactionsBusy = true
  try {
    const response = await fetch(BASE + '/api/prize/reaction')
    if (response.ok) renderReactions(await response.json())
  } catch { /* Keep the latest reactions during a temporary connection failure. */ }
  finally { reactionsBusy = false }
}

async function submitReaction(root, emoji) {
  if (reactionsBusy) return
  reactionsBusy = true
  const status = root.querySelector('[data-reaction-status]')
  try {
    renderReactions(await post('/api/prize/reaction', { emoji }))
    nextReactionRead = performance.now() + 2000
    root.querySelector('[data-emoji-form]').reset()
    status.textContent = reactionState.mine ? 'Sua reação: ' + reactionState.mine : 'Reação removida.'
  } catch (error) {
    status.textContent = error.message || 'Não foi possível enviar a reação.'
  } finally { reactionsBusy = false }
}

for (const root of document.querySelectorAll('[data-prize-reactions]')) {
  const picker = root.querySelector('[data-pick-emoji]')
  const form = root.querySelector('[data-emoji-form]')
  picker.addEventListener('click', () => {
    form.hidden = !form.hidden
    picker.setAttribute('aria-expanded', String(!form.hidden))
    if (!form.hidden) form.elements.emoji.focus()
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const emoji = form.elements.emoji.value.trim()
    if (emoji) void submitReaction(root, emoji)
  })
  root.querySelector('[data-remove-emoji]').addEventListener('click', () => submitReaction(root, ''))
}
let angelClock

function angelDuration(milliseconds) {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':')
}

function tickAngel() {
  const timer = byId('angel-timer')
  if (!timer) return
  timer.hidden = !angelClock
  if (angelClock) timer.textContent = 'Tempo como Angel hoje · ' +
    angelDuration(angelClock.elapsedMs + Math.max(0, Math.min(angelClock.remaining, performance.now() - angelClock.receivedAt)))
}

function tickDaily() {
  tickAngel()
  tickPrize()
  void refreshReactions()
  if (!dailyDeadline) return
  const seconds = Math.max(0, Math.ceil((dailyDeadline - performance.now()) / 1000))
  const countdown = seconds > 0 ? clockText(seconds) : 'Encerrando…'
  byId('daily-countdown').textContent = countdown
  byId('duel-countdown').textContent = countdown
}

let specialDuel = false
async function syncDuelClock() {
  let wait = 15000
  try {
    const response = await fetch(BASE + '/api/daily-clock')
    if (!response.ok) throw new Error()
    const { closesAt, now, final, prize } = await response.json()
    updatePrize(prize, now, final)
    const special = Boolean(final?.special && final.open)
    if (special !== specialDuel) {
      specialDuel = special
      if (special) {
        byId('final-title').textContent = 'Fashion of the Day · Top 1'
        byId('final-intro').textContent = 'O Top 1 está em disputa! Toque na sua favorita entre as 10 finalistas até as 20h25 de ' + CITY + '.'
        void openFinal()
      } else {
        if (finalSheet.open) {
          finalSheet.close()
          void load()
        }
        byId('final-title').textContent = 'Fashion of the Day · Final'
        byId('final-intro').textContent = 'Toque na sua favorita. Vote grátis e quantas vezes quiser até as 21h de ' + CITY + '.'
      }
    }
    const remaining = Math.max(0, (final && !final.open ? final.opensAt : closesAt) - now)
    dailyDeadline = performance.now() + remaining
    byId('duel-final-label').textContent = final?.open
      ? special ? 'Vote no Top 1 até as 20h25 de ' + CITY + '.' : 'A final começou. Campeã às 21h de ' + CITY + '.'
      : 'Top 10 às 20h. Vote das 20h às 21h para eleger a mais fashion. Horário de ' + CITY + '.'
    byId('duel-final-open').hidden = !special && (final?.finalists.length || 0) < 2
    const toPrize = prize && (prize.open ? prize.closesAt : prize.opensAt) - now
    wait = Math.min(remaining, toPrize || Infinity, 60000) + 250
    tickDaily()
  } catch { /* Keep the latest clock visible during a temporary connection failure. */ }
  setTimeout(syncDuelClock, wait)
}

function updateDaily(daily) {
  if (!daily) return
  const { final } = daily
  updatePrize(daily.prize, daily.now, final)
  dailyDeadline = performance.now() + Math.max(0, (final && !final.open ? final.opensAt : daily.closesAt) - daily.now)
  byId('daily-crown').hidden = false
  byId('daily-round-label').textContent = final?.special && final.open
    ? 'A votação do Top 1 entre as 10 finalistas vai até as 20h25 de ' + CITY + '. Vote na página do duelo.'
    : final?.prize ? (final.open ? 'Final do Top 20 aberta até as 21h30 de ' + CITY + '.' : 'Final do Top 20 das 21h às 21h30 de ' + CITY + '.')
      : final?.open ? 'Final aberta até as 21h de ' + CITY : 'Top 10 às 20h. Vote das 20h às 21h para eleger a mais fashion. Horário de ' + CITY + '.'
  const list = byId('finalists-list')
  const entries = final?.finalists || []
  const finalistKey = JSON.stringify(entries)
  byId('daily-finalists').hidden = !entries.length
  byId('ranking-final-open').hidden = entries.length < 2
  if (list.dataset.key !== finalistKey) {
    list.dataset.key = finalistKey
    list.replaceChildren(...entries.map(profile => {
      const item = document.createElement('li')
      const link = document.createElement('a')
      link.href = 'https://www.instagram.com/' + encodeURIComponent(profile.instagram) + '/'
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      const image = picture(profile)
      image.loading = 'lazy'
      link.append(image, '@' + profile.instagram)
      item.append(link)
      return item
    }))
  }
  tickDaily()
  const timeline = byId('daily-timeline')
  const key = JSON.stringify(daily.champions)
  if (timeline.dataset.key === key) return
  timeline.dataset.key = key
  const previousScroll = timeline.scrollLeft
  const championEntries = daily.champions
  timeline.hidden = championEntries.length === 0
  byId('daily-navigation').hidden = championEntries.length < 2
  byId('daily-winner').textContent = championEntries.length ? '' : 'O resultado do Fashion of the Day sai às 21h.'
  timeline.replaceChildren(...championEntries.map(entry => {
    if (entry.photo && entry.instagram) return rankCard({
      ...entry, id: entry.day, name: '@' + entry.instagram, position: 1, duels: 0
    }, entry.day)
    const item = document.createElement('li')
    item.className = 'daily-unavailable'
    item.textContent = entry.day.slice(5).split('-').reverse().join('/') + ' · Perfil indisponível'
    return item
  }))
  const newest = championEntries[0]?.day || ''
  timeline.scrollLeft = timeline.dataset.newest === newest ? previousScroll : 0
  timeline.dataset.newest = newest
}

const finalSheet = byId('final-sheet')
const soundtrack = byId('duel-soundtrack')
const soundPins = [...document.querySelectorAll('[data-sound-pin]')]
const soundtrackKey = 'fashion-soundtrack'
let soundWanted = false
let soundPosition = 0
function readSoundPreference() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(soundtrackKey))
    soundWanted = saved?.playing === true
    soundPosition = Number.isFinite(saved?.position) && saved.position > 0 ? saved.position : 0
  } catch { /* Som ainda pode ser controlado nesta página. */ }
}
function rememberSound() {
  soundPosition = soundtrack.hasAttribute('src') ? soundtrack.currentTime : soundPosition
  try { sessionStorage.setItem(soundtrackKey, JSON.stringify({ playing: soundWanted, position: soundPosition })) }
  catch { /* Som ainda pode ser controlado nesta página. */ }
}
function showSoundState(playing, failed = false) {
  for (const pin of soundPins) {
    pin.removeAttribute('data-invite')
    pin.setAttribute('aria-pressed', String(playing))
    pin.textContent = playing ? '♫ Silenciar' : failed ? '♪ Tentar ligar som' : soundPosition > 0 ? '♪ Continuar som' : '♪ Ligar som'
  }
}
async function playSound() {
  try {
    if (!soundtrack.hasAttribute('src') || soundtrack.error) soundtrack.src = '/static/duel-soundtrack.wav'
    if (soundPosition > 0) soundtrack.currentTime = soundPosition
    await soundtrack.play()
    showSoundState(!soundtrack.paused)
  } catch { showSoundState(false, Boolean(soundtrack.error)) }
}
function restoreSound() {
  readSoundPreference()
  if (soundWanted) void playSound()
  else if (soundPosition > 0) showSoundState(false)
}
for (const pin of soundPins) {
  pin.addEventListener('click', async () => {
    soundWanted = soundtrack.paused
    rememberSound()
    if (!soundWanted) {
      soundtrack.pause()
      showSoundState(false)
      return
    }
    await playSound()
  })
}
if (['duelo', 'ranking'].includes(PAGE)) {
  addEventListener('pagehide', () => {
    rememberSound()
    soundtrack.pause()
  })
  addEventListener('pageshow', event => { if (event.persisted) restoreSound() })
  restoreSound()
}
const finalPair = byId('final-pair')
const finalMessage = byId('final-status')
let finalBusy = false
let finalToken

function renderFinal(pair) {
  finalToken = pair.token
  byId('final-streak').textContent = pair.streak > 1 ? '🔥 ' + pair.streak + ' vitórias seguidas' : ''
  finalPair.replaceChildren(...[pair.a, pair.b].map(profile => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.profile = profile.id
    button.append(picture(profile), '@' + profile.instagram)
    return button
  }))
}

async function openFinal() {
  if (finalBusy) return
  finalBusy = true
  finalPair.replaceChildren()
  byId('final-streak').textContent = ''
  finalMessage.textContent = 'Carregando confronto…'
  const rechargeSheet = byId('recharge-sheet')
  if (rechargeSheet.open) rechargeSheet.close()
  if (!finalSheet.open) finalSheet.showModal()
  try {
    const pair = await post('/api/final/pair')
    if (finalSheet.open) {
      renderFinal(pair)
      finalMessage.textContent = ''
    }
  } catch (error) { showFinalRetry(error) }
  finally { finalBusy = false }
}

function showFinalRetry(error) {
  finalMessage.textContent = error.message
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Tentar novamente'
  button.addEventListener('click', openFinal)
  finalPair.replaceChildren(button)
}

byId('duel-final-open').addEventListener('click', openFinal)
byId('ranking-final-open').addEventListener('click', openFinal)
for (const button of document.querySelectorAll('[data-prize-enter]')) button.addEventListener('click', openFinal)
finalSheet.addEventListener('cancel', event => {
  if (specialDuel) {
    event.preventDefault()
    byId('final-back').click()
  }
})
byId('final-back').addEventListener('click', () => {
  finalSheet.close()
  if (PAGE === 'ranking') location.assign(BASE + '/')
  else if (specialDuel) void load()
})
finalPair.addEventListener('click', async event => {
  const selected = event.target.closest('button[data-profile]')
  if (!selected || finalBusy) return
  finalBusy = true
  const buttons = [...finalPair.querySelectorAll('button')]
  buttons.forEach(button => { button.disabled = true })
  finalMessage.textContent = ''
  try {
    const pair = await post('/api/final/vote', { token: finalToken, winner: selected.dataset.profile })
    selected.dataset.winner = ''
    if (!reduceMotion.matches) {
      buttons.find(button => button !== selected).animate(
        [{ transform: 'translateX(0)', opacity: 1 }, { transform: 'translateX(18px)', opacity: 0 }],
        { duration: 180, fill: 'forwards' }
      )
      await sleep(180)
    }
    if (finalSheet.open) {
      renderFinal(pair)
      if (event.detail === 0) finalPair.querySelectorAll('button')[buttons.indexOf(selected)].focus()
    }
  } catch (error) {
    showFinalRetry(error)
  } finally { finalBusy = false }
})

function updateFixedOffer() {
  const grid = byId('locked-preview')
  byId('fixed-offer').hidden = grid.hidden || grid.getBoundingClientRect().top >= innerHeight
}

async function updateRanking() {
  if (document.hidden) return
  try {
    const response = await fetch(BASE + '/api/ranking')
    if (!response.ok) throw new Error()
    const { rows, total, limit, profileCount, prices, daily, angel } = await response.json()
    angelClock = angel && {
      elapsedMs: angel.elapsedMs,
      receivedAt: performance.now(),
      remaining: Math.max(0, daily.closesAt - daily.now)
    }
    updateDaily(daily)
    publishedRanks = profileCount
    const lockedCount = Math.max(0, profileCount - limit)
    const visibleRange = profileCount
    for (const count of document.querySelectorAll('[data-published-count]')) count.textContent = locale.format(profileCount)
    for (const price of byId('ranking').querySelectorAll('[data-price]')) {
      price.textContent = pricesInReais.format(prices[price.dataset.price] / 100)
    }
    byId('paywall').hidden = limit >= visibleRange
    byId('shortcut-top25').hidden = limit >= 25
    byId('locked-count').textContent = lockedCount === 0 ? 'Tenha acesso aos próximos perfis assim que forem publicados.' : lockedCount === 1 ? 'Descubra quem está no ' + locale.format(limit + 1) + 'º lugar.' : 'Descubra quem está do ' + locale.format(limit + 1) + 'º ao ' + locale.format(profileCount) + 'º lugar.'
    const previewCount = 2
    lockedRanks('locked-preview', limit + 1, Math.min(limit + previewCount, visibleRange))
    const more = byId('more-ranks')
    const remaining = Math.max(0, visibleRange - limit - previewCount)
    more.hidden = remaining === 0
    byId('more-ranks-label').textContent = 'Desbloquear +' + locale.format(remaining) + (remaining === 1 ? ' posição' : ' posições')
    lockedRanks('locked-more', limit + previewCount + 1, visibleRange)
    byId('access').textContent = limit === 7 ? 'Top 7 grátis' : limit > 150 ? 'Ranking completo' : 'Top ' + limit
    byId('access-label').textContent = limit === 7 ? 'Top 7 · Agora' : byId('access').textContent
    const confirmed = pendingPurchase && await checkPurchase()
    const requiredLimit = { top25: 25, top30: 30, top150: 150, lifetime: 151, boost: 7 }
    if (confirmed?.refunded) {
      pendingPurchase = null
      byId('purchase-status').textContent = 'Este pagamento foi reembolsado.'
    } else if (confirmed?.paid && limit >= requiredLimit[confirmed.tier]) {
      pendingPurchase = null
      byId('purchase-status').textContent = confirmed.tier === 'boost' ? 'Impulso confirmado.' : 'Acesso ativo: ' + byId('access').textContent + '.'
    }
    const counter = byId('total')
    if (counter.textContent !== locale.format(total)) {
      counter.textContent = locale.format(total)
      if (!reduceMotion.matches) counter.animate([{opacity:.55, transform:'scale(.95)'}, {opacity:1, transform:'scale(1)'}], 220)
    }
    const list = byId('top')
    const key = JSON.stringify(rows)
    if (list.dataset.key !== key) {
      byId('leader').replaceChildren(...rows.slice(0, 1).map(rankCard))
      tickAngel()
      byId('top-title').hidden = rows.length === 0
      const previous = new Map([...list.children].map(item => [item.dataset.profile, item.offsetTop]))
      list.replaceChildren(...rows.slice(1, 7).map(rankCard))
      if (!reduceMotion.matches) for (const item of list.children) {
        const delta = previous.get(item.dataset.profile) - item.offsetTop
        if (delta) item.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }], { duration: 240, easing: 'ease-out' })
      }
      byId('unlocked').replaceChildren(...rows.slice(7).map(rankCard))
      list.dataset.key = key
    }
    updateFixedOffer()
    byId('ranking-status').textContent = rows.length ? '' : 'Nenhuma modelo publicada.'
    byId('live-state').textContent = 'Ao vivo'
    const now = new Date()
    const time = byId('clock')
    time.dateTime = now.toISOString()
    time.textContent = ' · ' + rankingClock.format(now)
    time.hidden = false
    byId('ranking-counter').dataset.live = ''
  } catch {
    byId('ranking-status').textContent = 'Não foi possível atualizar o ranking.'
    byId('live-state').textContent = 'Sem atualização'
    delete byId('ranking-counter').dataset.live
  }
}

async function checkPurchase() {
  try {
    const response = await fetch(BASE + '/api/unlock?purchase=' + encodeURIComponent(pendingPurchase))
    if (response.status === 404) {
      byId('purchase-status').textContent = 'Compra indisponível nesta conta.'
      pendingPurchase = null
      return false
    }
    return response.ok && await response.json()
  } catch { return false }
}

async function rankingAccount() {
  const response = await fetch(BASE + '/api/account')
  if (!response.ok) throw new Error()
  const { username } = await response.json()
  byId('login').hidden = Boolean(username)
  byId('logout').hidden = !username
  byId('username').textContent = username || ''
}

function wireCheckout(container, message) {
  for (const button of container.querySelectorAll('[data-tier]')) {
    button.addEventListener('click', async () => {
      const tier = button.dataset.tier
      button.disabled = true
      message.textContent = ''
      try {
        const response = await fetch(BASE + '/api/unlock', { method: 'POST', body: checkoutFields({ tier }) })
        if (response.status === 401) { requestLogin(container instanceof HTMLDialogElement ? container : null); return }
        const data = await response.json()
        if (!response.ok) throw new Error(data.error)
        location.href = data.url
      } catch (error) { message.textContent = error.message }
      finally { button.disabled = false }
    })
  }
}

function wireUnlockSheet() {
  const sheet = byId('unlock-sheet')
  if (typeof sheet.showModal !== 'function') return
  wireCheckout(sheet, byId('sheet-status'))
  byId('close-unlock').addEventListener('click', () => sheet.close())
  sheet.addEventListener('click', event => {
    if (event.target !== sheet) return
    const bounds = sheet.getBoundingClientRect()
    if (event.clientY < bounds.top || event.clientX < bounds.left || event.clientX > bounds.right) sheet.close()
  })
  byId('ranking').addEventListener('click', event => {
    const link = event.target.closest('a')
    if (!link?.matches('.unlock, .locked a, .offer-shortcuts a') ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const label = link.closest('.locked') && link.querySelector('strong')?.textContent
    const tier = link.hash.slice(1)
    byId('sheet-copy').textContent = label ? 'Escolha um plano para ver quem ocupa a posição ' + label + '.' : 'Veja quem está nas próximas posições.'
    byId('sheet-status').textContent = ''
    for (const option of sheet.querySelectorAll('[data-tier]')) {
      const shortcut = byId('shortcut-' + option.dataset.tier)
      option.hidden = Boolean(shortcut?.hidden)
    }
    sheet.showModal()
    if (tier) [...sheet.querySelectorAll('[data-tier]')].find(option => option.dataset.tier === tier)?.focus()
  })
}
let returnSheet = null

function requestLogin(previous) {
  const sheet = byId('login-sheet')
  if (typeof sheet.showModal !== 'function') {
    location.href = BASE + (PAGE === 'planos' ? '/login?voltar=planos' : '/login')
    return
  }
  returnSheet = previous
  previous?.close()
  byId('sheet-login-status').textContent = ''
  sheet.showModal()
  fitLoginViewport()
}

function fitLoginViewport() {
  const sheet = byId('login-sheet')
  const viewport = window.visualViewport
  if (!sheet.open || !viewport) return
  sheet.style.setProperty('--login-max-height', Math.max(0, viewport.height - 12) + 'px')
  sheet.style.setProperty('--login-bottom', Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + 'px')
}

function wireParticipationSheets() {
  const login = byId('login-sheet')
  window.visualViewport?.addEventListener('resize', fitLoginViewport)
  window.visualViewport?.addEventListener('scroll', fitLoginViewport)
  const boost = byId('boost-sheet')
  for (const sheet of [login, boost]) {
    sheet.querySelector('[data-close]').addEventListener('click', () => sheet.close())
  }
  for (const link of document.querySelectorAll('.open-login')) {
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      if (typeof login.showModal !== 'function') return
      event.preventDefault()
      requestLogin(link.closest('dialog'))
    })
  }
  byId('open-boost').addEventListener('click', () => boost.showModal())
  byId('sheet-login-form').addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget
    const action = event.submitter?.value || 'login'
    const body = new URLSearchParams(new FormData(form))
    body.set('action', action)
    const message = byId('sheet-login-status')
    const buttons = [...form.querySelectorAll('button')]
    buttons.forEach(button => button.disabled = true)
    message.textContent = ''
    try {
      const response = await fetch(BASE + '/api/account', { method: 'POST', body })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      if (data.admin) { location.href = '/admin'; return }
      form.reset()
      login.close()
      if (PAGE === 'planos') await rankingAccount()
      else await updateRanking()
      if (returnSheet) {
        returnSheet.showModal()
        returnSheet = null
      }
    } catch (error) { message.textContent = error.message }
    finally { buttons.forEach(button => button.disabled = false) }
  })
}
if (PAGE === 'planos') {
  wireParticipationSheets()
  byId('duel').hidden = true
  byId('plans').hidden = false
  document.title = 'Planos · Who is More ' + CFG.displayName
  const message = byId('payment-status')
  if (new URLSearchParams(location.search).get('pagamento') === 'cancelado') message.textContent = 'Checkout cancelado.'
  rankingAccount().catch(() => { message.textContent = 'Conta indisponível.' })
  byId('logout').addEventListener('click', async () => {
    try {
      const response = await fetch(BASE + '/api/account', { method: 'POST', body: new URLSearchParams({ action: 'logout' }) })
      if (!response.ok) throw new Error()
      location.href = BASE + '/ranking'
    } catch { message.textContent = 'Não foi possível sair.' }
  })
  wireCheckout(byId('plans'), message)
} else if (PAGE === 'remover') {
  byId('duel').hidden = true
  byId('remove').hidden = false
  publicForm('remove-form', 'remove-status', '/api/remove', data => data)
} else if (PAGE === 'ranking') {
  const timeline = byId('daily-timeline')
  for (const button of byId('daily-navigation').querySelectorAll('button')) {
    button.addEventListener('click', () => timeline.scrollBy({
      left: Number(button.dataset.dailyDirection) * timeline.clientWidth,
      behavior: reduceMotion.matches ? 'instant' : 'smooth'
    }))
  }
  setInterval(tickDaily, 1000)
  wireParticipationSheets()
  wireUnlockSheet()
  for (const icon of byId('ranking').querySelectorAll('[data-lock]')) icon.append(byId('locked-icon').content.cloneNode(true))
  new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) loadLockedBatch()
  }, { rootMargin: '400px' }).observe(byId('locked-sentinel'))
  addEventListener('scroll', updateFixedOffer, { passive: true })
  addEventListener('resize', updateFixedOffer)
  publicForm('boost-form', 'boost-status', '/api/boost', checkoutFields)
  publicForm('nominate-form', 'nominate-status', '/api/nominate', data => data)
  if (query.get('pagamento') === 'cancelado') byId('purchase-status').textContent = 'Checkout cancelado.'
  if (pendingPurchase) byId('purchase-status').textContent = 'Aguardando confirmação do pagamento.'
  byId('duel').hidden = true
  byId('ranking').hidden = false
  document.title = 'Ranking · Who is More ' + CFG.displayName
  async function refreshRanking() {
    await updateRanking()
    setTimeout(refreshRanking, pendingPurchase ? 1000 : 5000)
  }
  await refreshRanking()
} else {
  setInterval(tickDaily, 1000)
  await syncDuelClock()
  const rechargeSheet = byId('recharge-sheet')
  byId('close-recharge').addEventListener('click', () => rechargeSheet.close())
  byId('recharge-lifetime').addEventListener('click', () => location.assign(BASE + '/planos#lifetime'))
  retry.addEventListener('click', () => load())
  addEventListener('pagehide', event => {
    if (active && !event.persisted) post('/api/pair/release', { token: active.token }, true).catch(() => {})
  })
  if (pendingPurchase) {
    status.textContent = 'Aguardando confirmação da recarga…'
    for (let attempt = 0; attempt < 30 && pendingPurchase; attempt++) {
      const purchase = await checkPurchase()
      if (purchase?.loginRequired && purchase.tier !== 'swipe250' && !purchase.refunded) {
        location.replace(BASE + '/login?' + new URLSearchParams({ voltar: 'recarga', compra: pendingPurchase }))
        break
      }
      if (purchase?.paid || purchase?.refunded) break
      await sleep(2000)
    }
    if (pendingPurchase && (await checkPurchase())?.paid) history.replaceState(null, '', BASE + '/')
  }
  if (!specialDuel) await load()
}






















