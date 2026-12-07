import * as Popover from '@radix-ui/react-popover'
import { clsx } from 'clsx'
import { Command } from 'cmdk'
import { Check, ChevronDown, FileUp, Search, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  addFontFile,
  canListInstalledFonts,
  cleanFontName,
  cssFamily,
  FONT_FILE_ACCEPT,
  isFileFontValue,
  isFontAvailable,
  isUserFontValue,
  listInstalledFonts,
  MAX_FONT_MB,
  primaryFamily,
  removeFontFile,
  useFontFiles,
} from '../lib/customFonts'
import { FONTS } from '../lib/settings'

const ITEM =
  'flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm outline-none select-none data-[selected=true]:bg-white/10 data-[disabled=true]:opacity-50'
const SMALL_BTN =
  'press inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-xs text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-40'
/** Cap on rendered installed-font rows; the search narrows the rest. */
const LIST_CAP = 120

type Installed =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'list'; families: string[] }
  | { status: 'unavailable'; reason: 'unsupported' | 'denied' }

type Props = { value: string | null; onChange: (font: string | null) => void }

/**
 * Font control: one button that opens a card with a search field, every font (built-in, the user's
 * font files, installed fonts) and "Add font file…". Keyboard: arrows move, Enter picks (cmdk).
 */
export function FontPicker({ value, onChange }: Props) {
  const files = useFontFiles()
  const fileInput = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [installed, setInstalled] = useState<Installed>({ status: 'idle' })
  const [checked, setChecked] = useState<{ name: string; found: boolean } | null>(null)
  /** Highlighted cmdk item (controlled, so a found typed name can take the highlight). */
  const [active, setActive] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'error' | 'warning'; text: string } | null>(null)

  const userFamily = isUserFontValue(value) ? primaryFamily(value) : ''
  const selectedFile = isFileFontValue(value) ? files.find((f) => f.family === userFamily) : undefined
  const missingFile = isFileFontValue(value) && !selectedFile
  const installedFamily = isUserFontValue(value) && !isFileFontValue(value) ? userFamily : null
  const builtIn = FONTS.find((f) => f.value === value)

  const currentLabel = builtIn?.label ?? selectedFile?.name ?? installedFamily ?? 'Missing font · theme font'
  const currentFamily = builtIn ? (builtIn.value ?? undefined) : value && !missingFile ? `${value}, system-ui` : undefined

  const name = cleanFontName(query)
  const q = name.toLowerCase()
  const builtInMatches = FONTS.filter((f) => !q || f.label.toLowerCase().includes(q))
  const fileMatches = files.filter((f) => !q || f.name.toLowerCase().includes(q))
  const allInstalled = installed.status === 'list' ? installed.families : []
  const installedMatches = q ? allInstalled.filter((f) => f.toLowerCase().includes(q)) : allInstalled
  // The current installed font, when the full list hasn't been loaded.
  const showCurrentInstalled =
    !!installedFamily && installed.status !== 'list' && (!q || installedFamily.toLowerCase().includes(q))
  const exact =
    installedMatches.some((f) => f.toLowerCase() === q) ||
    builtInMatches.some((f) => f.label.toLowerCase() === q) ||
    fileMatches.some((f) => f.name.toLowerCase() === q) ||
    (showCurrentInstalled && installedFamily!.toLowerCase() === q)

  // Typed-name check, once the user pauses typing (errors only after they finish).
  useEffect(() => {
    if (!open || !name || exact) return
    const t = setTimeout(() => {
      const found = isFontAvailable(name)
      setChecked({ name, found })
      if (found) setActive(`typed:${name}`)
    }, 400)
    return () => clearTimeout(t)
  }, [open, name, exact])
  const check = checked && checked.name === name && !exact ? checked : null

  const choose = (font: string | null) => {
    onChange(font)
    setOpen(false)
  }

  /** Runs from a click or Enter so the browser can show its permission prompt. */
  const showInstalled = () => {
    if (!canListInstalledFonts()) {
      setInstalled({ status: 'unavailable', reason: 'unsupported' })
      return
    }
    setInstalled({ status: 'loading' })
    void listInstalledFonts().then((r) =>
      setInstalled(r.ok ? { status: 'list', families: r.families } : { status: 'unavailable', reason: r.reason }),
    )
  }

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setMessage(null)
    const res = await addFontFile(file)
    setBusy(false)
    if (res.ok) {
      onChange(cssFamily(res.font.family))
      if (res.warning) setMessage({ tone: 'warning', text: res.warning })
    } else setMessage({ tone: 'error', text: res.error })
  }

  const remove = async (id: string, family: string) => {
    if (userFamily === family) onChange(null)
    await removeFontFile(id)
  }

  const messageClass = message?.tone === 'error' ? 'text-rose-300' : message ? 'text-amber-200' : 'text-white/60'

  return (
    <div data-tour="font" className="pb-4">
      <div className="pb-2 text-xs font-medium tracking-wide text-white/60 uppercase">Font</div>
      <Popover.Root
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          if (o) {
            setQuery('')
            setChecked(null)
          }
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={`Font: ${currentLabel}`}
            className="press flex w-full min-w-0 items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-left text-sm outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60 data-[state=open]:bg-white/10"
          >
            <span className="min-w-0 flex-1 truncate" style={{ fontFamily: currentFamily }}>
              {currentLabel}
            </span>
            <ChevronDown className="size-[1em] shrink-0 text-white/60" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="bottom"
            align="start"
            sideOffset={8}
            collisionPadding={16}
            className="z-50 flex max-h-[min(480px,var(--radix-popover-content-available-height))] w-[min(320px,calc(100vw-32px))] flex-col rounded-2xl border border-white/10 bg-[#1c1c1c] p-2 text-white shadow-[0_16px_48px_rgba(0,0,0,0.5)] outline-none"
          >
            <Command
              label="Fonts"
              shouldFilter={false}
              loop
              value={active}
              onValueChange={setActive}
              className="flex min-h-0 flex-1 flex-col [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-white/60"
            >
              <label className="flex items-center gap-2 rounded-lg border border-white/15 bg-[#141414] px-2 py-1 focus-within:border-white/40">
                <Search className="size-[1em] shrink-0 text-sm text-white/60" />
                <span className="sr-only">Search fonts</span>
                <Command.Input
                  autoFocus
                  value={query}
                  onValueChange={setQuery}
                  maxLength={100}
                  spellCheck={false}
                  placeholder="Search or type a font name"
                  className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none select-text placeholder:text-white/50"
                />
              </label>

              <Command.List className="-mx-2 mt-2 min-h-0 flex-1 overflow-y-auto px-2">
                {/* First, so Enter picks a typed name that was found. */}
                {check && (
                  <Command.Group heading="By name">
                    {check.found ? (
                      <Command.Item value={`typed:${check.name}`} onSelect={() => choose(cssFamily(check.name))} className={ITEM}>
                        <span className="min-w-0 flex-1 truncate" style={{ fontFamily: `${cssFamily(check.name)}, system-ui` }}>
                          Use “{check.name}”
                        </span>
                        <span className="shrink-0 text-xs text-emerald-300">Found</span>
                      </Command.Item>
                    ) : (
                      <p aria-live="polite" className="px-2 py-1 text-xs text-rose-300">
                        “<span className="inline-block max-w-40 truncate align-bottom">{check.name}</span>” isn't available
                        here. Check the spelling, or add the font file.
                      </p>
                    )}
                  </Command.Group>
                )}
                {builtInMatches.length > 0 && (
                  <Command.Group heading="Built in">
                    {builtInMatches.map((f) => (
                      <Item
                        key={f.label}
                        value={`builtin:${f.label}`}
                        on={value === f.value}
                        onSelect={() => choose(f.value)}
                        fontFamily={f.value ?? undefined}
                        label={f.label}
                      />
                    ))}
                    {missingFile && !q && (
                      <Item value="missing" on onSelect={() => setOpen(false)} label="Removed font · using theme font" hint="Missing" />
                    )}
                  </Command.Group>
                )}

                {fileMatches.length > 0 && (
                  <Command.Group heading="Your font files">
                    {fileMatches.map((f) => (
                      <div key={f.id} className="flex min-w-0 items-center gap-1">
                        <Item
                          value={`file:${f.id}`}
                          on={selectedFile?.id === f.id}
                          onSelect={() => choose(cssFamily(f.family))}
                          fontFamily={`${cssFamily(f.family)}, system-ui`}
                          label={f.name}
                          className="flex-1"
                        />
                        {/* Outside the item: reachable with Tab, so the arrow keys still only move between fonts. */}
                        <button
                          type="button"
                          aria-label={`Remove ${f.name}`}
                          title="Remove font"
                          onClick={() => void remove(f.id, f.family)}
                          className="press grid size-8 shrink-0 place-items-center rounded-lg text-white/60 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
                        >
                          <Trash2 className="size-[1em] text-sm" />
                        </button>
                      </div>
                    ))}
                  </Command.Group>
                )}

                <Command.Group heading="On this computer">
                  {showCurrentInstalled && (
                    <Item
                      value={`local:${installedFamily}`}
                      on
                      onSelect={() => setOpen(false)}
                      fontFamily={`${cssFamily(installedFamily!)}, system-ui`}
                      label={installedFamily!}
                    />
                  )}
                  {installed.status === 'idle' && (
                    <Command.Item value="action:show-installed" onSelect={showInstalled} className={clsx(ITEM, 'text-white/80')}>
                      Show installed fonts…
                    </Command.Item>
                  )}
                  {installed.status === 'loading' && (
                    <Command.Loading>
                      <Note>Asking for your font list…</Note>
                    </Command.Loading>
                  )}
                  {installed.status === 'unavailable' && (
                    <Note>
                      {installed.reason === 'denied'
                        ? "The font list wasn't allowed. Type a font's name above instead."
                        : "This system can't list your fonts. Type a font's name above instead."}
                    </Note>
                  )}
                  {installedMatches.slice(0, LIST_CAP).map((f) => (
                    <Item
                      key={f}
                      value={`local:${f}`}
                      on={installedFamily === f}
                      onSelect={() => choose(cssFamily(f))}
                      fontFamily={`${cssFamily(f)}, system-ui`}
                      label={f}
                    />
                  ))}
                  {installedMatches.length > LIST_CAP && (
                    <Note>
                      Showing {LIST_CAP} of {installedMatches.length}. Keep typing to narrow it down.
                    </Note>
                  )}
                </Command.Group>

              </Command.List>
            </Command>

            <div className="mt-2 border-t border-white/10 pt-2">
              <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => fileInput.current?.click()}>
                <FileUp className="size-[1em]" />
                {busy ? 'Loading…' : 'Add font file…'}
              </button>
              <p aria-live="polite" className={clsx('pt-2 text-xs', messageClass)}>
                {message?.text ?? `.ttf, .otf, .woff or .woff2, up to ${MAX_FONT_MB} MB. Files stay on this computer.`}
              </p>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {/* Outside the card so a pick still lands if the card closes while the file dialog is open. */}
      <input ref={fileInput} type="file" accept={FONT_FILE_ACCEPT} className="hidden" onChange={(e) => void onFile(e)} />
      {message && !open && (
        <p aria-live="polite" className={clsx('pt-2 text-xs', messageClass)}>
          {message.text}
        </p>
      )}
    </div>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="px-2 py-1 text-xs text-white/60">{children}</p>

function Item({
  value,
  on,
  onSelect,
  fontFamily,
  hint,
  label,
  className,
}: {
  value: string
  on: boolean
  onSelect: () => void
  fontFamily?: string
  hint?: string
  label: string
  className?: string
}) {
  return (
    <Command.Item value={value} onSelect={onSelect} title={label} className={clsx(ITEM, on && 'bg-white/5', className)}>
      <span className="min-w-0 flex-1 truncate" style={{ fontFamily }}>
        {label}
      </span>
      {hint && <span className="shrink-0 text-xs text-white/60">{hint}</span>}
      {on && !hint && <Check aria-label="Current font" className="size-[1em] shrink-0" />}
    </Command.Item>
  )
}
