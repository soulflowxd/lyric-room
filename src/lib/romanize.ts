import { useEffect, useState } from 'react'
import { estimateWords } from './lrc'
import type { Line, Lyrics } from './types'

/**
 * Romanization: lyrics in other scripts shown in English (Latin) letters, all on this computer.
 * - Japanese: kuroshiro + the kuromoji dictionary, loaded only when a Japanese song plays.
 * - Chinese: pinyin-pro.
 * - Korean: hangul-romanization (Revised Romanization, with its sound-change rules).
 * - Indian scripts (Hindi, Punjabi, Bengali, Tamil…): Sanscript.
 * - Everything else (Korean, Cyrillic, Greek, Arabic, Hebrew, Thai…): any-ascii.
 * Only runs of non-Latin characters change, so English or Spanish words in a line stay as written.
 * Output is plain ASCII letters (no macrons or dots), which every bundled font can draw.
 */

/** A run of letters from a non-Latin script (punctuation, digits and accents are left alone). */
const FOREIGN_RUN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]+/gu
const FOREIGN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HAN = /\p{Script=Han}/u
const HANGUL = /\p{Script=Hangul}/u

/** Indian scripts Sanscript reads, and whether a word's final inherent "a" is silent (Hindi-style). */
const INDIC: { test: RegExp; scheme: string; dropFinalA: boolean }[] = [
  { test: /\p{Script=Devanagari}/u, scheme: 'devanagari', dropFinalA: true },
  { test: /\p{Script=Gurmukhi}/u, scheme: 'gurmukhi', dropFinalA: true },
  { test: /\p{Script=Bengali}/u, scheme: 'bengali', dropFinalA: true },
  { test: /\p{Script=Gujarati}/u, scheme: 'gujarati', dropFinalA: true },
  { test: /\p{Script=Oriya}/u, scheme: 'oriya', dropFinalA: false },
  { test: /\p{Script=Tamil}/u, scheme: 'tamil', dropFinalA: false },
  { test: /\p{Script=Telugu}/u, scheme: 'telugu', dropFinalA: false },
  { test: /\p{Script=Kannada}/u, scheme: 'kannada', dropFinalA: false },
  { test: /\p{Script=Malayalam}/u, scheme: 'malayalam', dropFinalA: false },
]

/** True when some line has letters that romanizing would change. */
export function hasForeignScript(lyrics: Lyrics): boolean {
  return lyrics.lines.some((l) => FOREIGN.test(l.text))
}

/** Accents off: "duniyā" → "duniya", "kyō" handled before this (see longVowels). */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '')

/** Hepburn long vowels the way lyric sites write them: "kyō" → "kyou", "tōkyō" → "toukyou". */
const longVowels = (s: string) =>
  s.replace(/ā/g, 'aa').replace(/ī/g, 'ii').replace(/ū/g, 'uu').replace(/ē/g, 'ee').replace(/ō/g, 'ou')
    .replace(/Ā/g, 'Aa').replace(/Ī/g, 'Ii').replace(/Ū/g, 'Uu').replace(/Ē/g, 'Ee').replace(/Ō/g, 'Ou')

type Convert = (text: string) => Promise<string>

/** Dictionary folder emitted from the kuromoji package by the build (see vite.config.ts). */
const DICT_PATH = '/kuromoji-dict/'
let japanese: Promise<Convert> | null = null

function loadJapanese(): Promise<Convert> {
  japanese ??= (async () => {
    const [{ default: Kuroshiro }, { default: KuromojiAnalyzer }, { default: Loader }] = await Promise.all([
      import('kuroshiro'),
      import('kuroshiro-analyzer-kuromoji'),
      import('kuromoji/src/loader/BrowserDictionaryLoader.js'),
    ])
    // kuromoji always gunzips what it downloads, but a server may already have decoded the
    // .gz (Content-Encoding: gzip). Unzip only when the bytes are still gzip.
    Loader.prototype.loadArrayBuffer = (url: string, done: (err: unknown, buf: ArrayBuffer | null) => void) => {
      fetch(url)
        .then(async (res) => {
          if (!res.ok) throw new Error(`${res.status} ${url}`)
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.buffer
          const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
          return new Response(stream).arrayBuffer()
        })
        .then((buf) => done(null, buf), (err: unknown) => done(err, null))
    }
    const k = new Kuroshiro()
    await k.init(new KuromojiAnalyzer({ dictPath: DICT_PATH }))
    return async (text: string) => longVowels(await k.convert(text, { to: 'romaji', mode: 'spaced', romajiSystem: 'hepburn' }))
  })().catch((err: unknown) => {
    // Let a later song try again.
    japanese = null
    throw err
  })
  return japanese
}

let chinese: Promise<Convert> | null = null
function loadChinese(): Promise<Convert> {
  chinese ??= import('pinyin-pro').then(({ pinyin }) => async (text: string) =>
    text.replace(/\p{Script=Han}+/gu, (run) => ` ${pinyin(run, { toneType: 'none', type: 'array' }).join(' ')} `),
  )
  return chinese
}

/** Spaces tidied after runs were swapped out. */
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/\s+([,.!?;:)\]」』])/g, '$1').trim()

async function converterFor(lyrics: Lyrics): Promise<Convert> {
  const all = lyrics.lines.map((l) => l.text).join('\n')
  // Loaded on first use, so songs in Latin script never pay for the tables.
  const [{ default: anyAscii }, korean, sanscript, main] = await Promise.all([
    import('any-ascii'),
    HANGUL.test(all) ? import('hangul-romanization') : null,
    INDIC.some((s) => s.test.test(all)) ? import('@indic-transliteration/sanscript') : null,
    // Kana anywhere means the Han characters are Japanese kanji, not Chinese.
    KANA.test(all) ? loadJapanese() : HAN.test(all) ? loadChinese() : null,
  ])

  const word = (run: string): string => {
    if (korean && HANGUL.test(run)) return korean.convert(run)
    const indic = sanscript && INDIC.find((s) => s.test.test(run))
    if (indic) {
      let out = plain(sanscript.default.t(run, indic.scheme, 'iast'))
      // Hindi drops a word's final inherent vowel: "प्यार" is "pyar", not "pyara".
      if (indic.dropFinalA && /\p{L}$/u.test(run) && [...run].length > 1) out = out.replace(/a$/, '')
      return out
    }
    const out = plain(anyAscii(run)).replace(/`/g, "'")
    // Scripts without capitals (Korean, Arabic, Thai…) come back in CamelCase: lower them.
    return run.toLowerCase() === run.toUpperCase() ? out.toLowerCase() : out
  }

  return async (text: string) => {
    if (!FOREIGN.test(text)) return text
    const first = main ? await main(text) : text
    return tidy(first.replace(FOREIGN_RUN, (run) => ` ${word(run)} `))
  }
}

async function romanizeLine(line: Line, convert: Convert, wordLevel: boolean): Promise<Line> {
  if (line.gap || !FOREIGN.test(line.text)) return line
  const text = await convert(line.text)
  // Real per-word timings: convert each word and keep its timing. Estimated ones: re-estimate
  // from the new text, the same way the original words were made.
  const words = wordLevel
    ? await Promise.all(line.words.map(async (w) => ({ ...w, text: await convert(w.text) })))
    : estimateWords(text, line.start, line.end)
  return { ...line, text, words }
}

export async function romanize(lyrics: Lyrics): Promise<Lyrics> {
  if (!hasForeignScript(lyrics)) return lyrics
  const convert = await converterFor(lyrics)
  const lines = await Promise.all(lyrics.lines.map((l) => romanizeLine(l, convert, lyrics.wordLevel)))
  return { ...lyrics, lines }
}

const cache = new WeakMap<Lyrics, Promise<Lyrics>>()

/**
 * The lyrics in English letters when `enabled`, else as they are. Shows the original until the
 * romanized version is ready (the Japanese dictionary takes a moment the first time).
 */
export function useRomanized(lyrics: Lyrics | null, enabled: boolean): Lyrics | null {
  const [done, setDone] = useState<{ from: Lyrics; to: Lyrics } | null>(null)
  const wanted = enabled && lyrics !== null && hasForeignScript(lyrics)
  useEffect(() => {
    if (!wanted || !lyrics) return
    let live = true
    let job = cache.get(lyrics)
    if (!job) {
      job = romanize(lyrics)
      cache.set(lyrics, job)
      // A failure isn't cached: the next time this song plays it tries again.
      job.catch(() => cache.delete(lyrics))
    }
    job.then(
      (to) => live && setDone({ from: lyrics, to }),
      (err: unknown) => console.error('romanizing failed', err),
    )
    return () => {
      live = false
    }
  }, [lyrics, wanted])
  if (!wanted || !lyrics) return lyrics
  return done?.from === lyrics ? done.to : lyrics
}
