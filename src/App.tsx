import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArtIntro } from './components/ArtIntro'
import { EdgeGlow } from './components/EdgeGlow'
import { Gallery } from './components/Gallery'
import { ArtBackdrop } from './components/ArtBackdrop'
import { HistoryNotice } from './components/HistoryNotice'
import { Onboarding } from './components/Onboarding'
import { TopBar } from './components/TopBar'
import { UpdatePrompt } from './components/UpdatePrompt'
import { MiniPlayer } from './components/MiniPlayer'
import { HeaderTransport } from './components/Transport'
import { useArtPalette } from './lib/artColors'
import { AudioProvider } from './lib/audio'
import { ClockProvider } from './lib/clock'
import { useTransport } from './lib/control'
import { resolveFont } from './lib/customFonts'
import { demoLyrics, SAMPLE_ID } from './lib/demo'
import { useRomanized } from './lib/romanize'
import { setSpeeds } from './lib/speed'
import { desktop, isMac, overlayShortcut, useFrameRadius, useMini, useOverlay } from './lib/desktop'
import { useLyrics, type LyricsResult } from './lib/lyrics'
import { useOnboarding } from './lib/onboarding'
import { resolvePalette } from './lib/palette'
import { usePlayer } from './lib/player'
import { isSecondScreen, secondScreen } from './lib/screen'
import { SeekLineProvider } from './lib/seekLine'
import { useSettings } from './lib/settings'
import { isValidClientId, useSpotify } from './lib/spotify'
import { useQueueSync } from './lib/queue'
import { useUpdater } from './lib/update'
import type { Palette, ThemeDef } from './lib/types'
import { THEMES, themeById } from './themes'
import { VISUALIZERS, visualizerById } from './visualizers'

const IDLE_MS = 2500
/** How long each style shows during "Preview all styles". */
const TOUR_MS = 7000

function statusMessage(r: LyricsResult): string | null {
  switch (r.status) {
    case 'loading':
      return 'Finding lyrics…'
    case 'instrumental':
      return 'Instrumental'
    case 'missing':
      return 'No synced lyrics for this one yet'
    case 'error':
      return "Couldn't reach the lyrics service"
    default:
      return null
  }
}

export default function App() {
  const [settings, update, history] = useSettings()
  // "Undid lyric size" after Ctrl+Z / Ctrl+Y; the id restarts the pill for repeated presses.
  const [historyNotice, setHistoryNotice] = useState<{ id: number; text: string } | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showHistoryNotice = useCallback((text: string) => {
    clearTimeout(noticeTimer.current)
    setHistoryNotice((n) => ({ id: (n?.id ?? 0) + 1, text }))
    noticeTimer.current = setTimeout(() => setHistoryNotice(null), 1600)
  }, [])
  useEffect(() => () => clearTimeout(noticeTimer.current), [])
  // Overlay mode belongs to the main window; the second screen never turns see-through.
  const overlay = useOverlay(!isSecondScreen)
  // The miniplayer is also the main window's: a small always-on-top card instead of the full view.
  const mini = useMini(!isSecondScreen)
  // The OS rounds the normal window's corners; the edge glow follows them.
  const frameRadius = useFrameRadius(!isSecondScreen && !overlay && !mini)
  // First-launch walkthrough: main window only, never in overlay or miniplayer mode. It holds the top bar visible.
  const onboarding = useOnboarding(!isSecondScreen && !overlay && !mini)
  // The demo plays a real sample song; if its lyrics can't be fetched, fall back to the built-in one.
  const [sampleFailed, setSampleFailed] = useState(false)
  const spotify = useSpotify()
  const { state, getPosition, hasPlayer, localControls } = usePlayer(settings.forceDemo, sampleFailed, spotify)
  // Spotify on another device: no audio reaches this PC, so visuals use the synthetic pulse.
  const remote = state.source === 'remote'
  const lyricsResult = useLyrics(state.track, settings.lyricPicks[state.track.id] ?? null)
  useEffect(() => {
    if (state.track.id === SAMPLE_ID && (lyricsResult.status === 'missing' || lyricsResult.status === 'error')) setSampleFailed(true)
  }, [state.track.id, lyricsResult.status])
  // Previewing: the automatic tour. It doesn't change the saved choice.
  const [tourIndex, setTourIndex] = useState<number | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const touring = tourIndex !== null
  const theme = touring
    ? THEMES[tourIndex % THEMES.length]
    : themeById(settings.themeId)
  const chosenViz = visualizerById(settings.visualizer)
  // A song without synced lyrics (instrumental, none found, couldn't fetch, or plain text only)
  // gets a visualizer of its own (the chosen one, else the first) instead of a still screen.
  // Not while lyrics are still loading, so a synced song doesn't flash one first.
  // The fallback one runs on the built-in pulse: system audio is only captured when you pick a visualizer.
  // While the next song's lyrics load, keep the last answer, so two songs in a row without
  // synced lyrics don't restart the visualizer in between.
  const loadingLyrics = lyricsResult.status === 'loading'
  const noSyncedNow = lyricsResult.status === 'ok' ? !lyricsResult.lyrics.synced : !loadingLyrics
  const [heldNoSynced, setHeldNoSynced] = useState(false)
  if (!loadingLyrics && noSyncedNow !== heldNoSynced) setHeldNoSynced(noSyncedNow)
  const noSyncedLyrics = loadingLyrics ? heldNoSynced : noSyncedNow
  const viz = chosenViz ?? (noSyncedLyrics ? VISUALIZERS[0] : null)
  useEffect(() => setSpeeds(settings.animSpeed, settings.vizSpeed), [settings.animSpeed, settings.vizSpeed])
  const artPalette = useArtPalette(settings.matchArt || settings.artBackground ? state.track.artUrl : null)
  const offset = settings.offsets[state.track.id] ?? 0

  // Stable clock: themes subscribe once and always read the latest position/offset.
  const posRef = useRef(getPosition)
  posRef.current = getPosition
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const getTime = useCallback(() => posRef.current() - offsetRef.current, [])
  const getPos = useCallback(() => posRef.current(), [])

  const transport = useTransport({ state, getPosition, localControls, spotifyStatus: spotify.status })
  useQueueSync(spotify.status, spotify.now)
  // Update checks belong to the main window only (the second screen shares the same app).
  const updater = useUpdater(settings.checkUpdates && !isSecondScreen)
  const transportRef = useRef(transport)
  transportRef.current = transport
  // Clicking a lyric line: its start is in lyric time, so add the song's timing offset back.
  const seekLyric = useCallback((lyricMs: number) => transportRef.current.seekTo(lyricMs + offsetRef.current), [])
  const reconnectSpotify = useCallback(() => {
    if (isValidClientId(settings.spotifyClientId)) void spotify.connect(settings.spotifyClientId)
  }, [settings.spotifyClientId, spotify])

  // Only capture system audio while a visualizer is showing in a visible window
  // (closing to the tray or minimizing stops capture).
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const on = () => setPageVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])

  // Popups (settings panels, the style picker, menus) close on any click outside them. A click in
  // another app or on the desktop never reaches the page, so treat losing focus as one too.
  // Not for the style library or the walkthrough: those are full dialogs you come back to.
  const keepOnBlur = galleryOpen || onboarding.open
  useEffect(() => {
    if (keepOnBlur) return
    const onBlur = () => {
      if (!document.querySelector('[data-radix-popper-content-wrapper]')) return
      // A native colour or file picker opened from the popup also takes focus: keep it open for that.
      if (document.activeElement?.matches('input[type="color"], input[type="file"], select')) return
      // Radix dismisses its open layers on a pointerdown outside them.
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [keepOnBlur])

  useEffect(() => {
    // The miniplayer shows the same style, visualizer and glow, so it listens too.
    desktop.setAudioCapture((chosenViz !== null || settings.glow !== 'off') && (pageVisible || overlay || mini) && !remote).catch(console.error)
  }, [chosenViz, settings.glow, pageVisible, overlay, remote, mini])

  // Tour: advance every TOUR_MS.
  useEffect(() => {
    if (!touring) return
    const t = setTimeout(() => setTourIndex((i) => (i === null ? null : (i + 1) % THEMES.length)), TOUR_MS)
    return () => clearTimeout(t)
  }, [touring, tourIndex])
  const startTour = useCallback(() => {
    setGalleryOpen(false)
    setTourIndex(0)
  }, [])

  const paletteFor = useCallback(
    (t: ThemeDef) => resolvePalette(t, settings, artPalette, overlay),
    [settings, artPalette, overlay],
  )
  // Blurred album cover behind the styles that don't draw their own scene.
  // A new song's cover arrives a moment after the song itself, so keep the last one up meanwhile;
  // drop it only if the song really has none.
  const [heldArt, setHeldArt] = useState<string | null>(null)
  if (state.track.artUrl && state.track.artUrl !== heldArt) setHeldArt(state.track.artUrl)
  useEffect(() => {
    if (state.track.artUrl) return
    const t = setTimeout(() => setHeldArt(null), 3000)
    return () => clearTimeout(t)
  }, [state.track.artUrl])
  const artBackdrop = settings.artBackground && !overlay && !theme.ownBackground ? (state.track.artUrl ?? heldArt) : null
  const basePalette = useMemo(
    () => resolvePalette(theme, settings, artPalette, overlay, !!artBackdrop),
    [theme, settings, artPalette, overlay, artBackdrop],
  )
  // With a visualizer or the cover behind it, the theme must not paint its own background.
  const themePalette: Palette = viz || artBackdrop ? { ...basePalette, bg: 'transparent' } : basePalette
  const vizPalette: Palette = artBackdrop ? themePalette : basePalette
  // User fonts (installed or loaded files) fall back to the theme's font if they've gone missing.
  const fontFor = useCallback((t: ThemeDef) => resolveFont(settings.font, t.font), [settings.font])

  const cycleTheme = useCallback(
    (dir: 1 | -1) => {
      if (touring) {
        setTourIndex((i) => ((i ?? 0) + dir + THEMES.length) % THEMES.length)
        return
      }
      const i = THEMES.findIndex((t) => t.id === theme.id)
      update({ themeId: THEMES[(i + dir + THEMES.length) % THEMES.length].id })
    },
    [theme.id, update, touring],
  )
  const setOffset = useCallback(
    (ms: number) => {
      const clamped = Math.max(-5000, Math.min(5000, Math.round(ms / 100) * 100))
      update((s) => {
        const offsets = { ...s.offsets }
        delete offsets[state.track.id]
        if (clamped !== 0) offsets[state.track.id] = clamped
        return { offsets }
      })
    },
    [state.track.id, update],
  )
  // "Try another version": the next LRCLIB upload of this song. Its timing differs, so the old nudge goes.
  const versionIndex = lyricsResult.status === 'ok' ? lyricsResult.picked : 0
  const versionCount = lyricsResult.status === 'ok' ? lyricsResult.versions.length : 0
  const lyricVersions = useMemo(
    () => (versionCount > 1 ? { index: versionIndex, count: versionCount } : null),
    [versionIndex, versionCount],
  )
  const nextVersionId =
    lyricsResult.status === 'ok' && lyricsResult.versions.length > 1
      ? lyricsResult.versions[(lyricsResult.picked + 1) % lyricsResult.versions.length].id
      : null
  const bestVersionId = lyricsResult.status === 'ok' ? (lyricsResult.versions[0]?.id ?? null) : null
  const pickVersion = useCallback(
    (id: number | null) => {
      const k = state.track.id
      update((s) => {
        const lyricPicks = { ...s.lyricPicks }
        const offsets = { ...s.offsets }
        // Delete first so a re-pick moves to the end: the map keeps only the 300 newest songs.
        delete lyricPicks[k]
        if (id !== null && id !== bestVersionId) lyricPicks[k] = id
        delete offsets[k]
        return { lyricPicks, offsets }
      })
    },
    [state.track.id, update, bestVersionId],
  )
  // Next version with a brief "Lyrics version 2 of 5" notice, for the miniplayer button and the V key.
  const nextVersion = useCallback(() => {
    if (!lyricVersions || nextVersionId === null) return
    const i = (lyricVersions.index + 1) % lyricVersions.count
    pickVersion(nextVersionId)
    showHistoryNotice(i === 0 ? 'Lyrics: best match' : `Lyrics version ${i + 1} of ${lyricVersions.count}`)
  }, [lyricVersions, nextVersionId, pickVersion, showHistoryNotice])
  const nextVersionRef = useRef(nextVersion)
  nextVersionRef.current = nextVersion

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null
      if (e.defaultPrevented || el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
      // Undo / redo settings: Ctrl+Z, and Ctrl+Y or Ctrl+Shift+Z (Cmd on Mac). Text boxes keep their
      // own undo (returned above). By key, not code, so it follows the keyboard layout.
      if ((isMac ? e.metaKey : e.ctrlKey) && !e.altKey) {
        // Non-Latin layouts (Cyrillic, Arabic…) report their own letter: fall back to the key position.
        const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code === 'KeyZ' ? 'z' : e.code === 'KeyY' ? 'y' : ''
        const redo = k === 'y' || (k === 'z' && e.shiftKey)
        if (k !== 'z' && k !== 'y') return
        e.preventDefault()
        if (touring) return
        const done = redo ? history.redo() : history.undo()
        showHistoryNotice(done ? `${redo ? 'Redid' : 'Undid'} ${done}` : redo ? 'Nothing to redo' : 'Nothing to undo')
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const t = transportRef.current
      if (e.key === ' ') {
        // Space on a focused button already clicks it.
        if (el?.closest('button, a, [role="button"], [role="slider"]') || e.repeat) return
        e.preventDefault()
        if (t.canToggle) t.toggle()
      } else if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault()
        // Held keys would only run into the command rate limit.
        if (t.canSeek && !e.repeat) t.seekBy(e.key === 'ArrowRight' ? 5000 : -5000)
      } else if (e.key === 'ArrowRight') cycleTheme(1)
      else if (e.key === 'ArrowLeft') cycleTheme(-1)
      else if (e.key === '[') setOffset(offsetRef.current - 100)
      else if (e.key === ']') setOffset(offsetRef.current + 100)
      else if (e.key.toLowerCase() === 'v' && !e.repeat && !touring) nextVersionRef.current()
      else if (e.key === 'Escape') {
        // Esc stops a preview first; on the second screen it then closes the window.
        if (touring) setTourIndex(null)
        else if (isSecondScreen) secondScreen.close().catch(console.error)
      }
      else if (e.key === 'Enter' && touring) {
        update({ themeId: theme.id })
        setTourIndex(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cycleTheme, setOffset, touring, theme.id, update, history, showHistoryNotice])

  useEffect(() => {
    if (isSecondScreen) document.title = 'Lyric Room · second screen'
  }, [])

  // Auto-hide chrome when the mouse is idle (unless a panel is open).
  const [active, setActive] = useState(true)
  useEffect(() => {
    let timer = 0
    const wake = () => {
      setActive(true)
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!document.querySelector('[data-radix-popper-content-wrapper]')) setActive(false)
      }, IDLE_MS)
    }
    wake()
    window.addEventListener('pointermove', wake)
    window.addEventListener('keydown', wake)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pointermove', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [])

  // Brief hint when entering overlay (the window is click-through, so it can't be clicked away).
  const [overlayHint, setOverlayHint] = useState(false)
  useEffect(() => {
    if (!overlay) return
    setOverlayHint(true)
    const t = setTimeout(() => setOverlayHint(false), 3500)
    return () => clearTimeout(t)
  }, [overlay])

  const lyrics = useRomanized(lyricsResult.status === 'ok' ? lyricsResult.lyrics : null, settings.englishLetters)
  const message = statusMessage(lyricsResult)
  const font = fontFor(theme)

  const status =
    state.mode === 'demo'
      ? { tone: 'demo' as const, text: hasPlayer ? 'Demo track (forced)' : 'No player detected — showing the demo track' }
      : state.source === 'remote'
        ? {
            tone: 'live' as const,
            text: `${state.playing ? 'Following' : 'Paused:'} Spotify on ${state.device ?? 'another device'}`,
          }
        : state.isSpotify
        ? { tone: 'live' as const, text: state.playing ? 'Following Spotify' : 'Spotify paused' }
        : { tone: 'other' as const, text: `Following ${state.sourceApp ?? 'media player'}` }

  // The scene itself: visualizer, the lyrics in the chosen style (or the title while there are
  // none) and the edge glow. Shared by the full window and the miniplayer.
  const stage = (
    <>
      {artBackdrop && <ArtBackdrop src={artBackdrop} />}
      {viz && <viz.Component palette={vizPalette} overlay={overlay} />}

      {lyrics ? (
        <theme.Component
          key={theme.id + state.track.id}
          lyrics={lyrics}
          track={state.track}
          palette={themePalette}
          font={font}
          scale={settings.scale}
          overlay={overlay}
          compact={mini}
          motionLevel={settings.messagesMotion}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center p-8 text-center" style={{ fontFamily: font }}>
          <div>
            <div className="text-[clamp(24px,5vw,64px)] font-bold" style={{ color: basePalette.text }}>
              {state.track.title}
            </div>
            <div className="pt-2 text-[clamp(14px,2vw,22px)]" style={{ color: basePalette.secondary }}>
              {state.track.artist}
              {message ? ` · ${message}` : ''}
            </div>
          </div>
        </div>
      )}
    </>
  )
  const glow = settings.glow !== 'off' && <EdgeGlow palette={basePalette} mode={settings.glow} />

  if (mini) {
    return (
      <ClockProvider value={getTime}>
        <AudioProvider playing={state.playing} enabled={chosenViz !== null && !remote}>
          <MiniPlayer
            track={state.track}
            background={basePalette.bg}
            t={transport}
            getPosition={getPos}
            themeId={theme.id}
            onTheme={(id) => update({ themeId: id })}
            visualizerId={chosenViz?.id ?? null}
            onVisualizer={(id) => update({ visualizer: id })}
            lyricVersions={lyricVersions}
            onNextVersion={nextVersion}
          >
            {stage}
            {glow}
            <HistoryNotice notice={historyNotice} />
          </MiniPlayer>
        </AudioProvider>
      </ClockProvider>
    )
  }

  return (
    <ClockProvider value={getTime}>
      <SeekLineProvider value={transport.canSeek && !overlay ? seekLyric : null}>
      <AudioProvider playing={state.playing} enabled={chosenViz !== null && !remote}>
        <main
          className="fixed inset-0 overflow-hidden"
          style={
            {
              background: overlay ? 'transparent' : basePalette.bg,
              // Colours follow the cover, so ease between songs instead of jumping.
              transition: 'background-color 0.8s ease',
              '--frame-radius': frameRadius,
            } as React.CSSProperties
          }
        >
          {stage}

          {settings.artIntro && !touring && <ArtIntro track={state.track} overlay={overlay} />}

          <HistoryNotice notice={historyNotice} />

          {!overlay && !isSecondScreen && <UpdatePrompt updater={updater} />}

          {glow}

          {!overlay && (
            <TopBar
              galleryOpen={galleryOpen}
              onGalleryOpen={setGalleryOpen}
              visible={active || onboarding.open}
              title={state.track.title}
              subtitle={`${state.track.artist}${lyrics && !lyrics.synced ? ' · lyrics not time-synced' : ''}`}
              status={status}
              themeName={theme.name}
              onPrevTheme={() => cycleTheme(-1)}
              onNextTheme={() => cycleTheme(1)}
              settings={settings}
              update={update}
              palette={basePalette}
              offset={offset}
              onOffset={setOffset}
              lyricVersions={lyricVersions}
              onNextVersion={nextVersion}
              onBestVersion={() => pickVersion(null)}
              spotify={spotify}
              secondScreen={isSecondScreen}
              transport={
                touring ? null : (
                  <HeaderTransport
                    t={transport}
                    getPosition={getPos}
                    visible={active}
                    onReconnect={!isSecondScreen && spotify.available ? reconnectSpotify : undefined}
                  />
                )
              }
              gallery={
                <Gallery
                  lyrics={lyrics ?? demoLyrics}
                  track={state.track}
                  paletteFor={paletteFor}
                  vizPalette={basePalette}
                  fontFor={fontFor}
                  themeId={settings.themeId}
                  visualizerId={chosenViz?.id ?? null}
                  onTheme={(id) => {
                    update({ themeId: id })
                    // Picking a style closes the library so you see it straight away.
                    setGalleryOpen(false)
                  }}
                  onVisualizer={(id) => update({ visualizer: id })}
                  onTour={startTour}
                />
              }
            />
          )}

          {touring && !overlay && (
            <div className="glass fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full py-2 pr-2 pl-4 text-sm text-white">
              <span className="tabular-nums">
                Previewing <b>{theme.name}</b> · {(tourIndex % THEMES.length) + 1}/{THEMES.length}
              </span>
              <button
                className="press rounded-full bg-white px-4 py-1 font-medium text-black hover:bg-white/90"
                onClick={() => {
                  update({ themeId: theme.id })
                  setTourIndex(null)
                }}
              >
                Use this
              </button>
              <button className="press rounded-full bg-white/15 px-4 py-1 hover:bg-white/25" onClick={() => setTourIndex(null)}>
                Stop
              </button>
            </div>
          )}

          {!overlay && !touring && state.mode === 'demo' && active && (
            <div className="glass fixed bottom-8 left-1/2 z-30 flex -translate-x-1/2 items-center gap-4 rounded-full py-2 pr-2 pl-4 text-sm text-white">
              <span>{hasPlayer ? 'Showing the demo track' : 'Play something in Spotify — this is a demo until then'}</span>
              {hasPlayer && (
                <button className="press rounded-full bg-white/15 px-4 py-1 hover:bg-white/25" onClick={() => update({ forceDemo: false })}>
                  Back to Spotify
                </button>
              )}
            </div>
          )}

          {!overlay && !isSecondScreen && <Onboarding open={onboarding.open} onClose={onboarding.finish} />}

          {overlay && overlayHint && (
            <div className="glass fixed bottom-8 left-1/2 z-30 -translate-x-1/2 rounded-full px-4 py-2 text-sm text-white">
              Overlay on · press {overlayShortcut} or use the tray icon to exit
            </div>
          )}
        </main>
      </AudioProvider>
      </SeekLineProvider>
    </ClockProvider>
  )
}
