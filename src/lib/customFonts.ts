import { useSyncExternalStore } from 'react'

/**
 * User fonts: fonts installed on the computer, and font files the user loads into the app.
 *
 * The font setting stays a CSS font-family string. A user font is stored as just its quoted family
 * (e.g. `'Comic Neue'`); `resolveFont` appends the theme's own font, so a font that has gone missing
 * falls back to the theme default instead of a random system font.
 *
 * Loaded files never leave the machine: the bytes live in this app's IndexedDB (same origin, so the
 * second-screen window sees them too) and are registered with the FontFace API.
 */

export const MAX_FONT_BYTES = 15 * 1024 * 1024
/** The size limit in MB, for messages. */
export const MAX_FONT_MB = MAX_FONT_BYTES / 1024 / 1024
export const FONT_FILE_ACCEPT = '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2'
const FONT_EXT = /\.(ttf|otf|woff2?)$/i
/** Prefix of the internal family name given to loaded font files, so they never clash with installed fonts. */
const FILE_FAMILY_PREFIX = 'lrfont-'

export type StoredFont = { id: string; name: string; family: string; size: number; addedAt: number }
type StoredRecord = StoredFont & { data: ArrayBuffer }

// ---------- CSS helpers ----------

/** Quotes a family name for CSS. */
export const cssFamily = (family: string) => `'${family.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const SINGLE_QUOTED = /^'((?:[^'\\]|\\.)*)'$/

/** True for a value created from a user font: one quoted family, no fallback list. */
export const isUserFontValue = (value: string | null): value is string => !!value && SINGLE_QUOTED.test(value)

/** The family name inside a user font value (unquoted), or '' for anything else. */
export function primaryFamily(value: string): string {
  const m = SINGLE_QUOTED.exec(value)
  return m ? m[1].replace(/\\(.)/g, '$1') : ''
}

/** The font-family to apply: user fonts fall back to the theme's own font. */
export function resolveFont(setting: string | null, themeFont: string): string {
  if (!setting) return themeFont
  return isUserFontValue(setting) ? `${setting}, ${themeFont}` : setting
}

/** Cleans a typed font name: no quotes/control characters, sensible length. */
export const cleanFontName = (raw: string) =>
  raw
    .replace(/[\p{Cc}"';{}<>\\]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)

// ---------- Is a font available? ----------

let canvasCtx: CanvasRenderingContext2D | null | undefined
const SAMPLE = 'mmmmmmmmmmlli1WQ@#0O ÅÉ漢字'

/**
 * Whether the browser can render `family` (installed, or loaded as a file).
 * `document.fonts.check()` returns true for unknown names in Chromium, so this compares text widths
 * against generic fallbacks instead.
 */
export function isFontAvailable(family: string): boolean {
  if (!family) return false
  if (canvasCtx === undefined) canvasCtx = document.createElement('canvas').getContext('2d')
  const ctx = canvasCtx
  if (!ctx) return false
  const q = cssFamily(family)
  for (const generic of ['monospace', 'serif', 'sans-serif']) {
    ctx.font = `72px ${generic}`
    const base = ctx.measureText(SAMPLE).width
    ctx.font = `72px ${q}, ${generic}`
    if (Math.abs(ctx.measureText(SAMPLE).width - base) > 0.5) return true
  }
  return false
}

// ---------- Installed fonts (Local Font Access API) ----------

type LocalFontData = { family: string }
type QueryLocalFonts = () => Promise<LocalFontData[]>

export const canListInstalledFonts = () =>
  typeof window !== 'undefined' && typeof (window as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts === 'function'

export type InstalledFontsResult = { ok: true; families: string[] } | { ok: false; reason: 'unsupported' | 'denied' }

let installedCache: string[] | null = null

/** Lists installed font families. Call from a click: the browser may ask the user for permission. */
export async function listInstalledFonts(): Promise<InstalledFontsResult> {
  if (installedCache) return { ok: true, families: installedCache }
  const query = (window as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts
  if (typeof query !== 'function') return { ok: false, reason: 'unsupported' }
  try {
    const fonts = await query.call(window)
    const families = [...new Set(fonts.map((f) => f.family).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    )
    // An empty list means the permission was refused silently; treat it like a refusal so the typed-name path shows.
    if (!families.length) return { ok: false, reason: 'denied' }
    installedCache = families
    return { ok: true, families }
  } catch {
    return { ok: false, reason: 'denied' }
  }
}

// ---------- Font files (IndexedDB + FontFace) ----------

const DB_NAME = 'lyricroom-fonts'
const STORE = 'fonts'
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('lyricroom-fonts') : null

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode)
      const req = run(t.objectStore(STORE))
      t.oncomplete = () => resolve(req.result)
      t.onerror = () => reject(t.error)
      t.onabort = () => reject(t.error)
    })
  } finally {
    db.close()
  }
}

const registered = new Map<string, FontFace>()
/**
 * Families registered in this window but not (yet) in the DB: adds in progress, and fonts whose save failed.
 * A sync from another window must not remove these.
 */
const localOnly = new Set<string>()
let fonts: StoredFont[] = []
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const meta = ({ id, name, family, size, addedAt }: StoredRecord): StoredFont => ({ id, name, family, size, addedAt })

async function register(rec: StoredRecord): Promise<void> {
  if (registered.has(rec.family)) return
  const face = new FontFace(rec.family, rec.data, { display: 'swap' })
  await face.load()
  document.fonts.add(face)
  registered.set(rec.family, face)
}

/** Reads every stored font file and registers it. Unreadable entries are skipped, never fatal. */
async function syncFromDb(): Promise<void> {
  let records: StoredRecord[] = []
  try {
    records = await tx<StoredRecord[]>('readonly', (s) => s.getAll())
  } catch {
    records = []
  }
  const ids = new Set(records.map((r) => r.family))
  for (const [family, face] of registered) {
    if (!ids.has(family) && !localOnly.has(family)) {
      document.fonts.delete(face)
      registered.delete(family)
    }
  }
  const ok: StoredFont[] = []
  await Promise.all(
    records.map(async (r) => {
      try {
        await register(r)
        ok.push(meta(r))
      } catch {
        // A file that no longer parses is left out of the list.
      }
    }),
  )
  const kept = fonts.filter((f) => localOnly.has(f.family) && !ids.has(f.family))
  fonts = [...ok, ...kept].sort((a, b) => a.addedAt - b.addedAt)
  emit()
}

/** Started at import so saved fonts are registered while the first frame renders. */
export const fontsReady: Promise<void> = typeof indexedDB === 'undefined' ? Promise.resolve() : syncFromDb()
channel?.addEventListener('message', () => void syncFromDb())

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)

/** `warning`: the font works now but couldn't be saved. */
export type AddFontResult = { ok: true; font: StoredFont; warning?: string } | { ok: false; error: string }

/** Validates, registers and stores a font file. Nothing is uploaded anywhere. */
export async function addFontFile(file: File): Promise<AddFontResult> {
  if (!FONT_EXT.test(file.name)) return { ok: false, error: 'Choose a .ttf, .otf, .woff or .woff2 file.' }
  if (file.size > MAX_FONT_BYTES) {
    return { ok: false, error: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_FONT_MB} MB.` }
  }
  if (file.size === 0) return { ok: false, error: 'That file is empty.' }
  const name = cleanFontName(file.name.replace(FONT_EXT, '').replace(/[-_]+/g, ' ')) || 'Custom font'
  const existing = fonts.find((f) => f.name === name && f.size === file.size)
  if (existing) return { ok: true, font: existing }
  const id = newId()
  const rec: StoredRecord = { id, name, family: FILE_FAMILY_PREFIX + id, size: file.size, addedAt: Date.now(), data: await file.arrayBuffer() }
  localOnly.add(rec.family)
  try {
    await register(rec)
  } catch {
    localOnly.delete(rec.family)
    return { ok: false, error: "That file couldn't be read as a font. It may be damaged or in an unsupported format." }
  }
  try {
    await tx('readwrite', (s) => s.put(rec))
  } catch {
    // Still usable for this session; it stays in localOnly so syncs keep it.
    fonts = [...fonts, meta(rec)]
    emit()
    return { ok: true, font: meta(rec), warning: "The font works for now but couldn't be saved, so it will be gone after a restart." }
  }
  localOnly.delete(rec.family)
  fonts = [...fonts, meta(rec)]
  emit()
  channel?.postMessage('changed')
  return { ok: true, font: meta(rec) }
}

export async function removeFontFile(id: string): Promise<void> {
  const font = fonts.find((f) => f.id === id)
  try {
    await tx('readwrite', (s) => s.delete(id))
  } catch {
    // Fall through: still drop it from this window.
  }
  if (font) {
    const face = registered.get(font.family)
    if (face) document.fonts.delete(face)
    registered.delete(font.family)
    localOnly.delete(font.family)
  }
  fonts = fonts.filter((f) => f.id !== id)
  emit()
  channel?.postMessage('changed')
}

/** The user's loaded font files, live across windows. */
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export const useFontFiles = (): StoredFont[] => useSyncExternalStore(subscribe, () => fonts)

export const isFileFontValue = (value: string | null) =>
  !!value && isUserFontValue(value) && primaryFamily(value).startsWith(FILE_FAMILY_PREFIX)
