import { estimateWords } from './lrc'
import type { Line, Lyrics, Track } from './types'

/**
 * Original placeholder song used for previews and when no player is running.
 * Written for this app — not taken from any real song.
 */
const SCRIPT: [number, string][] = [
  [2.0, ''],
  [6.0, 'Streetlights hum a quiet tune'],
  [9.6, 'I keep your number on the moon'],
  [13.2, 'Every window glowing late'],
  [16.6, 'Tells me something worth the wait'],
  [20.4, ''],
  [23.0, 'So turn it up, turn it up'],
  [26.0, 'Let the bassline fill the cup'],
  [29.2, 'We were never meant to sleep'],
  [32.4, 'Midnight is a promise we keep'],
  [36.0, ''],
  [38.6, 'Paper planes across the room'],
  [42.0, 'Painting colours on the gloom'],
  [45.4, 'Hold the chorus, hold it tight'],
  [48.8, 'We are only here tonight'],
  [52.4, 'So turn it up, turn it up'],
  [55.4, 'Let the bassline fill the cup'],
  [58.6, 'We were never meant to sleep'],
  [61.8, 'Midnight is a promise we keep'],
  [66.0, ''],
]

export const DEMO_DURATION = 70_000

export const demoTrack: Track = {
  id: 'demo',
  title: 'Neon Hours',
  artist: 'Demo track',
  album: 'Lyric Room',
  artUrl: null,
  durationMs: DEMO_DURATION,
}

/**
 * The demo plays this real song: only its metadata lives here. Its synced lyrics are fetched
 * from LRCLIB at runtime, exactly like a song playing in Spotify. If that lookup fails
 * (offline, or no synced lyrics), the demo falls back to the original "Neon Hours" above.
 */
export const SAMPLE_ID = 'sample'
export const sampleTrack: Track = {
  id: SAMPLE_ID,
  title: 'Secondhand (feat. Rema)',
  artist: 'Don Toliver',
  album: 'OCTANE',
  artUrl: null,
  durationMs: 229_392,
}

export const demoLyrics: Lyrics = {
  synced: true,
  wordLevel: false,
  source: 'demo',
  lines: SCRIPT.map(([sec, text], i): Line => {
    const start = sec * 1000
    const end = (SCRIPT[i + 1]?.[0] ?? DEMO_DURATION / 1000) * 1000
    return text
      ? { text, start, end, words: estimateWords(text, start, end) }
      : { text: '', start, end, words: [], gap: true }
  }),
}
