import type { Line, Lyrics, Word } from './types'

const LINE_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g

function toMs(m: string, s: string, frac?: string): number {
  const f = frac ? Number(frac.padEnd(3, '0').slice(0, 3)) : 0
  return Number(m) * 60_000 + Number(s) * 1000 + f
}

/** Per-word duration estimate when we only know line timings. */
const MS_PER_WEIGHT = 75
const MAX_LINE_MS = 9000

function weight(word: string) {
  // Longer words take longer to sing; punctuation adds a small pause.
  return Math.max(2, word.replace(/[^\p{L}\p{N}']/gu, '').length) + (/[,.!?;:]$/.test(word) ? 2 : 0)
}

/** Spread a line's words across [start, end) proportional to word length. */
export function estimateWords(text: string, start: number, end: number): Word[] {
  const parts = text.split(/\s+/).filter(Boolean)
  if (!parts.length) return []
  const weights = parts.map(weight)
  const total = weights.reduce((a, b) => a + b, 0)
  // Sung span: natural pace, but never longer than the slot to the next line.
  const span = Math.min(end - start, Math.max(600, total * MS_PER_WEIGHT))
  let cursor = start
  return parts.map((text, i) => {
    const dur = (weights[i] / total) * span
    const w = { text, start: Math.round(cursor), end: Math.round(cursor + dur) }
    cursor += dur
    return w
  })
}

/** Parses LRC, including "enhanced" LRC with <mm:ss.xx> word tags. */
export function parseLrc(lrc: string, durationMs?: number): Lyrics {
  // 0 means "unknown" (track switching, ads); never let it cut lines short.
  const trackEnd = durationMs && durationMs > 0 ? durationMs : undefined
  type Raw = { start: number; body: string }
  const raws: Raw[] = []
  for (const rawLine of lrc.split(/\r?\n/)) {
    const tags = [...rawLine.matchAll(LINE_TAG)]
    if (!tags.length) continue
    const body = rawLine.replace(LINE_TAG, '').trim()
    for (const t of tags) raws.push({ start: toMs(t[1], t[2], t[3]), body })
  }
  raws.sort((a, b) => a.start - b.start)

  let wordLevel = false
  const lines: Line[] = raws.map((r, i) => {
    const nextStart = raws[i + 1]?.start ?? trackEnd ?? r.start + 5000
    // Always give a line at least a moment, even if the reported duration is shorter than the lyrics.
    const end = Math.max(r.start + 500, Math.min(nextStart, r.start + MAX_LINE_MS))
    if (WORD_TAG.test(r.body)) {
      WORD_TAG.lastIndex = 0
      wordLevel = true
      const words: Word[] = []
      const segs = r.body.split(WORD_TAG)
      // split with 3 capture groups -> [text, m, s, f, text, m, s, f, text...]
      // Text before the first <mm:ss> tag starts with the line itself.
      let pendingStart: number | null = r.start
      for (let k = 0; k < segs.length; k += 4) {
        const txt = segs[k]?.trim()
        if (txt && pendingStart !== null) {
          for (const piece of txt.split(/\s+/)) words.push({ text: piece, start: pendingStart, end: pendingStart })
        }
        if (segs[k + 1] !== undefined) pendingStart = toMs(segs[k + 1], segs[k + 2], segs[k + 3])
      }
      for (let w = 0; w < words.length; w++) words[w].end = words[w + 1]?.start ?? end
      const text = words.map((w) => w.text).join(' ')
      return { text, start: r.start, end, words, gap: !text }
    }
    const text = r.body
    const gap = !text || /^[♪♫\s]+$/.test(text)
    return { text: gap ? '' : text, start: r.start, end, words: gap ? [] : estimateWords(text, r.start, end), gap }
  })

  return { lines, synced: true, wordLevel, source: 'lrclib' }
}

/** Plain (unsynced) lyrics: lines without usable times. */
export function plainLyrics(text: string): Lyrics {
  const lines: Line[] = text
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ text: t, start: 0, end: 0, words: t.split(/\s+/).map((w) => ({ text: w, start: 0, end: 0 })) }))
  return { lines, synced: false, wordLevel: false, source: 'lrclib' }
}
