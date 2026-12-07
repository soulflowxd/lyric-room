import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { RemotePlaying, SpotifyStatus } from './spotify'

/**
 * Spotify's queue for the Queue panel. Rust side: src-tauri/src/spotify_queue.rs.
 *
 * Spotify's Web API can read the queue and add to its end, but can't remove or reorder.
 * "Remove" marks a song; `useQueueSync` (mounted once in App, so it works while the panel is
 * closed) presses Next when that song starts *as the next item of the queue we last saw*.
 * A song the user starts some other way (a playlist, search, another device) is never skipped.
 */

export type QueueItem = { uri: string; id: string; title: string; artist: string; durationMs: number; thumbUrl: string | null }
export type PlaylistInfo = { id: string; name: string; owner: string; total: number | null; thumbUrl: string | null }
export type Page<T> = { items: T[]; next: number | null }
export type QueueRow = QueueItem & { key: string; skipping: boolean; removable: boolean }

export type QueueApi = {
  available: boolean
  reason: string | null
  canAdd: boolean
  canBrowsePlaylists: boolean
  current: QueueItem | null
  rows: QueueRow[]
  /** The first load is in flight. */
  loading: boolean
  /** The queue has never loaded: show this with a Try again button. */
  loadError: string | null
  /** A passing problem (a failed add or skip); clears itself. */
  error: string | null
  refresh: () => void
  add: (item: QueueItem) => Promise<boolean>
  remove: (key: string) => void
  undo: (key: string) => void
  search: (query: string, offset?: number) => Promise<Page<QueueItem>>
  playlists: (offset?: number) => Promise<Page<PlaylistInfo>>
  playlistItems: (id: string, offset?: number) => Promise<Page<QueueItem>>
  thumb: (url: string) => Promise<string | null>
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    return await invoke<T>(cmd, args)
  } catch (err) {
    throw typeof err === 'string' ? err : 'Something went wrong talking to Spotify.'
  }
}

// ---------------------------------------------------------------------------
// Shared state (one copy for App and the panel)

/** A song to skip: the (`ignore`+1)-th copy of `uri` in the queue, counting from the front. */
type Skip = { uri: string; ignore: number }
type Queue = { current: QueueItem | null; items: QueueItem[] }

type Shared = {
  connected: boolean
  canControl: boolean
  needsPremium: boolean
  canReadPlaylists: boolean
  queue: Queue | null
  loadError: string | null
  error: string | null
  skips: Skip[]
}

const initial: Shared = {
  connected: false,
  canControl: false,
  needsPremium: false,
  canReadPlaylists: false,
  queue: null,
  loadError: null,
  error: null,
  skips: [],
}
let shared: Shared = initial
const listeners = new Set<() => void>()
const setShared = (patch: Partial<Shared>) => {
  shared = { ...shared, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

let errorTimer: ReturnType<typeof setTimeout> | undefined
function flash(error: string) {
  clearTimeout(errorTimer)
  setShared({ error })
  errorTimer = setTimeout(() => setShared({ error: null }), 4000)
}

/** Panels currently open; the queue is only kept fresh while one is, or while songs are marked. */
let watchers = 0
const wantsQueue = () => watchers > 0 || shared.skips.length > 0

/** Marks that still point at a copy that's in `items`. */
function keepValid(skips: Skip[], items: QueueItem[]): Skip[] {
  const counts = new Map<string, number>()
  for (const it of items) counts.set(it.uri, (counts.get(it.uri) ?? 0) + 1)
  return skips.filter((k) => (counts.get(k.uri) ?? 0) > k.ignore)
}

let fetchSeq = 0
function fetchQueue() {
  if (!isTauri || !shared.connected) return
  const mine = ++fetchSeq
  call<Queue>('spotify_queue').then(
    (q) => {
      if (mine !== fetchSeq) return
      setShared({ queue: q, loadError: null, skips: keepValid(shared.skips, q.items) })
    },
    (err: string) => {
      if (mine !== fetchSeq) return
      if (shared.queue === null) setShared({ loadError: err })
      else flash(err)
    },
  )
}

let refetchTimer: ReturnType<typeof setTimeout> | undefined
/** Ask again shortly: Spotify takes a moment to show a change. */
function refetchSoon(ms = 800) {
  clearTimeout(refetchTimer)
  refetchTimer = setTimeout(() => wantsQueue() && fetchQueue(), ms)
}

/** Row key: the uri plus which copy of it this is, so duplicates stay distinct. */
const rowKey = (uri: string, copy: number) => `${uri}#${copy}`
function parseKey(key: string): Skip | null {
  const i = key.lastIndexOf('#')
  const ignore = Number(key.slice(i + 1))
  return i > 0 && Number.isInteger(ignore) && ignore >= 0 ? { uri: key.slice(0, i), ignore } : null
}

/** A new song started (`uri` null: not a Spotify track, e.g. a podcast or an ad). */
function onNewPlay(uri: string | null) {
  const q = shared.queue
  const head = q?.items[0]
  if (q && head && uri !== null && head.uri === uri) {
    // The queue moved on by one, as expected: this is the front copy of `uri`.
    const marked = shared.skips.some((k) => k.uri === uri && k.ignore === 0)
    const skips = shared.skips
      .filter((k) => !(k.uri === uri && k.ignore === 0))
      .map((k) => (k.uri === uri ? { ...k, ignore: k.ignore - 1 } : k))
    setShared({ queue: { current: head, items: q.items.slice(1) }, skips })
    if (marked) {
      call('player_control', { source: 'remote', action: 'next' }).catch((err: string) =>
        flash(`Couldn't skip "${head.title}": ${err}`),
      )
    }
  }
  // Anything else (a song started by hand, a new album) is left alone; the refetch below
  // drops marks that no longer match the queue.
  if (wantsQueue()) refetchSoon()
}

/**
 * Mount once (App). Shares Spotify's status with the panel and skips marked songs as they
 * come up.
 */
export function useQueueSync(status: SpotifyStatus, now: RemotePlaying | null) {
  useEffect(() => {
    setShared({
      connected: status.connected,
      canControl: status.canControl,
      needsPremium: status.needsPremium,
      canReadPlaylists: status.canReadPlaylists,
      // A sign-out forgets everything.
      ...(status.connected ? {} : { queue: null, skips: [], loadError: null }),
    })
  }, [status.connected, status.canControl, status.needsPremium, status.canReadPlaylists])

  const uri = now && !now.trackId.startsWith('local:') ? `spotify:track:${now.trackId}` : null
  const last = useRef<{ uri: string | null; epoch: number; pos: number } | null>(null)
  useEffect(() => {
    if (!now) return
    const prev = last.current
    last.current = { uri, epoch: now.syncEpoch, pos: now.positionMs }
    if (!prev) return
    // A new play: another song, or the same song again from the top (a queued repeat).
    const fresh = uri !== prev.uri || (now.syncEpoch !== prev.epoch && now.positionMs < 2500 && prev.pos > 5000)
    if (fresh) onNewPlay(uri)
  }, [now, uri])
}

// ---------------------------------------------------------------------------
// Covers: data: URLs from Rust, cached (the webview's CSP blocks remote images).

const THUMB_CACHE_MAX = 400
const thumbs = new Map<string, Promise<string | null>>()
function thumb(url: string): Promise<string | null> {
  if (!isTauri) return Promise.resolve(null)
  let p = thumbs.get(url)
  if (!p) {
    p = call<string | null>('spotify_thumb', { url }).catch(() => null)
    thumbs.set(url, p)
    // Forget failures so a later look can try again.
    p.then((v) => v === null && thumbs.delete(url))
    if (thumbs.size > THUMB_CACHE_MAX) thumbs.delete(thumbs.keys().next().value!)
  }
  return p
}

const search = (query: string, offset = 0) => call<Page<QueueItem>>('spotify_search', { queryText: query, offset })
const playlists = (offset = 0) => call<Page<PlaylistInfo>>('spotify_playlists', { offset })
const playlistItems = (id: string, offset = 0) => call<Page<QueueItem>>('spotify_playlist_items', { id, offset })

async function add(item: QueueItem): Promise<boolean> {
  try {
    await call('spotify_queue_add', { uri: item.uri })
  } catch (err) {
    flash(err as string)
    return false
  }
  // Where Spotify puts the new copy relative to a marked one isn't knowable, so a mark on
  // this song could end up on the wrong copy: drop it and say so.
  if (shared.skips.some((k) => k.uri === item.uri)) {
    setShared({ skips: shared.skips.filter((k) => k.uri !== item.uri) })
    flash(`"${item.title}" won't be skipped any more, since you added it again.`)
  }
  refetchSoon(600)
  return true
}

function remove(key: string) {
  const k = parseKey(key)
  if (!k || shared.skips.some((x) => x.uri === k.uri && x.ignore === k.ignore)) return
  setShared({ skips: [...shared.skips, k] })
}

function undo(key: string) {
  const k = parseKey(key)
  if (k) setShared({ skips: shared.skips.filter((x) => !(x.uri === k.uri && x.ignore === k.ignore)) })
}

const refresh = () => fetchQueue()

// ---------------------------------------------------------------------------

/** Refresh while open, in case the queue changed on another device. */
const REFRESH_MS = 20_000

/** The Queue panel's view. Mounted while the panel is open. */
export function useQueue(): QueueApi {
  const s = useSyncExternalStore(subscribe, () => shared)
  const available = isTauri && s.connected

  useEffect(() => {
    if (!available) return
    watchers++
    fetchQueue()
    const t = setInterval(fetchQueue, REFRESH_MS)
    return () => {
      watchers--
      clearInterval(t)
    }
  }, [available])

  const canSkip = s.canControl && !s.needsPremium
  const copies = new Map<string, number>()
  const rows: QueueRow[] = (s.queue?.items ?? []).map((it) => {
    const copy = copies.get(it.uri) ?? 0
    copies.set(it.uri, copy + 1)
    return {
      ...it,
      key: rowKey(it.uri, copy),
      skipping: s.skips.some((k) => k.uri === it.uri && k.ignore === copy),
      // Podcasts don't report what's playing, so they can't be caught when they start.
      removable: canSkip && it.uri.startsWith('spotify:track:'),
    }
  })

  return {
    available,
    reason: !isTauri ? 'Available in the desktop app' : !s.connected ? 'Connect Spotify to see your queue' : null,
    canAdd: s.canControl,
    canBrowsePlaylists: s.canReadPlaylists,
    current: s.queue?.current ?? null,
    rows,
    loading: available && s.queue === null && s.loadError === null,
    loadError: s.queue === null ? s.loadError : null,
    error: s.error,
    refresh,
    add,
    remove,
    undo,
    search,
    playlists,
    playlistItems,
    thumb,
  }
}

/** For tests only. */
export const __testing = { onNewPlay, remove, undo, keepValid, setShared, get: () => shared, reset: () => setShared(initial) }
