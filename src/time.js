// Horários sempre no fuso IANA da UF (AC, AM, RO, RR, MT, MS têm fuso diferente de Brasília).
const formatters = new Map()
function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }))
  }
  return formatters.get(timeZone)
}

export function partsInZone(ms, timeZone) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(ms).map(part => [part.type, part.value]))
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second }
}

function offsetAt(ms, timeZone) {
  const p = partsInZone(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** Converte data/hora "de parede" no fuso para epoch ms. */
export function zonedToUtc(day, hhmm, timeZone) {
  const [year, month, date] = day.split('-').map(Number)
  const [hour, minute] = hhmm.split(':').map(Number)
  const guess = Date.UTC(year, month - 1, date, hour, minute)
  let result = guess - offsetAt(guess, timeZone)
  const second = offsetAt(result, timeZone)
  if (guess - second !== result) result = guess - second
  return result
}

export function localDay(ms, timeZone) {
  const p = partsInZone(ms, timeZone)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

export function addDays(day, amount) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + amount)).toISOString().slice(0, 10)
}
