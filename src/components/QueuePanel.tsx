import { clsx } from 'clsx'
import { ArrowLeft, Check, Loader2, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQueue, type Page, type PlaylistInfo, type QueueApi, type QueueItem, type QueueRow } from '../lib/queue'

type Tab = 'next' | 'add'
const TABS: readonly (readonly [Tab, string])[] = [
  ['next', 'Up next'],
  ['add', 'Add songs'],
]

const SEARCH_DEBOUNCE_MS = 300
const SEARCH_MIN_CHARS = 2
const ADDED_MS = 1500
const RECONNECT_ADD = 'Reconnect Spotify to allow adding songs'

/** Marks the element "Load more" moves focus to (an add button, or a playlist row). */
const ITEM_FOCUS = 'data-item-focus'

const SCROLL = 'max-h-[min(60vh,480px)] overflow-y-auto overscroll-contain'
const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-white/60'
const ICON_BTN = clsx('press grid size-8 shrink-0 place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white', FOCUS)
// aria-disabled instead of disabled: a disabled button drops focus in WebView2.
const ARIA_DISABLED = 'aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent'
const TEXT_BTN = clsx('press rounded-lg bg-white/10 px-4 py-2 text-sm hover:bg-white/15', FOCUS, ARIA_DISABLED)

const message = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'Something went wrong')

const SectionLabel = ({ children }: { children: ReactNode }) => (
  <div className="pb-2 text-xs font-medium tracking-wide text-white/50 uppercase">{children}</div>
)

const Note = ({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'error' }) => (
  <p
    role={tone === 'error' ? 'alert' : undefined}
    className={clsx('py-2 text-sm break-words', tone === 'error' ? 'text-red-300' : 'text-white/60')}
  >
    {children}
  </p>
)

/** Album art. Remote images are blocked by the CSP, so every picture goes through `thumb()` (a cached data: URL). */
function Thumb({ url, thumb }: { url: string | null; thumb: QueueApi['thumb'] }) {
  const [loaded, setLoaded] = useState<{ url: string; src: string | null } | null>(null)
  useEffect(() => {
    if (!url) return
    let live = true
    thumb(url)
      .then((src) => {
        if (live) setLoaded((prev) => (prev?.url === url && prev.src === src ? prev : { url, src }))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [url, thumb])
  const src = url && loaded?.url === url ? loaded.src : null
  return src ? (
    <img src={src} alt="" draggable={false} className="size-10 shrink-0 rounded-md object-cover" />
  ) : (
    <div aria-hidden className="size-10 shrink-0 rounded-md bg-white/10" />
  )
}

function TrackRow({
  item,
  thumb,
  dimmed,
  sub,
  children,
}: {
  item: QueueItem
  thumb: QueueApi['thumb']
  dimmed?: boolean
  /** Replaces the artist line (same height, so rows never jump). */
  sub?: ReactNode
  /** Trailing action. */
  children?: ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1">
      <div className={clsx('flex min-w-0 flex-1 items-center gap-2', dimmed && 'opacity-50')}>
        <Thumb url={item.thumbUrl} thumb={thumb} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-sm">{item.title}</div>
          <div className="truncate text-xs text-white/60">{sub ?? item.artist}</div>
        </div>
      </div>
      {children}
    </div>
  )
}

/** Adds one song; shows a tick for a moment after it worked. */
function AddButton({ item, q }: { item: QueueItem; q: QueueApi }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (state !== 'done') return
    const t = setTimeout(() => setState('idle'), ADDED_MS)
    return () => clearTimeout(t)
  }, [state])
  const blocked = !q.canAdd || state === 'busy'
  return (
    <button
      type="button"
      {...{ [ITEM_FOCUS]: '' }}
      aria-label={state === 'done' ? `Added ${item.title}` : `Add ${item.title} to queue`}
      title={q.canAdd ? undefined : RECONNECT_ADD}
      aria-disabled={blocked || undefined}
      aria-busy={state === 'busy' || undefined}
      onClick={async () => {
        if (blocked || state !== 'idle') return
        setState('busy')
        const ok = await q.add(item).catch(() => false)
        if (live.current) setState(ok ? 'done' : 'idle')
      }}
      className={clsx(ICON_BTN, !q.canAdd && ARIA_DISABLED, state === 'busy' && 'cursor-default')}
    >
      {state === 'busy' ? (
        <Loader2 className="size-4 motion-safe:animate-spin" />
      ) : state === 'done' ? (
        <Check className="size-4 text-emerald-400" />
      ) : (
        <Plus className="size-4" />
      )}
    </button>
  )
}

function LoadMore({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <div className="px-2 pt-2 pb-2">
      <button
        type="button"
        aria-disabled={loading || undefined}
        onClick={() => {
          if (!loading) onClick()
        }}
        className={clsx(TEXT_BTN, 'w-full')}
      >
        {loading ? 'Loading…' : 'Load more'}
      </button>
    </div>
  )
}

/**
 * After "Load more" appends, focus moves to the first new item; if nothing new came and the
 * button went away (no more pages), to the last item. On an error, focus stays on the button.
 */
function useLoadMoreFocus(res: { items: unknown[]; next: number | null; loading: boolean; more: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const pending = useRef<number | null>(null)
  const count = res.items.length
  useEffect(() => {
    const from = pending.current
    if (from === null || res.loading) return
    pending.current = null
    const targets = ref.current?.querySelectorAll<HTMLElement>(`[${ITEM_FOCUS}]`)
    if (!targets?.length) return
    if (targets.length > from) targets[from].focus()
    else if (res.next === null) targets[targets.length - 1].focus()
  }, [count, res.loading, res.next])
  const more = () => {
    pending.current = count
    res.more()
  }
  return { ref, more }
}

function TrackList({ items, q, label }: { items: QueueItem[]; q: QueueApi; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-col">
      {items.map((item, i) => (
        <li key={`${item.uri}:${i}`}>
          <TrackRow item={item} thumb={q.thumb}>
            <AddButton item={item} q={q} />
          </TrackRow>
        </li>
      ))}
    </ul>
  )
}

/* ---------------------------------- Up next ---------------------------------- */

/** One persistent button that flips between skip and undo, so focus stays put. */
function SkipButton({ row, q }: { row: QueueRow; q: QueueApi }) {
  if (!row.removable) {
    return (
      <span title="Can't skip this one" className="grid size-8 shrink-0 place-items-center text-white/20">
        <X className="size-4" aria-hidden />
        <span className="sr-only">Can't skip this one</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      aria-label={row.skipping ? `Don't skip ${row.title}` : `Skip ${row.title} when it comes up`}
      onClick={() => (row.skipping ? q.undo(row.key) : q.remove(row.key))}
      className={clsx(
        'press grid h-8 min-w-8 shrink-0 place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white',
        row.skipping && 'px-2 text-xs text-white/80',
        FOCUS,
      )}
    >
      {row.skipping ? 'Undo' : <X className="size-4" />}
    </button>
  )
}

function UpNext({ q }: { q: QueueApi }) {
  return (
    <>
      <div className={SCROLL}>
        {q.loadError ? (
          <div className="flex flex-col items-start gap-2 py-2">
            <p role="alert" className="text-sm break-words text-red-300">
              {q.loadError}
            </p>
            <button type="button" onClick={() => q.refresh()} className={TEXT_BTN}>
              Try again
            </button>
          </div>
        ) : q.loading ? (
          <Note>Loading the queue…</Note>
        ) : (
          <>
            {q.current && (
              <div className="pb-2">
                <SectionLabel>Now playing</SectionLabel>
                <TrackRow item={q.current} thumb={q.thumb} />
              </div>
            )}
            <SectionLabel>Up next</SectionLabel>
            {q.rows.length === 0 ? (
              <Note>Nothing queued. Add songs from the Add songs tab.</Note>
            ) : (
              <ul aria-label="Up next" className="flex flex-col">
                {q.rows.map((row) => (
                  <li key={row.key}>
                    <TrackRow
                      item={row}
                      thumb={q.thumb}
                      dimmed={row.skipping}
                      sub={
                        row.skipping ? (
                          <>
                            <span className="text-amber-200">Will be skipped</span> · {row.artist}
                          </>
                        ) : undefined
                      }
                    >
                      <SkipButton row={row} q={q} />
                    </TrackRow>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <p className="mt-2 border-t border-white/10 pt-2 text-xs text-white/50">
        Spotify doesn't let apps reorder or remove songs. Removed songs are skipped when they come up, while Lyric Room is
        open, and may play for a second or two first.
      </p>
    </>
  )
}

/* --------------------------------- Add songs --------------------------------- */

type Paged<T> = { items: T[]; next: number | null; loading: boolean; error: string | null }
const EMPTY: Paged<never> = { items: [], next: null, loading: false, error: null }

/**
 * A paged list fetched by `load(offset)`. A new `key` starts over; answers for an older key
 * (or an older request for the same key) are dropped, so a slow reply never overwrites a newer one.
 */
function usePaged<T>(key: string, load: (offset?: number) => Promise<Page<T>>) {
  const [state, setState] = useState<Paged<T> & { key: string | null }>({ ...EMPTY, key: null })
  const req = useRef(0)
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  })

  // Never writes state synchronously: a key with no answer yet already reads as loading below.
  const request = useCallback((forKey: string, offset: number | undefined) => {
    const id = ++req.current
    loadRef.current(offset).then(
      (page) => {
        if (id !== req.current) return
        setState((s) => ({
          key: forKey,
          items: offset === undefined ? page.items : [...s.items, ...page.items],
          next: page.next,
          loading: false,
          error: null,
        }))
      },
      (e: unknown) => {
        if (id !== req.current) return
        setState((s) =>
          offset === undefined
            ? { ...EMPTY, key: forKey, error: message(e) }
            : { ...s, loading: false, error: message(e) },
        )
      },
    )
  }, [])

  useEffect(() => {
    request(key, undefined)
  }, [key, request])

  const shown: Paged<T> = state.key === key ? state : { ...EMPTY, loading: true }
  const more = () => {
    if (shown.next === null || shown.loading) return
    setState((s) => ({ ...s, loading: true, error: null }))
    request(key, shown.next)
  }
  return { ...shown, more }
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function SearchResults({ query, q }: { query: string; q: QueueApi }) {
  const { search } = q
  const load = useCallback((offset?: number) => search(query, offset), [search, query])
  const res = usePaged(query, load)
  const focus = useLoadMoreFocus(res)
  if (res.error && res.items.length === 0) return <Note tone="error">{res.error}</Note>
  if (res.loading && res.items.length === 0) return <Note>Searching…</Note>
  if (res.items.length === 0) return <Note>No songs found for “{query}”.</Note>
  return (
    <div ref={focus.ref}>
      <TrackList items={res.items} q={q} label={`Results for ${query}`} />
      {res.error && <Note tone="error">{res.error}</Note>}
      {res.next !== null && <LoadMore loading={res.loading} onClick={focus.more} />}
    </div>
  )
}

function PlaylistTracks({ playlist, q, onBack }: { playlist: PlaylistInfo; q: QueueApi; onBack: () => void }) {
  const { playlistItems } = q
  const load = useCallback((offset?: number) => playlistItems(playlist.id, offset), [playlistItems, playlist.id])
  const res = usePaged(playlist.id, load)
  const focus = useLoadMoreFocus(res)
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    back.current?.focus()
  }, [])
  return (
    <div ref={focus.ref}>
      <div className="flex min-w-0 items-center gap-2 pb-2">
        <button
          ref={back}
          type="button"
          onClick={onBack}
          aria-label="Back to playlists"
          className={clsx('press flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-white/80 hover:bg-white/10', FOCUS)}
        >
          <ArrowLeft className="size-3" aria-hidden />
          Playlists
        </button>
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{playlist.name}</h3>
      </div>
      {res.error && res.items.length === 0 ? (
        <Note tone="error">{res.error}</Note>
      ) : res.loading && res.items.length === 0 ? (
        <Note>Loading songs…</Note>
      ) : res.items.length === 0 ? (
        <Note>This playlist has no songs that can be queued.</Note>
      ) : (
        <>
          <TrackList items={res.items} q={q} label={playlist.name} />
          {res.error && <Note tone="error">{res.error}</Note>}
          {res.next !== null && <LoadMore loading={res.loading} onClick={focus.more} />}
        </>
      )}
    </div>
  )
}

function Playlists({ q, onOpen }: { q: QueueApi; onOpen: (p: PlaylistInfo) => void }) {
  const res = usePaged('playlists', q.playlists)
  const focus = useLoadMoreFocus(res)
  return (
    <div ref={focus.ref}>
      <SectionLabel>Your playlists</SectionLabel>
      {res.error && res.items.length === 0 ? (
        <Note tone="error">{res.error}</Note>
      ) : res.loading && res.items.length === 0 ? (
        <Note>Loading playlists…</Note>
      ) : res.items.length === 0 ? (
        <Note>No playlists yet.</Note>
      ) : (
        <>
          <ul aria-label="Your playlists" className="flex flex-col">
            {res.items.map((p, i) => (
              <li key={`${p.id}:${i}`}>
                <button
                  type="button"
                  {...{ [ITEM_FOCUS]: '' }}
                  data-playlist-id={p.id}
                  onClick={() => onOpen(p)}
                  className={clsx('press flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-white/10', FOCUS)}
                >
                  <Thumb url={p.thumbUrl} thumb={q.thumb} />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-sm">{p.name}</span>
                    <span className="block truncate text-xs text-white/60">
                      {[p.total !== null ? `${p.total} ${p.total === 1 ? 'song' : 'songs'}` : null, p.owner]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {res.error && <Note tone="error">{res.error}</Note>}
          {res.next !== null && <LoadMore loading={res.loading} onClick={focus.more} />}
        </>
      )}
    </div>
  )
}

/** `focusSearch` changes each time the tab is switched to, which focuses the search box. */
function AddSongs({ q, focusSearch }: { q: QueueApi; focusSearch: number }) {
  const [text, setText] = useState('')
  const [playlist, setPlaylist] = useState<PlaylistInfo | null>(null)
  const debounced = useDebounced(text.trim(), SEARCH_DEBOUNCE_MS)
  const typing = text.trim() !== ''
  const query = debounced.length >= SEARCH_MIN_CHARS && typing ? debounced : null

  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusSearch > 0) input.current?.focus()
  }, [focusSearch])

  // Going back focuses the playlist row that was opened. The list stays mounted (hidden) while a
  // playlist is open, so the row is there at once and the list keeps its pages.
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string | null>(null)
  useEffect(() => {
    if (playlist || returnTo.current === null) return
    const id = returnTo.current
    returnTo.current = null
    list.current?.querySelector<HTMLElement>(`[data-playlist-id="${CSS.escape(id)}"]`)?.focus()
  }, [playlist])

  return (
    <>
      <input
        ref={input}
        type="search"
        aria-label="Search Spotify"
        placeholder="Search songs or artists"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={clsx(
          'mb-2 h-8 w-full rounded-lg border border-white/10 bg-white/5 px-2 text-sm text-white select-text placeholder:text-white/40',
          FOCUS,
        )}
      />
      {!q.canAdd && <p className="pb-2 text-xs text-amber-200">{RECONNECT_ADD}.</p>}
      <div className={SCROLL}>
        {query ? (
          <SearchResults key={query} query={query} q={q} />
        ) : typing ? (
          <Note>Type at least {SEARCH_MIN_CHARS} letters to search.</Note>
        ) : !q.canBrowsePlaylists ? (
          <Note>Reconnect Spotify to browse your playlists here.</Note>
        ) : null}
        {q.canBrowsePlaylists && (
          <>
            <div ref={list} hidden={typing || playlist !== null}>
              <Playlists q={q} onOpen={setPlaylist} />
            </div>
            {playlist && (
              <div hidden={typing}>
                <PlaylistTracks
                  key={playlist.id}
                  playlist={playlist}
                  q={q}
                  onBack={() => {
                    returnTo.current = playlist.id
                    setPlaylist(null)
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}

/* ----------------------------------- Panel ----------------------------------- */

/** "Queue" pop-up: Spotify's up-next list, plus adding songs from search or your playlists. */
export function QueuePanel() {
  const q = useQueue()
  const [tab, setTabState] = useState<Tab>('next')
  const [seen, setSeen] = useState<Record<Tab, boolean>>({ next: true, add: false })
  const [focusSearch, setFocusSearch] = useState(0)
  const base = useId()
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ next: null, add: null })

  if (!q.available) return <Note>{q.reason ?? 'Connect Spotify to see your queue'}</Note>

  const setTab = (t: Tab) => {
    if (t === tab) return
    setTabState(t)
    setSeen((s) => (s[t] ? s : { ...s, [t]: true }))
    // Switching to "Add songs" puts the cursor in the search box.
    if (t === 'add') setFocusSearch((n) => n + 1)
  }
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex(([t]) => t === tab)
    let to: number | null = null
    if (e.key === 'ArrowRight') to = (i + 1) % TABS.length
    else if (e.key === 'ArrowLeft') to = (i - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = TABS.length - 1
    if (to === null) return
    e.preventDefault()
    const t = TABS[to][0]
    setTab(t)
    if (t !== 'add') tabRefs.current[t]?.focus()
  }
  // Keys typed in the panel never reach the app's global shortcuts (space, [ ], arrows…).
  // Escape still bubbles so Radix can close the popover, and Tab so focus can move on.
  const onRootKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation()
  }

  return (
    <div className="flex min-w-0 flex-col" onKeyDown={onRootKey}>
      <div
        role="tablist"
        aria-label="Queue"
        onKeyDown={onTabKey}
        className="mb-2 grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1"
      >
        {TABS.map(([t, label]) => (
          <button
            key={t}
            ref={(el) => {
              tabRefs.current[t] = el
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`${base}-panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            className={clsx(
              'press rounded-lg px-2 py-1 text-sm',
              FOCUS,
              tab === t ? 'bg-white text-black' : 'text-white/80 hover:bg-white/10',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {q.error && (
        <p role="alert" className="pb-2 text-xs text-red-300">
          {q.error}
        </p>
      )}

      {TABS.map(([t]) => (
        <div
          key={t}
          role="tabpanel"
          id={`${base}-panel-${t}`}
          aria-labelledby={`${base}-tab-${t}`}
          hidden={tab !== t}
          className="min-w-0"
        >
          {/* Add songs stays mounted once opened, so the search and open playlist survive a tab switch. */}
          {t === 'next' ? tab === 'next' && <UpNext q={q} /> : seen.add && <AddSongs q={q} focusSearch={focusSearch} />}
        </div>
      ))}
    </div>
  )
}
