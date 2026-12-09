import { id, HttpError } from './util.js'
import { ELIGIBLE, REAL, publicProfile, eligibleProfiles, countEligible, demoActive } from './profiles.js'
import { localDay, addDays, zonedToUtc } from './time.js'
import { accessFor, accessQuery, accessFromRows } from './purchases.js'
import { q } from './db.js'

const ELO_K = 24
const BURST_LIMIT = 250
const BURST_WINDOW = 120_000
const MIN_INTERVAL = 300

function weightedPick(list) {
  // perfis impulsionados aparecem ~4x mais (só exposição; o voto continua decidindo)
  const weights = list.map(profile => (profile.boost_remaining > 0 ? 4 : 1))
  let roll = Math.random() * weights.reduce((sum, value) => sum + value, 0)
  for (let index = 0; index < list.length; index++) {
    roll -= weights[index]
    if (roll <= 0) return list[index]
  }
  return list.at(-1)
}

export async function createPair(ctx, state, visitor, previousToken) {
  const { db } = ctx
  // as duas leituras são independentes: em paralelo (Turso é remoto, cada ida custa latência)
  const [all, previous] = await Promise.all([
    eligibleProfiles(ctx, state.slug),
    previousToken ? db.get('SELECT * FROM duels WHERE token = ? AND visitor = ? AND state = ?', [String(previousToken), visitor, state.slug]) : null
  ])
  // Demonstração: só enquanto a UF tem menos de DEMO_MIN_REAL perfis reais; depois some sozinha.
  const real = all.filter(profile => !profile.is_seed)
  const list = demoActive(ctx, real.length) ? all : real
  if (list.length < 2) return null
  // Havendo ao menos um perfil real, todo par tem pelo menos um real (nunca demonstração x demonstração).
  const needsReal = profile => profile.is_seed && real.length > 0
  let kept = null
  let keptSlot = 0
  const exclude = new Set()
  if (previous?.winner) {
    kept = previous.winner
    keptSlot = previous.winner === previous.a ? 0 : 1
    exclude.add(previous.winner === previous.a ? previous.b : previous.a)
  } else if (previous) {
    exclude.add(previous.a)
    exclude.add(previous.b)
  }
  let first = kept && list.find(profile => profile.id === kept)
  if (!first) {
    kept = null
    const pool = list.filter(profile => !exclude.has(profile.id))
    first = weightedPick(pool.length >= 2 ? pool : list)
  }
  const candidates = list.filter(profile => profile.id !== first.id && (!needsReal(first) || !profile.is_seed))
  let pool = candidates.filter(profile => !exclude.has(profile.id))
  if (!pool.length) pool = candidates
  if (!pool.length) return null // só acontece com 1 perfil real e nenhuma outra opção válida
  const second = weightedPick(pool)
  const [a, b] = kept && keptSlot === 1 ? [second, first] : [first, second]
  const token = id(16)
  const now = ctx.now()
  const statements = [q('INSERT INTO duels (token, state, visitor, a, b, created_at) VALUES (?, ?, ?, ?, ?, ?)', [token, state.slug, visitor, a.id, b.id, now])]
  for (const shown of [a, b]) {
    if (shown.boost_remaining > 0 && !shown.is_seed && shown.id !== kept) statements.push(q('UPDATE profiles SET boost_remaining = boost_remaining - 1 WHERE id = ? AND boost_remaining > 0', [shown.id]))
  }
  // faxina ocasional (sem cron: roda "de carona" em ~1% dos pares, sobrevive a reinícios)
  if (Math.random() < 0.01) {
    statements.push(q('DELETE FROM duels WHERE winner IS NULL AND created_at < ?', [now - 86_400_000]))
    statements.push(q('DELETE FROM sessions WHERE expires_at < ?', [now]))
  }
  await db.batch(statements, 'write')
  return { token, a: publicProfile(a), b: publicProfile(b), kept }
}

export async function releasePair(ctx, state, visitor, token) {
  await ctx.db.run('DELETE FROM duels WHERE token = ? AND visitor = ? AND state = ? AND winner IS NULL', [String(token || ''), visitor, state.slug])
}

export async function castVote(ctx, state, { visitor, accountId, token, winner }) {
  const { db } = ctx
  const now = ctx.now()
  token = String(token || '')
  const burstStart = now - BURST_WINDOW
  const windowStart = now - ctx.config.freeWindowMs
  // Todas as leituras numa ida só (batch de leitura).
  const [duelRes, profilesRes, statsRes, accessRes] = await db.batch([
    q('SELECT * FROM duels WHERE token = ? AND state = ? AND visitor = ?', [token, state.slug, visitor]),
    q(`SELECT p.id, p.rating, p.is_seed, (p.state = :state AND ${ELIGIBLE}) AS ok FROM duels d JOIN profiles p ON p.id IN (d.a, d.b)
      WHERE d.token = :token AND d.state = :state AND d.visitor = :visitor`, { token, state: state.slug, visitor, terms: ctx.config.terms.version }),
    // só olha votos recentes (o mais antigo que importa é o início da janela grátis / do burst / do intervalo mínimo)
    q(`SELECT MAX(created_at) AS last,
        COUNT(CASE WHEN created_at > :burstStart THEN 1 END) AS burst, MIN(CASE WHEN created_at > :burstStart THEN created_at END) AS burstFirst,
        COUNT(CASE WHEN state = :state AND created_at > :windowStart THEN 1 END) AS free,
        MIN(CASE WHEN state = :state AND created_at > :windowStart THEN created_at END) AS freeFirst
      FROM votes WHERE visitor = :visitor AND created_at > :since`,
    { visitor, state: state.slug, burstStart, windowStart, since: Math.min(burstStart, windowStart, now - MIN_INTERVAL) }),
    accountId ? accessQuery(accountId, state.slug) : null
  ], 'read')
  const duel = duelRes.rows[0]
  if (!duel) throw new HttpError(400, 'Duelo expirado. Comece outro.')
  if (duel.winner) throw new HttpError(409, 'Voto já registrado.')
  if (winner !== duel.a && winner !== duel.b) throw new HttpError(400, 'Escolha uma das duas fotos.')
  const loser = winner === duel.a ? duel.b : duel.a
  const profiles = new Map(profilesRes.rows.map(row => [row.id, row]))
  if (!profiles.get(winner)?.ok || !profiles.get(loser)?.ok) {
    throw new HttpError(410, 'Um dos perfis saiu do jogo. Comece outro duelo.')
  }
  const stats = statsRes.rows[0]
  if (stats.last && now - stats.last < MIN_INTERVAL) throw new HttpError(429, 'Calma!', { wait: MIN_INTERVAL - (now - stats.last) })
  if (stats.burst >= BURST_LIMIT) {
    throw new HttpError(429, 'Limite de 250 votos em dois minutos.', { cooldownMs: stats.burstFirst + BURST_WINDOW - now })
  }
  const access = accessFromRows(ctx, accessRes?.rows || [])
  if (!access.unlimited && stats.free >= ctx.config.freeSwipes) {
    throw new HttpError(403, 'Seus votos grátis acabaram por enquanto.', { swipeLimit: true, retryAfterMs: stats.freeFirst + ctx.config.freeWindowMs - now })
  }
  // Duelo com perfil de demonstração: o voto é aceito (e conta para os limites de swipes), mas fica marcado
  // demo = 1 e NÃO mexe em nota/vitórias/derrotas de ninguém — ranking e estatísticas só refletem disputa real.
  const demo = Boolean(profiles.get(winner).is_seed || profiles.get(loser).is_seed)
  // Elo com as notas lidas acima (diferença de milissegundos; a soma é relativa, então não perde atualização).
  const w = profiles.get(winner).rating
  const l = profiles.get(loser).rating
  const expected = 1 / (1 + 10 ** ((l - w) / 400))
  const delta = ELO_K * (1 - expected)
  // Escrita atômica numa ida só. A 1ª linha "reivindica" o duelo; cada passo seguinte só age se o anterior
  // alterou 1 linha (changes() = 1), então um voto repetido/concorrente não grava nada.
  const [claimed] = await db.batch([
    q('UPDATE duels SET winner = ?, voted_at = ? WHERE token = ? AND winner IS NULL', [winner, now, duel.token]),
    q('INSERT INTO votes (state, visitor, account_id, winner, loser, demo, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1',
      [state.slug, visitor, accountId || null, winner, loser, demo ? 1 : 0, now]),
    demo ? null : q('UPDATE profiles SET rating = rating + ?, wins = wins + 1 WHERE id = ? AND changes() = 1', [delta, winner]),
    demo ? null : q('UPDATE profiles SET rating = rating - ?, losses = losses + 1 WHERE id = ? AND changes() = 1', [delta, loser])
  ], 'write')
  if (!claimed.changes) throw new HttpError(409, 'Voto já registrado.')
  return { ok: true }
}

// ---------- ranking ----------

export async function ranking(ctx, state, accountId) {
  const { db } = ctx
  const dailyPromise = daily(ctx, state)
  dailyPromise.catch(() => {}) // evita "unhandled rejection" se outra leitura falhar antes; o erro sai no await abaixo
  const [access, profileCount, totalRow] = await Promise.all([
    accessFor(ctx, accountId, state.slug),
    countEligible(ctx, state.slug),
    db.get('SELECT COUNT(*) AS n FROM votes WHERE state = ? AND demo = 0', [state.slug])
  ])
  const limit = access.unlimited ? Math.max(profileCount, 151) : access.limit
  const rows = (await db.all(`SELECT p.id, p.instagram, p.photo_id, p.rating, p.wins, p.losses FROM profiles p
    WHERE p.state = :state AND ${REAL} ORDER BY p.rating DESC, p.wins DESC, p.created_at ASC LIMIT :limit`,
  { state: state.slug, terms: ctx.config.terms.version, limit: Math.min(limit, 100000) }))
    .map((row, index) => ({ ...publicProfile(row), position: index + 1, rating: Math.round(row.rating), wins: row.wins, duels: row.wins + row.losses }))
  return { rows, total: totalRow.n, limit, profileCount, prices: ctx.config.prices, daily: await dailyPromise, angel: null }
}

// ---------- Fashion of the Day ----------

export function dayTimes(ctx, state, day) {
  const s = ctx.config.schedule
  const tz = state.timezone
  return {
    start: zonedToUtc(addDays(day, -1), s.prizeEnd, tz),
    finalStart: zonedToUtc(day, s.finalStart, tz),
    finalEnd: zonedToUtc(day, s.finalEnd, tz),
    prizeStart: zonedToUtc(day, s.prizeStart, tz),
    prizeEnd: zonedToUtc(day, s.prizeEnd, tz)
  }
}

/** Mais vitórias nos duelos da rodada do dia (de 21h30 da véspera até 20h, horário local). */
export function finalists(ctx, state, day, size) {
  const times = dayTimes(ctx, state, day)
  return ctx.db.all(`SELECT p.id, p.instagram, p.photo_id, COUNT(*) AS dayWins FROM votes v
    JOIN profiles p ON p.id = v.winner
    WHERE v.state = :state AND v.created_at >= :start AND v.created_at < :end AND v.demo = 0 AND ${REAL}
    GROUP BY p.id ORDER BY dayWins DESC, p.rating DESC LIMIT :size`,
  { state: state.slug, start: times.start, end: times.finalStart, terms: ctx.config.terms.version, size })
}

/** O dia (data local da UF) tem final do Top 20 valendo prêmio? Só nos dias configurados (PRIZE_DAYS / states.json). */
export function isPrizeDay(state, day) {
  return (state.prizeDays || []).includes(day)
}

/** Fim do dia de jogo: 21h30 em dia de prêmio, 21h (fim do Top 10) nos demais. */
function dayEnd(ctx, state, day, times = dayTimes(ctx, state, day)) {
  return isPrizeDay(state, day) ? times.prizeEnd : times.finalEnd
}

const shortDay = day => day.slice(8) + '/' + day.slice(5, 7)

export function currentFinal(ctx, state, now = ctx.now()) {
  const day = localDay(now, state.timezone)
  const times = dayTimes(ctx, state, day)
  if (now >= times.finalStart && now < times.finalEnd) return { day, phase: 'top10', closesAt: times.finalEnd, size: ctx.config.schedule.finalists }
  if (isPrizeDay(state, day) && now >= times.prizeStart && now < times.prizeEnd) return { day, phase: 'top20', closesAt: times.prizeEnd, size: ctx.config.schedule.prizeFinalists }
  return null
}

/** Próximo dia de prêmio (hoje, se a final de hoje ainda não acabou) ou null se não houver — puro, sem banco. */
export function prizeDayOf(ctx, state, now) {
  const today = localDay(now, state.timezone)
  return (state.prizeDays || []).find(day => day > today || (day === today && now < dayTimes(ctx, state, day).prizeEnd)) || null
}

export async function daily(ctx, state) {
  const now = ctx.now()
  // Fechamento "preguiçoso": não há timer; cada consulta fecha os dias pendentes (idempotente).
  await settle(ctx, state)
  const day = localDay(now, state.timezone)
  const times = dayTimes(ctx, state, day)
  const live = currentFinal(ctx, state, now)
  const championsPromise = champions(ctx, state)
  championsPromise.catch(() => {})
  let closesAt
  let final
  if (now < times.finalStart) {
    closesAt = times.finalStart
    final = { open: false, prize: false, opensAt: times.finalStart, closesAt: times.finalEnd, finalists: [] }
  } else if (now >= dayEnd(ctx, state, day, times)) {
    const next = dayTimes(ctx, state, addDays(day, 1))
    closesAt = next.finalStart
    final = { open: false, prize: false, opensAt: next.finalStart, closesAt: next.finalEnd, finalists: [] }
  } else {
    // aqui: Top 10 (20h–21h) ou, só em dia de prêmio, intervalo/final do Top 20 (21h–21h30)
    const prize = live?.phase === 'top20' || now >= times.finalEnd
    closesAt = prize ? times.prizeEnd : times.finalEnd
    final = {
      open: Boolean(live), prize, opensAt: prize ? times.prizeStart : times.finalStart, closesAt,
      finalists: live ? (await finalists(ctx, state, day, live.size)).map(publicProfile) : []
    }
  }
  const prizeDay = prizeDayOf(ctx, state, now)
  let prize = null
  if (prizeDay) {
    const prizeTimes = dayTimes(ctx, state, prizeDay)
    prize = {
      day: prizeDay, today: prizeDay === day, open: now >= prizeTimes.prizeStart && now < prizeTimes.prizeEnd,
      opensAt: prizeTimes.prizeStart, closesAt: prizeTimes.prizeEnd, amountCents: state.prizeCents
    }
  }
  return { now, closesAt, final, prize, champions: await championsPromise }
}

async function tally(ctx, state, day, phase) {
  return ctx.db.get(`SELECT winner, COUNT(*) AS n FROM final_votes WHERE state = ? AND day = ? AND phase = ?
    GROUP BY winner ORDER BY n DESC, MIN(created_at) ASC LIMIT 1`, [state.slug, day, phase])
}

/** Fecha os dias encerrados: campeã do Top 10 sempre; vencedora/valor do Top 20 só em dia de prêmio. Idempotente. */
export async function settle(ctx, state) {
  const now = ctx.now()
  const today = localDay(now, state.timezone)
  const known = new Set((await ctx.db.all('SELECT day FROM daily_results WHERE state = ? AND day >= ?', [state.slug, addDays(today, -14)])).map(row => row.day))
  const pending = []
  for (let back = 14; back >= 0; back--) {
    const day = addDays(today, -back)
    if (!known.has(day) && now >= dayEnd(ctx, state, day)) pending.push(day)
  }
  if (!pending.length) return // caso comum: uma única consulta
  const results = await Promise.all(pending.map(async day => {
    const [top, prize] = await Promise.all([tally(ctx, state, day, 'top10'), isPrizeDay(state, day) ? tally(ctx, state, day, 'top20') : null])
    const fallback = top ? null : (await finalists(ctx, state, day, 1))[0]
    return q(`INSERT OR IGNORE INTO daily_results (state, day, champion_id, champion_wins, prize_winner_id, prize_wins, prize_cents, settled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [state.slug, day, top?.winner || fallback?.id || null, top?.n || fallback?.dayWins || null,
      prize?.winner || null, prize?.n || null, prize ? state.prizeCents : null, now])
  }))
  await ctx.db.batch(results, 'write')
}

export async function champions(ctx, state) {
  return (await ctx.db.all(`SELECT r.day, r.champion_wins AS wins, p.instagram, p.photo_id, p.status, p.adult, p.terms_version, p.is_seed
    FROM daily_results r LEFT JOIN profiles p ON p.id = r.champion_id
    WHERE r.state = ? AND r.champion_id IS NOT NULL ORDER BY r.day DESC LIMIT 14`, [state.slug]))
    .map(row => !row.is_seed && row.status === 'approved' && row.adult && row.photo_id && row.terms_version === ctx.config.terms.version
      ? { day: row.day, instagram: row.instagram, photo: '/media/' + row.photo_id, wins: row.wins || 0 }
      : { day: row.day })
}

export async function finalPair(ctx, state, visitor, previous) {
  const live = currentFinal(ctx, state)
  if (!live) throw new HttpError(409, noPrizeFinalMessage(ctx, state) || 'A final não está aberta agora.')
  const list = await finalists(ctx, state, live.day, live.size)
  if (list.length < 2) throw new HttpError(409, 'Ainda não há finalistas suficientes.')
  let kept = previous?.winner && list.find(profile => profile.id === previous.winner)
  const streak = kept ? previous.streak + 1 : 0
  const first = kept || list[Math.floor(Math.random() * list.length)]
  const pool = list.filter(profile => profile.id !== first.id && profile.id !== previous?.loser)
  const options = pool.length ? pool : list.filter(profile => profile.id !== first.id)
  const second = options[Math.floor(Math.random() * options.length)]
  const token = id(16)
  await ctx.db.run('INSERT INTO final_tokens (token, state, day, phase, visitor, a, b, streak, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [token, state.slug, live.day, live.phase, visitor, first.id, second.id, streak, ctx.now()])
  return { token, a: publicProfile(first), b: publicProfile(second), streak }
}

/** Mensagem para quem tenta a final do Top 20 (21h–21h30) num dia sem prêmio; null fora desse caso. */
function noPrizeFinalMessage(ctx, state, force = false) {
  const now = ctx.now()
  const day = localDay(now, state.timezone)
  const times = dayTimes(ctx, state, day)
  if (!force && (isPrizeDay(state, day) || now < times.finalEnd || now >= times.prizeEnd)) return null
  const next = prizeDayOf(ctx, state, now)
  return 'Hoje não tem final do Top 20 valendo prêmio.' + (next ? ` A próxima é em ${shortDay(next)}, das 21h às 21h30.` : '')
}

export async function finalVote(ctx, state, visitor, token, winner) {
  const { db } = ctx
  const row = await db.get('SELECT * FROM final_tokens WHERE token = ? AND visitor = ? AND state = ?', [String(token || ''), visitor, state.slug])
  if (row?.phase === 'top20' && !isPrizeDay(state, row.day)) throw new HttpError(409, noPrizeFinalMessage(ctx, state, true))
  const live = currentFinal(ctx, state)
  if (!row || !live || row.day !== live.day || row.phase !== live.phase) throw new HttpError(409, 'Este confronto expirou.')
  if (row.used) throw new HttpError(409, 'Voto já registrado.')
  if (winner !== row.a && winner !== row.b) throw new HttpError(400, 'Escolha uma das duas.')
  const loser = winner === row.a ? row.b : row.a
  // atômico: o voto só entra se ESTA chamada marcou o token como usado
  const [claimed] = await db.batch([
    q('UPDATE final_tokens SET used = 1 WHERE token = ? AND used = 0', [row.token]),
    q('INSERT INTO final_votes (state, day, phase, visitor, winner, loser, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1',
      [state.slug, row.day, row.phase, visitor, winner, loser, ctx.now()])
  ], 'write')
  if (!claimed.changes) throw new HttpError(409, 'Voto já registrado.')
  return finalPair(ctx, state, visitor, { winner, loser, streak: row.streak })
}

// ---------- reações ao prêmio ----------

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|⃣)+$/u
// reações ficam no próximo dia de prêmio; sem prêmio agendado, no dia corrente (o card nem aparece)
const reactionDay = (ctx, state) => prizeDayOf(ctx, state, ctx.now()) || localDay(ctx.now(), state.timezone)
export async function reactions(ctx, state, visitor) {
  const day = reactionDay(ctx, state)
  const [items, mine] = await Promise.all([
    ctx.db.all('SELECT emoji, COUNT(*) AS count FROM reactions WHERE state = ? AND day = ? GROUP BY emoji ORDER BY count DESC, MIN(created_at) LIMIT 8', [state.slug, day]),
    ctx.db.get('SELECT emoji FROM reactions WHERE state = ? AND day = ? AND visitor = ?', [state.slug, day, visitor])
  ])
  return { items: items.map(item => ({ emoji: item.emoji, count: item.count })), mine: mine?.emoji || null }
}

export async function react(ctx, state, visitor, emoji) {
  const day = reactionDay(ctx, state)
  const value = String(emoji || '').trim()
  if (!value) {
    await ctx.db.run('DELETE FROM reactions WHERE state = ? AND day = ? AND visitor = ?', [state.slug, day, visitor])
  } else {
    if (value.length > 16 || !EMOJI.test(value) || !/\p{Extended_Pictographic}/u.test(value)) throw new HttpError(400, 'Use um emoji.')
    await ctx.db.run(`INSERT INTO reactions (state, day, visitor, emoji, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (state, day, visitor) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`, [state.slug, day, visitor, value, ctx.now()])
  }
  return reactions(ctx, state, visitor)
}

export { localDay }
