import { useEffect, useMemo, useState } from 'react'
import { demoLyrics, demoTrack } from './demo'
import { parseLrc, plainLyrics } from './lrc'
import type { Lyrics, Track } from './types'

/**
 * Lyrics come from LRCLIB (https://lrclib.net), a free, open lyrics database.
 * Only the track title, artist, album and duration are sent.
 */
const API = 'https://lrclib.net/api'

type LrclibRecord = {
  id: number
  trackName: string
  artistName: string
  duration: number
  instrumental: boolean
  plainLyrics: string | null
  syncedLyrics: string | null
}

/** One upload of the song on LRCLIB. Uploads of the same song are often timed differently. */
export type LyricsVersion = { id: number; lyrics: Lyrics }

export type LyricsResult =
  | { status: 'loading' }
  /** versions: every usable upload, best first (empty for bundled lyrics). picked: index of the one shown. */
  | { status: 'ok'; lyrics: Lyrics; versions: LyricsVersion[]; picked: number }
  | { status: 'instrumental' }
  | { status: 'missing' }
  | { status: 'error'; message: string }

const cache = new Map<string, LyricsResult>()

const hasText = (r: LrclibRecord) => Boolean(r.syncedLyrics?.trim() || r.plainLyrics?.trim())
const hasLyrics = (r: LrclibRecord) => !r.instrumental && hasText(r)

const toLyrics = (r: LrclibRecord, durationMs: number): Lyrics =>
  r.syncedLyrics?.trim() ? parseLrc(r.syncedLyrics, durationMs) : plainLyrics(r.plainLyrics ?? '')

/** At most this many uploads are offered, so "Try another version" stays a short loop. */
const MAX_VERSIONS = 8

async function getJson<T>(url: string, signal: AbortSignal, timeoutMs = 10_000): Promise<T | null> {
  // Give up after 10s so a dropped connection doesn't leave lyrics "loading" forever.
  const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) })
  // 404 = not in the database; 400 = query LRCLIB can't use (e.g. empty artist). Both mean "no lyrics", not an outage.
  if (res.status === 404 || res.status === 400) return null
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`)
  return (await res.json()) as T
}

/**
 * Players often report "Artist A, Artist B". LRCLIB may index the song under any of them
 * (a Bollywood song can be filed under the composer or the singer), so each one gets a try.
 */
const artistsOf = (a: string) => [
  ...new Set(
    a
      // "&" and "/" only with spaces around them, so "AC/DC" stays one name.
      .split(/,|\s&\s|\s\/\s| feat\.? | ft\.? /i)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
]

/** Strip suffixes like " - Remastered 2011", " (feat. X)" or ' (From "Film")' that rarely match the database. */
const cleanTitle = (t: string) =>
  t
    .replace(/\s+-\s+(.*(remaster|version|edit|mix|live|mono|stereo).*)$/i, '')
    .replace(/\s*\((feat|ft|with)\.?[^)]*\)/i, '')
    .replace(/\s*[-(]\s*from\s+["\u201C][^"\u201D]*["\u201D]\s*\)?/i, '')
    .trim()

/** At most this many artists are tried, so a long credit list can't fire a burst of requests. */
const MAX_ARTISTS = 3

/**
 * Finds every usable LRCLIB upload of the song and ranks them, best first. Popular songs often
 * have several synced uploads, timed to different cuts (radio edit, video intro, album), so the
 * one closest to Spotify's length is the best bet, and the rest stay one click away.
 */
export async function lookup(track: Track, signal: AbortSignal): Promise<LyricsResult> {
  const secs = track.durationMs / 1000
  // Some uploads wrongly mark a sung song as instrumental (often under the composer's name).
  // Only believe "instrumental" when no other upload of the same song has lyrics.
  let instrumental = false
  // The first request's failure is the lookup's failure (offline, outage). Extra requests
  // failing later must not throw away what was already found.
  let failure: unknown = null
  const extra = async <T,>(url: string, timeoutMs?: number): Promise<T | null> => {
    try {
      return await getJson<T>(url, signal, timeoutMs)
    } catch (err) {
      if (signal.aborted) throw err
      failure ??= err
      return null
    }
  }

  const artists = artistsOf(track.artist).slice(0, MAX_ARTISTS)
  const want = cleanTitle(track.title).toLowerCase()
  const credited = new Set(artists.map((a) => a.toLowerCase()))
  const sameTitle = (r: LrclibRecord) => cleanTitle(r.trackName).toLowerCase() === want
  const sameSong = (r: LrclibRecord) => sameTitle(r) && artistsOf(r.artistName).some((a) => credited.has(a.toLowerCase()))

  // 1. Exact matches: LRCLIB's own pick for this title, artist, album and length.
  const exact: LrclibRecord[] = []
  const attempts = [{ t: track.title, a: track.artist }, ...artists.map((a) => ({ t: cleanTitle(track.title), a }))]
  const tried = new Set<string>()
  for (const { t, a } of attempts) {
    const id = t + '\u001f' + a
    if (tried.has(id)) continue
    const first = tried.size === 0
    tried.add(id)
    const q = new URLSearchParams({ track_name: t, artist_name: a })
    if (track.album) q.set('album_name', track.album)
    if (secs > 0) q.set('duration', String(Math.round(secs)))
    // Extra attempts only ask LRCLIB's own database, not the outside sources it checks on a miss.
    const rec = first
      ? await getJson<LrclibRecord>(API + '/get?' + q, signal)
      : await extra<LrclibRecord>(API + '/get-cached?' + q)
    if (!rec) continue
    if (rec.instrumental) instrumental = true
    else if (hasText(rec)) {
      exact.push(rec)
      // Found one with timings: the searches below supply the other uploads.
      if (rec.syncedLyrics?.trim()) break
    }
  }

  // 2. Every other upload, per credited artist, then free text ("title artist") for odd splits.
  // With a timed exact match already in hand these only add alternatives, so they get a short
  // deadline: a slow search must not hold back lyrics that are ready to show.
  const haveSynced = exact.some((r) => r.syncedLyrics?.trim())
  const found = await Promise.all(
    artists.map((a) =>
      extra<LrclibRecord[]>(
        API + '/search?' + new URLSearchParams({ track_name: cleanTitle(track.title), artist_name: a }),
        haveSynced ? 3000 : undefined,
      ),
    ),
  )
  const list = found.flatMap((r) => r ?? [])
  if (!exact.length && !list.some(hasLyrics)) {
    const q2 = new URLSearchParams({ q: cleanTitle(track.title) + ' ' + (artists[0] ?? '') })
    list.push(...((await extra<LrclibRecord[]>(API + '/search?' + q2)) ?? []))
  }

  // Popular songs have many uploads with slightly different lengths (radio edit, single, album...).
  // Only uploads within 20s of Spotify's length are considered.
  const diff = (r: LrclibRecord) => (secs > 0 && r.duration ? Math.abs(r.duration - secs) : 0)
  const near = list.filter((r) => diff(r) <= 20)
  if (near.some((r) => r.instrumental && (exact.length === 0 || sameSong(r)))) instrumental = true
  // Once an upload says "instrumental", only lyrics for the very same song (same title and a
  // credited artist) can overrule it, so a real instrumental never borrows another song's words.
  // With an exact match in hand, alternatives must be the very same song too.
  const strict = instrumental || exact.length > 0
  let others = near.filter((r) => hasLyrics(r) && (!strict || sameSong(r)))
  // When some uploads carry this very title, uploads of other titles are different songs, not versions.
  if (others.some(sameTitle)) others = others.filter(sameTitle)
  const pool = [...exact, ...others]

  // One entry per upload, and per distinct set of timings (re-uploads are often identical).
  const seen = new Set<string>()
  const ranked: { r: LrclibRecord; lyrics: Lyrics; score: number[] }[] = []
  for (const r of pool) {
    const text = (r.syncedLyrics?.trim() || r.plainLyrics?.trim()) ?? ''
    if (seen.has('id:' + r.id) || seen.has(text)) continue
    seen.add('id:' + r.id)
    seen.add(text)
    const lyrics = toLyrics(r, track.durationMs)
    const lastStart = lyrics.synced ? Math.max(0, ...lyrics.lines.filter((l) => !l.gap).map((l) => l.start)) : 0
    // A line that starts after the song has ended means it was timed to a longer cut.
    const overruns = lyrics.synced && track.durationMs > 0 && lastStart > track.durationMs
    ranked.push({
      r,
      lyrics,
      // Lower is better: synced first, timed within the song, same title, closest length (in 2s
      // steps, so near-equal lengths tie), then LRCLIB's own pick.
      score: [lyrics.synced ? 0 : 1, overruns ? 1 : 0, sameTitle(r) ? 0 : 1, Math.round(diff(r) / 2), exact.includes(r) ? 0 : 1],
    })
  }
  ranked.sort((a, b) => {
    for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i]
    return 0
  })
  // Plain (untimed) text is only worth offering when nothing is synced.
  const anySynced = ranked.some((x) => x.lyrics.synced)
  const versions = ranked
    .filter((x) => !anySynced || x.lyrics.synced)
    .slice(0, anySynced ? MAX_VERSIONS : 1)
    .map((x) => ({ id: x.r.id, lyrics: x.lyrics }))

  if (versions.length) return { status: 'ok', lyrics: versions[0].lyrics, versions, picked: 0 }
  if (instrumental) return { status: 'instrumental' }
  if (failure) throw failure
  return { status: 'missing' }
}

/** Ads and podcasts-without-artist have nothing to look up, and fuzzy search would match a random song. */
const unlookupable = (t: Track) =>
  !t.artist.trim() || /^(advertisement|spotify)$/i.test(t.title.trim())

const RETRY_MS = [3000, 10000]

/** pickId: the LRCLIB upload chosen for this song with "Try another version" (null = best match). */
export function useLyrics(track: Track, pickId: number | null = null): LyricsResult {
  // Only the built-in fallback song has bundled lyrics; the demo's sample song is looked up like any other.
  const isDemo = track.id === demoTrack.id
  const key = `${track.title}\u001f${track.artist}\u001f${Math.round(track.durationMs / 1000)}`
  const [result, setResult] = useState<{ key: string; value: LyricsResult }>({ key: '', value: { status: 'loading' } })

  const [attempt, setAttempt] = useState(0)
  useEffect(() => setAttempt(0), [key])

  useEffect(() => {
    if (isDemo) return
    if (unlookupable(track)) {
      setResult({ key, value: { status: 'missing' } })
      return
    }
    // Duration 0 = player still switching tracks; wait for real metadata.
    if (track.durationMs <= 0) return
    const hit = cache.get(key)
    if (hit) {
      setResult({ key, value: hit })
      return
    }
    const ctrl = new AbortController()
    lookup(track, ctrl.signal)
      .then((value) => {
        cache.set(key, value)
        setResult({ key, value })
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        // Errors are not cached; retry a couple of times before showing the error.
        const wait = RETRY_MS[attempt]
        if (wait !== undefined) {
          retry = window.setTimeout(() => setAttempt((a) => a + 1), wait)
          return
        }
        setResult({ key, value: { status: 'error', message: err instanceof Error ? err.message : 'Lookup failed' } })
      })
    let retry = 0
    return () => {
      ctrl.abort()
      clearTimeout(retry)
    }
    // track fields are captured by key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isDemo, attempt])

  const value: LyricsResult = isDemo
    ? DEMO_RESULT
    : result.key === key
      ? result.value
      : LOADING
  return useMemo(() => {
    if (value.status !== 'ok' || pickId === null) return value
    const i = value.versions.findIndex((v) => v.id === pickId)
    // An upload that's gone from the results (deleted on LRCLIB) falls back to the best match.
    return i <= 0 ? value : { ...value, lyrics: value.versions[i].lyrics, picked: i }
  }, [value, pickId])
}

const DEMO_RESULT: LyricsResult = { status: 'ok', lyrics: demoLyrics, versions: [], picked: 0 }
const LOADING: LyricsResult = { status: 'loading' }
