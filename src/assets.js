// Recursos gerados por código: fotos placeholder (SVG abstrato, sem pessoas reais) e trilha do duelo (WAV sintetizado).

const palettes = [
  ['#ff9ec7', '#7a2350', '#ffe4ed'], ['#c9a7ff', '#40205e', '#f6ecff'], ['#ffb59e', '#6e2a2a', '#fff0e8'],
  ['#9ee8ff', '#1f4660', '#e9fbff'], ['#ffe08a', '#6a4a12', '#fff8e1'], ['#a8f0c6', '#1d5a3c', '#ecfff4'],
  ['#ff8fa3', '#5c1630', '#ffe9ee'], ['#b5b9ff', '#262a6e', '#eef0ff']
]

/** Imagem dos perfis de demonstração: sempre com as marcas "DEMONSTRAÇÃO" e "FOTO ILUSTRATIVA". */
export function placeholderSvg(seed, label) {
  let hash = 0
  for (const char of String(seed)) hash = (hash * 31 + char.codePointAt(0)) >>> 0
  const [light, dark, pale] = palettes[hash % palettes.length]
  const tilt = (hash % 40) - 20
  const safe = String(label).replace(/[^a-z0-9._@ ]/gi, '').slice(0, 24)
  // silhueta estilizada de manequim (formas geométricas), claramente ilustração
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600" viewBox="0 0 480 600">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
<radialGradient id="r" cx=".5" cy=".3" r=".6"><stop offset="0" stop-color="${pale}" stop-opacity=".8"/><stop offset="1" stop-color="${pale}" stop-opacity="0"/></radialGradient></defs>
<rect width="480" height="600" fill="url(#g)"/><rect width="480" height="600" fill="url(#r)"/>
<g transform="rotate(${tilt} 240 330)" fill="${pale}" fill-opacity=".92">
<circle cx="240" cy="150" r="52"/>
<path d="M240 205 C180 215 165 260 170 330 L150 470 L330 470 L310 330 C315 260 300 215 240 205 Z"/>
<path d="M150 470 L120 590 L360 590 L330 470 Z" fill-opacity=".7"/>
</g>
<text x="240" y="505" text-anchor="middle" font-family="Georgia,serif" font-size="30" font-weight="700" fill="${dark}">${safe}</text>
<rect x="0" y="62" width="480" height="58" fill="#1b0b1a" fill-opacity=".82"/>
<text x="240" y="102" text-anchor="middle" font-family="system-ui,sans-serif" font-size="30" font-weight="800" letter-spacing="5" fill="#ffffff">DEMONSTRAÇÃO</text>
<text x="240" y="44" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="700" letter-spacing="4" fill="${dark}" fill-opacity=".9">FOTO ILUSTRATIVA</text>
<text x="240" y="535" text-anchor="middle" font-family="system-ui,sans-serif" font-size="15" font-weight="600" letter-spacing="1" fill="${dark}" fill-opacity=".85">Imagem gerada · não é uma pessoa real</text>
</svg>`
}

let cachedWav
export function soundtrackWav() {
  if (cachedWav) return cachedWav
  const rate = 22050
  const bpm = 118
  const beat = 60 / bpm
  const bars = 4
  const seconds = beat * 4 * bars
  const length = Math.floor(rate * seconds)
  const samples = new Float32Array(length)
  const bass = [55, 55, 65.41, 49]
  const lead = [440, 523.25, 587.33, 659.25, 587.33, 523.25, 493.88, 523.25]
  let noise = 12345
  for (let index = 0; index < length; index++) {
    const t = index / rate
    const beatPos = t / beat
    const inBeat = beatPos % 1
    const bar = Math.floor(beatPos / 4) % bars
    // bumbo
    const kick = Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-inBeat * 30)) * inBeat * beat) * Math.exp(-inBeat * 9) * 0.55
    // chimbal no contratempo
    noise = (noise * 1103515245 + 12345) & 0x7fffffff
    const offBeat = (beatPos + 0.5) % 1
    const hat = ((noise / 0x7fffffff) * 2 - 1) * Math.exp(-offBeat * 40) * 0.12
    // baixo
    const bassFreq = bass[bar]
    const bassWave = (((t * bassFreq) % 1) < 0.5 ? 1 : -1) * 0.12 * (0.6 + 0.4 * Math.exp(-inBeat * 4))
    // arpejo
    const step = Math.floor(beatPos * 2) % lead.length
    const stepPos = (beatPos * 2) % 1
    const arp = Math.sin(2 * Math.PI * lead[step] * t) * Math.exp(-stepPos * 6) * 0.1
    samples[index] = Math.max(-1, Math.min(1, kick + hat + bassWave + arp))
  }
  const buffer = Buffer.alloc(44 + length * 2)
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + length * 2, 4); buffer.write('WAVE', 8)
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36); buffer.writeUInt32LE(length * 2, 40)
  for (let index = 0; index < length; index++) buffer.writeInt16LE(Math.round(samples[index] * 32767), 44 + index * 2)
  cachedWav = buffer
  return buffer
}
