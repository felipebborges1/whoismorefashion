import { id, HttpError } from './util.js'
import { ELIGIBLE, publicProfile, eligibleProfiles, isEligible, countEligible } from './profiles.js'
import { localDay, addDays, zonedToUtc } from './time.js'
import { accessFor } from './purchases.js'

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

export function createPair(ctx, state, visitor, previousToken) {
  const { db } = ctx
  const list = eligibleProfiles(ctx, state.slug)
  if (list.length < 2) return null
  let kept = null
  let keptSlot = 0
  const exclude = new Set()
  if (previousToken) {
    const previous = db.prepare('SELECT * FROM duels WHERE token = ? AND visitor = ? AND state = ?').get(previousToken, visitor, state.slug)
    if (previous?.winner) {
      kept = previous.winner
      keptSlot = previous.winner === previous.a ? 0 : 1
      exclude.add(previous.winner === previous.a ? previous.b : previous.a)
    } else if (previous) {
      exclude.add(previous.a)
      exclude.add(previous.b)
    }
  }
  let first = kept && list.find(profile => profile.id === kept)
  if (!first) {
    kept = null
    const pool = list.filter(profile => !exclude.has(profile.id))
    first = weightedPick(pool.length >= 2 ? pool : list)
  }
  let pool = list.filter(profile => profile.id !== first.id && !exclude.has(profile.id))
  if (!pool.length) pool = list.filter(profile => profile.id !== first.id)
  const second = weightedPick(pool)
  const [a, b] = kept && keptSlot === 1 ? [second, first] : [first, second]
  const token = id(16)
  const now = ctx.now()
  db.tx(() => {
    db.prepare('INSERT INTO duels (token, state, visitor, a, b, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(token, state.slug, visitor, a.id, b.id, now)
    for (const shown of [a, b]) {
      if (shown.boost_remaining > 0 && shown.id !== kept) db.prepare('UPDATE profiles SET boost_remaining = boost_remaining - 1 WHERE id = ? AND boost_remaining > 0').run(shown.id)
    }
  })
  if (Math.random() < 0.01) db.prepare('DELETE FROM duels WHERE winner IS NULL AND created_at < ?').run(now - 86_400_000)
  return { token, a: publicProfile(a), b: publicProfile(b), kept }
}

export function releasePair(ctx, state, visitor, token) {
  ctx.db.prepare('DELETE FROM duels WHERE token = ? AND visitor = ? AND state = ? AND winner IS NULL').run(token, visitor, state.slug)
}

export function castVote(ctx, state, { visitor, accountId, token, winner }) {
  const { db } = ctx
  const now = ctx.now()
  const duel = db.prepare('SELECT * FROM duels WHERE token = ? AND state = ? AND visitor = ?').get(String(token || ''), state.slug, visitor)
  if (!duel) throw new HttpError(400, 'Duelo expirado. Comece outro.')
  if (duel.winner) throw new HttpError(409, 'Voto já registrado.')
  if (winner !== duel.a && winner !== duel.b) throw new HttpError(400, 'Escolha uma das duas fotos.')
  const loser = winner === duel.a ? duel.b : duel.a
  if (!isEligible(ctx, winner, state.slug) || !isEligible(ctx, loser, state.slug)) {
    throw new HttpError(410, 'Um dos perfis saiu do jogo. Comece outro duelo.')
  }
  const last = db.prepare('SELECT MAX(created_at) AS t FROM votes WHERE visitor = ?').get(visitor).t
  if (last && now - last < MIN_INTERVAL) throw new HttpError(429, 'Calma!', { wait: MIN_INTERVAL - (now - last) })
  const burst = db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM votes WHERE visitor = ? AND created_at > ?').get(visitor, now - BURST_WINDOW)
  if (burst.n >= BURST_LIMIT) {
    throw new HttpError(429, 'Limite de 250 votos em dois minutos.', { cooldownMs: burst.first + BURST_WINDOW - now })
  }
  const access = accessFor(ctx, accountId, state.slug)
  if (!access.unlimited) {
    const windowStart = now - ctx.config.freeWindowMs
    const free = db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM votes WHERE visitor = ? AND state = ? AND created_at > ?').get(visitor, state.slug, windowStart)
    if (free.n >= ctx.config.freeSwipes) {
      throw new HttpError(403, 'Seus votos grátis acabaram por enquanto.', { swipeLimit: true, retryAfterMs: free.first + ctx.config.freeWindowMs - now })
    }
  }
  return db.tx(() => {
    const claimed = db.prepare('UPDATE duels SET winner = ?, voted_at = ? WHERE token = ? AND winner IS NULL').run(winner, now, duel.token)
    if (!claimed.changes) throw new HttpError(409, 'Voto já registrado.')
    db.prepare('INSERT INTO votes (state, visitor, account_id, winner, loser, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(state.slug, visitor, accountId || null, winner, loser, now)
    const w = db.prepare('SELECT rating FROM profiles WHERE id = ?').get(winner).rating
    const l = db.prepare('SELECT rating FROM profiles WHERE id = ?').get(loser).rating
    const expected = 1 / (1 + 10 ** ((l - w) / 400))
    const delta = ELO_K * (1 - expected)
    db.prepare('UPDATE profiles SET rating = rating + ?, wins = wins + 1 WHERE id = ?').run(delta, winner)
    db.prepare('UPDATE profiles SET rating = rating - ?, losses = losses + 1 WHERE id = ?').run(delta, loser)
    return { ok: true }
  })
}

// ---------- ranking ----------

export function ranking(ctx, state, accountId) {
  const { db } = ctx
  const access = accessFor(ctx, accountId, state.slug)
  const profileCount = countEligible(ctx, state.slug)
  const limit = access.unlimited ? Math.max(profileCount, 151) : access.limit
  const rows = db.prepare(`SELECT p.id, p.instagram, p.photo_id, p.rating, p.wins, p.losses FROM profiles p
    WHERE p.state = :state AND ${ELIGIBLE} ORDER BY p.rating DESC, p.wins DESC, p.created_at ASC LIMIT :limit`)
    .all({ state: state.slug, terms: ctx.config.terms.version, limit: Math.min(limit, 100000) })
    .map((row, index) => ({ ...publicProfile(row), position: index + 1, rating: Math.round(row.rating), wins: row.wins, duels: row.wins + row.losses }))
  const total = db.prepare('SELECT COUNT(*) AS n FROM votes WHERE state = ?').get(state.slug).n
  return { rows, total, limit, profileCount, prices: ctx.config.prices, daily: daily(ctx, state), angel: null }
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
  return ctx.db.prepare(`SELECT p.id, p.instagram, p.photo_id, COUNT(*) AS dayWins FROM votes v
    JOIN profiles p ON p.id = v.winner
    WHERE v.state = :state AND v.created_at >= :start AND v.created_at < :end AND ${ELIGIBLE}
    GROUP BY p.id ORDER BY dayWins DESC, p.rating DESC LIMIT :size`)
    .all({ state: state.slug, start: times.start, end: times.finalStart, terms: ctx.config.terms.version, size })
}

export function currentFinal(ctx, state, now = ctx.now()) {
  const day = localDay(now, state.timezone)
  const times = dayTimes(ctx, state, day)
  if (now >= times.finalStart && now < times.finalEnd) return { day, phase: 'top10', closesAt: times.finalEnd, size: ctx.config.schedule.finalists }
  if (now >= times.prizeStart && now < times.prizeEnd) return { day, phase: 'top20', closesAt: times.prizeEnd, size: ctx.config.schedule.prizeFinalists }
  return null
}

export function daily(ctx, state) {
  const now = ctx.now()
  settle(ctx, state)
  const day = localDay(now, state.timezone)
  const times = dayTimes(ctx, state, day)
  const live = currentFinal(ctx, state, now)
  let closesAt
  let final
  if (now < times.finalStart) {
    closesAt = times.finalStart
    final = { open: false, prize: false, opensAt: times.finalStart, closesAt: times.finalEnd, finalists: [] }
  } else if (now >= times.prizeEnd) {
    const next = dayTimes(ctx, state, addDays(day, 1))
    closesAt = next.finalStart
    final = { open: false, prize: false, opensAt: next.finalStart, closesAt: next.finalEnd, finalists: [] }
  } else {
    const prize = live?.phase === 'top20' || now >= times.finalEnd
    closesAt = prize ? times.prizeEnd : times.finalEnd
    final = {
      open: Boolean(live), prize, opensAt: prize ? times.prizeStart : times.finalStart, closesAt,
      finalists: live ? finalists(ctx, state, day, live.size).map(publicProfile) : []
    }
  }
  const prizeDay = now < times.prizeEnd ? day : addDays(day, 1)
  const prizeTimes = dayTimes(ctx, state, prizeDay)
  const prize = {
    day: prizeDay, open: now >= prizeTimes.prizeStart && now < prizeTimes.prizeEnd,
    opensAt: prizeTimes.prizeStart, closesAt: prizeTimes.prizeEnd, amountCents: state.prizeCents
  }
  return { now, closesAt, final, prize, champions: champions(ctx, state) }
}

function tally(ctx, state, day, phase) {
  return ctx.db.prepare(`SELECT winner, COUNT(*) AS n FROM final_votes WHERE state = ? AND day = ? AND phase = ?
    GROUP BY winner ORDER BY n DESC, MIN(created_at) ASC LIMIT 1`).get(state.slug, day, phase)
}

/** Fecha os dias cujo prêmio já terminou (campeã do Top 10 e vencedora do Top 20). Idempotente. */
export function settle(ctx, state) {
  const now = ctx.now()
  const today = localDay(now, state.timezone)
  const insert = ctx.db.prepare(`INSERT OR IGNORE INTO daily_results (state, day, champion_id, champion_wins, prize_winner_id, prize_wins, prize_cents, settled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const known = new Set(ctx.db.prepare('SELECT day FROM daily_results WHERE state = ? AND day >= ?').all(state.slug, addDays(today, -14)).map(row => row.day))
  for (let back = 14; back >= 0; back--) {
    const day = addDays(today, -back)
    if (known.has(day) || now < dayTimes(ctx, state, day).prizeEnd) continue
    const top = tally(ctx, state, day, 'top10')
    const fallback = top ? null : finalists(ctx, state, day, 1)[0]
    const prize = tally(ctx, state, day, 'top20')
    insert.run(state.slug, day, top?.winner || fallback?.id || null, top?.n || fallback?.dayWins || null,
      prize?.winner || null, prize?.n || null, prize ? state.prizeCents : null, now)
  }
}

export function champions(ctx, state) {
  return ctx.db.prepare(`SELECT r.day, r.champion_wins AS wins, p.instagram, p.photo_id, p.status, p.adult, p.terms_version
    FROM daily_results r LEFT JOIN profiles p ON p.id = r.champion_id
    WHERE r.state = ? AND r.champion_id IS NOT NULL ORDER BY r.day DESC LIMIT 14`).all(state.slug)
    .map(row => row.status === 'approved' && row.adult && row.photo_id && row.terms_version === ctx.config.terms.version
      ? { day: row.day, instagram: row.instagram, photo: '/media/' + row.photo_id, wins: row.wins || 0 }
      : { day: row.day })
}

export function finalPair(ctx, state, visitor, previous) {
  const live = currentFinal(ctx, state)
  if (!live) throw new HttpError(409, 'A final não está aberta agora.')
  const list = finalists(ctx, state, live.day, live.size)
  if (list.length < 2) throw new HttpError(409, 'Ainda não há finalistas suficientes.')
  let kept = previous?.winner && list.find(profile => profile.id === previous.winner)
  const streak = kept ? previous.streak + 1 : 0
  const first = kept || list[Math.floor(Math.random() * list.length)]
  const pool = list.filter(profile => profile.id !== first.id && profile.id !== previous?.loser)
  const options = pool.length ? pool : list.filter(profile => profile.id !== first.id)
  const second = options[Math.floor(Math.random() * options.length)]
  const token = id(16)
  ctx.db.prepare('INSERT INTO final_tokens (token, state, day, phase, visitor, a, b, streak, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(token, state.slug, live.day, live.phase, visitor, first.id, second.id, streak, ctx.now())
  return { token, a: publicProfile(first), b: publicProfile(second), streak }
}

export function finalVote(ctx, state, visitor, token, winner) {
  const { db } = ctx
  const row = db.prepare('SELECT * FROM final_tokens WHERE token = ? AND visitor = ? AND state = ?').get(String(token || ''), visitor, state.slug)
  const live = currentFinal(ctx, state)
  if (!row || !live || row.day !== live.day || row.phase !== live.phase) throw new HttpError(409, 'Este confronto expirou.')
  if (row.used) throw new HttpError(409, 'Voto já registrado.')
  if (winner !== row.a && winner !== row.b) throw new HttpError(400, 'Escolha uma das duas.')
  const loser = winner === row.a ? row.b : row.a
  db.tx(() => {
    db.prepare('UPDATE final_tokens SET used = 1 WHERE token = ?').run(row.token)
    db.prepare('INSERT INTO final_votes (state, day, phase, visitor, winner, loser, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(state.slug, row.day, row.phase, visitor, winner, loser, ctx.now())
  })
  return finalPair(ctx, state, visitor, { winner, loser, streak: row.streak })
}

// ---------- reações ao prêmio ----------

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|⃣)+$/u
export function reactions(ctx, state, visitor) {
  const day = daily(ctx, state).prize.day
  const items = ctx.db.prepare('SELECT emoji, COUNT(*) AS count FROM reactions WHERE state = ? AND day = ? GROUP BY emoji ORDER BY count DESC, MIN(created_at) LIMIT 8').all(state.slug, day)
  const mine = ctx.db.prepare('SELECT emoji FROM reactions WHERE state = ? AND day = ? AND visitor = ?').get(state.slug, day, visitor)?.emoji || null
  return { items: items.map(item => ({ emoji: item.emoji, count: item.count })), mine }
}

export function react(ctx, state, visitor, emoji) {
  const day = daily(ctx, state).prize.day
  const value = String(emoji || '').trim()
  if (!value) {
    ctx.db.prepare('DELETE FROM reactions WHERE state = ? AND day = ? AND visitor = ?').run(state.slug, day, visitor)
  } else {
    if (value.length > 16 || !EMOJI.test(value) || !/\p{Extended_Pictographic}/u.test(value)) throw new HttpError(400, 'Use um emoji.')
    ctx.db.prepare(`INSERT INTO reactions (state, day, visitor, emoji, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (state, day, visitor) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`).run(state.slug, day, visitor, value, ctx.now())
  }
  return reactions(ctx, state, visitor)
}

export { localDay }
