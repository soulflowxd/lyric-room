import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import { useClock } from '../lib/clock'
import type { Lyrics, Track, ThemeDef, ThemeProps } from '../lib/types'
import { canvasStyle, mix, rgba, toRgb, type RGB } from '../visualizers/canvas'

/**
 * Sphere: Roll's one-huge-extruded-word drum, but the drum changes axis line by line.
 * Words only ever move the way you read, never backwards: each line either rolls UP like Roll
 * (new word from below, sung words over the top) or swings round a vertical drum toward the
 * start of the line (new word in from the right, sung words away to the left; mirrored for
 * right-to-left scripts). Lines alternate between the two.
 * Many sideways lines also arrive with a 90° cube-face turn of the whole stack, always spinning
 * the same way (clockwise; anticlockwise for right-to-left). Only sideways lines turn, because
 * that spin is the one that keeps every word moving the reading way while it happens: the new
 * line starts out rolling up and swings round to rolling sideways, and the old line's words swing
 * from above round to the side, still moving away. (A turn into an up-rolling line would start
 * it sliding the wrong way, so those never turn.)
 * Each word keeps its own line's axis for life, so the sequence stays continuous and never snaps.
 */

const TOP_BAR = 56
/** Angle between neighbouring words on the drum (rad): tight for up/down, wide for left/right. */
const STEP_V = (34 * Math.PI) / 180
const STEP_H = (64 * Math.PI) / 180
/** Words further than this (in words) behind the current one are not drawn. */
const BEHIND_V = 9
const BEHIND_H = 4.5
/** Unsynced lyrics: one word per this many seconds. */
const UNSYNCED_STEP = 0.55
/** The front word fits this fraction of the visible width / height. */
const FIT = 0.88
/** Largest pulse factor on the current word; the fit leaves room for it. */
const PULSE_MAX = 1.12
/** Camera distance in drum radii. */
const FR = 3.4
const QUARTER = Math.PI / 2
const DOTS = '• • •'

type Token = { text: string; start: number; line: number; kind: 'word' | 'gap' | 'intro' }
/** 0 up, 1 down, 2 left, 3 right (direction the sung words travel away in). */
type Dir = 0 | 1 | 2 | 3
const DIR_VEC: [number, number][] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
]
const isH = (d: Dir) => d >= 2
/** Hebrew, Arabic, Syriac, Thaana, N'Ko and Persian/Urdu presentation forms: scripts read right to left. */
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/
/** True when most of the lyric's letters are in a right-to-left script. */
function isRtl(lyrics: Lyrics): boolean {
  let rtl = 0
  let ltr = 0
  for (const l of lyrics.lines)
    for (const ch of l.text) {
      if (RTL.test(ch)) rtl++
      else if (/\p{L}/u.test(ch)) ltr++
    }
  return rtl > ltr
}
type Plan = { dir: Dir; turns: number }
type Geo = { ux: number; uy: number; R: number; F: number; camX: number; camY: number; phi: number; step: number; behind: number; h: boolean }

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
/** Smoothstep; works with a > b for a falling edge. */
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
/** Deterministic 0..1 hash of two integers. */
const hash = (a: number, b: number) => {
  let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35)
  x ^= x >>> 16
  x = Math.imul(x, 0x7feb352d)
  x ^= x >>> 15
  x = Math.imul(x, 0x846ca68b)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}
const strHash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

function buildTokens(lyrics: Lyrics, track: Track | null): { tokens: Token[]; intro: number } {
  const tokens: Token[] = []
  if (!lyrics.synced) {
    lyrics.lines.forEach((l, li) => {
      if (l.gap || !l.text.trim()) return
      l.text
        .split(/\s+/)
        .filter(Boolean)
        .forEach((text) => tokens.push({ text, start: 0, line: li, kind: 'word' }))
    })
    if (!tokens.length) tokens.push({ text: DOTS, start: 0, line: 0, kind: 'gap' })
    return { tokens, intro: 0 }
  }
  const title = track?.title?.split(/\s+/).filter(Boolean) ?? []
  ;(title.length ? title : [DOTS]).forEach((text) => tokens.push({ text, start: -Infinity, line: -1, kind: 'intro' }))
  const intro = tokens.length
  lyrics.lines.forEach((l, li) => {
    if (l.gap || !l.text.trim()) {
      tokens.push({ text: DOTS, start: l.start, line: li, kind: 'gap' })
      return
    }
    const ws = l.words.filter((w) => w.text.trim())
    if (ws.length) {
      ws.forEach((w) => tokens.push({ text: w.text.trim(), start: w.start, line: li, kind: 'word' }))
    } else {
      const parts = l.text.split(/\s+/).filter(Boolean)
      const dur = Math.max(1, l.end - l.start) * 0.8
      parts.forEach((text, i) => tokens.push({ text, start: l.start + (dur * i) / parts.length, line: li, kind: 'word' }))
    }
  })
  return { tokens, intro }
}

/** Index of the last token with start <= t. */
function findToken(tokens: Token[], t: number): number {
  let lo = 0
  let hi = tokens.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tokens[mid].start <= t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

function SphereTheme(props: ThemeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const getTime = useClock()
  const audio = useAudioRef()
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')

    let w = 1
    let h = 1
    let dpr = 1
    const resize = () => {
      const r = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, propsRef.current.preview ? 1 : 2)
      w = Math.max(1, r.width)
      h = Math.max(1, r.height)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    // Text widths depend on font metrics: re-measure once webfonts are in.
    const widths = new Map<string, number>()
    let disposed = false
    let lastFont = ''
    const fontsIn = () => {
      if (!disposed) widths.clear()
    }
    document.fonts?.ready.then(fontsIn)
    const measure = (text: string, font: string) => {
      const key = `${font}|${text}`
      let v = widths.get(key)
      if (v === undefined) {
        if (widths.size > 600) widths.clear()
        ctx.font = `100px ${font}`
        v = ctx.measureText(text).width / 100
        widths.set(key, v)
      }
      return v
    }

    // Token sequence (rebuilt when lyrics / track change).
    let seqLyrics: Lyrics | null = null
    let seqTitle: string | undefined
    let seq: { tokens: Token[]; intro: number } = { tokens: [], intro: 0 }

    // Per-line plan: roll direction + cumulative quarter turns. Index = line + 1 (intro is line -1).
    let plans: Plan[] = []
    let seed = 0
    // Words travel the way text flows past when you read: up the page (like Roll), and sideways
    // against the reading direction, so for English new words come in from the right and leave to
    // the left; for Arabic, Hebrew and similar it's mirrored.
    let sideDir: Dir = 2
    // The one spin that keeps a turning sideways line moving the reading way (see the top comment).
    let spin = 1
    const planAt = (L: number): Plan => {
      const i = Math.max(0, L + 1)
      while (plans.length <= i) {
        const j = plans.length
        if (j === 0) {
          plans.push({ dir: 0, turns: 0 })
          continue
        }
        const prev = plans[j - 1]
        const r1 = hash(seed, j * 3 + 1)
        const r2 = hash(seed, j * 3 + 2)
        // Only two directions follow reading order (up, and sideways against the script), so mostly
        // alternate between them and sometimes keep the same one for another line.
        const dir: Dir = r1 < 0.7 ? (isH(prev.dir) ? 0 : sideDir) : prev.dir
        // Turn into most new sideways lines, and now and then between two sideways lines.
        const turn = isH(dir) && r2 < (isH(prev.dir) ? 0.25 : 0.7) ? spin : 0
        plans.push({ dir, turns: prev.turns + turn })
      }
      return plans[i]
    }

    // Roll state, in "word steps"; turn state, in quarter turns.
    let pos = NaN
    let vel = 0
    let turnPos = NaN
    let turnVel = 0
    let rimH = 0
    let clock = 0
    let shownIdx = -1
    let prevIdx = -1
    let fadeStart = 0

    let raf = 0
    let last = performance.now()

    const tick = (nowMs: number) => {
      raf = requestAnimationFrame(tick)
      if (document.hidden) {
        last = nowMs
        return
      }
      const p = propsRef.current
      const reduced = mq.matches
      const rawDt = Math.max(0, (nowMs - last) / 1000)
      const dt = Math.min(0.05, rawDt)
      const springDt = Math.min(0.5, rawDt)
      last = nowMs
      clock += dt
      const a = audio.current
      const preview = !!p.preview
      const overlay = !!p.overlay || p.palette.bg === 'transparent'

      if (p.font !== lastFont) {
        lastFont = p.font
        widths.clear()
        document.fonts?.load(`64px ${p.font}`).then(fontsIn, () => {})
      }
      if (p.lyrics !== seqLyrics || p.track?.title !== seqTitle) {
        seqLyrics = p.lyrics
        seqTitle = p.track?.title
        seq = buildTokens(p.lyrics, p.track)
        seed = strHash(`${seqTitle ?? ''}|${p.lyrics.lines.length}|${p.lyrics.lines[0]?.text ?? ''}`)
        plans = []
        sideDir = isRtl(p.lyrics) ? 3 : 2
        spin = sideDir === 2 ? 1 : -1
      }
      const { tokens } = seq
      const n = tokens.length
      const synced = p.lyrics.synced
      const lineCount = Math.max(1, p.lyrics.lines.length)

      // ---- which word is current ----
      let target: number
      let pop: number
      if (synced) {
        const t = getTime()
        target = findToken(tokens, t)
        const st = tokens[target].start
        pop = Number.isFinite(st) ? Math.exp(-Math.max(0, t - st) / 220) : 0
      } else {
        target = Math.floor(clock / UNSYNCED_STEP)
        pop = Math.exp(-((clock % UNSYNCED_STEP) * 1000) / 220)
      }
      const tokAt = (k: number): Token | undefined => (synced ? tokens[k] : tokens[((k % n) + n) % n])
      /** Line of word k; unsynced lyrics loop, so each loop gets fresh (virtual) line numbers. */
      const lineOf = (k: number, tok: Token) => (synced ? tok.line : tok.line + Math.floor(k / n) * lineCount)
      const curTok = tokAt(target)
      const curL = curTok ? lineOf(target, curTok) : -1
      const curPlan = planAt(curL)
      if (target !== shownIdx) {
        prevIdx = shownIdx
        shownIdx = target
        fadeStart = clock
      }

      // ---- motion: critically damped springs for the roll and the quarter turns ----
      const idle = 0
      if (Number.isNaN(pos)) pos = target - (reduced ? 0 : 1.5)
      if (Number.isNaN(turnPos)) turnPos = curPlan.turns
      if (reduced) {
        pos = target
        vel = 0
        turnPos = curPlan.turns
        turnVel = 0
      } else {
        // After a seek don't tumble through dozens of words or spin through many turns.
        // Far seeks, and any seek backwards, re-enter by rolling forward into place.
        if (Math.abs(target - pos) > 6 || target < pos - 0.5) {
          pos = target - 1.4 // always roll forward into place, even after seeking back
          vel = 0
        }
        // Turns only ever spin forward (`spin`'s way). After a far seek or any seek back, settle
        // straight into place instead of unwinding, which would spin and slide the wrong way.
        if ((curPlan.turns - turnPos) * spin > 1.5 || (curPlan.turns - turnPos) * spin < -0.01) {
          turnPos = curPlan.turns
          turnVel = 0
        }
        const k = 80
        const c = 2 * Math.sqrt(k)
        const kt = 46
        const ctn = 2 * Math.sqrt(kt)
                // Sub-stepped so the motion keeps real time even when frames are slow.
        const steps = Math.ceil(springDt / (1 / 120))
        const h1 = springDt / steps
        for (let i = 0; i < steps; i++) {
          vel += ((target + idle - pos) * k - vel * c) * h1
          pos += vel * h1
          // One-way only: never overshoot the word and come back.
          if (pos > target) {
            pos = target
            vel = 0
          }
          turnVel += ((curPlan.turns - turnPos) * kt - turnVel * ctn) * h1
          turnPos += turnVel * h1
        }
      }
      rimH += ((isH(curPlan.dir) ? 1 : 0) - rimH) * (reduced ? 1 : 1 - Math.exp(-dt * 5))

      // ---- geometry ----
      const top = preview ? 0 : TOP_BAR
      const areaH = Math.max(1, h - top)
      const cx = w / 2
      const cy = top + areaH / 2
      const base = Math.max(10, Math.min(areaH * 0.42, w * 0.5))
      const Rv = base
      const Rh = Math.max(base, Math.min(w * 0.4, base * 1.6))
      const s0 = FR / (FR - 1)
      const speed = Math.min(Math.abs(vel), 8)
      const camMain = reduced ? 0.25 : 0.32 + 0.14 * Math.sin(clock * 0.31) + speed * 0.025
      const camSide = reduced ? 0 : 0.22 * Math.sin(clock * 0.23)
      const wob = reduced ? 0 : 0.035 * Math.sin(clock * 0.27)
      const px = clamp(base * 0.5 * clamp(p.scale, 0.6, 1.8), 8, 900)
      const depth = px * 0.3
      const fitW = w * FIT
      const fitH = areaH * FIT

      const geos: Geo[] = ([0, 1, 2, 3] as Dir[]).map((d) => {
        const [ux, uy] = DIR_VEC[d]
        const hz = isH(d)
        const R = hz ? Rh : Rv
        // Camera sits off-centre along the roll axis so the extrusion shows on the curving side.
        const camX = hz ? camMain * R : camSide * R
        const camY = hz ? camSide * R * 0.6 : camMain * R
        const F = R * FR
        return {
          ux,
          uy,
          R,
          F,
          camX,
          camY,
          phi: Math.atan2(-(camX * ux + camY * uy), F),
          step: hz ? STEP_H : STEP_V,
          behind: preview ? (hz ? 3 : 5) : hz ? BEHIND_H : BEHIND_V,
          h: hz,
        }
      })

      // ---- colours ----
      const pal = p.palette
      const textC = toRgb(pal.text)
      const hl = toRgb(pal.highlight)
      const accent = toRgb(pal.accent)
      const deep = mix(accent, [0, 0, 0], 0.55)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.shadowBlur = 0
      if (overlay) ctx.clearRect(0, 0, w, h)
      else {
        ctx.fillStyle = pal.bg
        ctx.fillRect(0, 0, w, h)
        // Big soft drifting colour blobs.
        const blobs: [RGB, number, number, number, number][] = [
          [accent, 0.21, 0.17, 0.3, 0.28],
          [textC, 0.13, 0.29, 0.75, 0.62],
          [hl, 0.09, 0.11, 0.62, 0.22],
          [toRgb(pal.secondary), 0.17, 0.23, 0.25, 0.8],
        ]
        const count = preview ? 2 : blobs.length
        const big = Math.max(w, h)
        for (let i = 0; i < count; i++) {
          const [col, fx, fy, bx, by] = blobs[i]
          const x = w * (bx + 0.16 * Math.sin(clock * fx + i * 1.7))
          const y = h * (by + 0.14 * Math.cos(clock * fy + i * 2.3))
          const rad = big * (0.42 + 0.06 * Math.sin(clock * 0.2 + i))
          const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
          const al = (i === 0 ? 0.24 : 0.14) * (1 + 0.25 * a.bass)
          g.addColorStop(0, rgba(col, al))
          g.addColorStop(0.5, rgba(col, al * 0.4))
          g.addColorStop(1, rgba(col, 0))
          ctx.fillStyle = g
          ctx.fillRect(0, 0, w, h)
        }
      }

      // ---- faint drum rims (follow the current line's axis and turn) ----
      if (!preview) {
        const rr = wob + (curPlan.turns - turnPos) * QUARTER
        ctx.setTransform(dpr * Math.cos(rr), dpr * Math.sin(rr), -dpr * Math.sin(rr), dpr * Math.cos(rr), dpr * cx, dpr * cy)
        ctx.lineWidth = 1
        const rimA = overlay ? 0.1 : 0.08
        if (rimH < 0.99) {
          // Horizontal-axis drum: rims left and right of the word.
          const half = Math.min(w * 0.47, fitW / 2 + px * 0.3)
          ctx.strokeStyle = rgba(textC, rimA * (1 - rimH))
          for (const side of [-1, 1]) {
            ctx.beginPath()
            ctx.ellipse(side * half, 0, Rv * 0.1, Rv * 1.02, 0, side < 0 ? QUARTER : -QUARTER, side < 0 ? QUARTER * 3 : QUARTER)
            ctx.stroke()
          }
        }
        if (rimH > 0.01) {
          // Vertical-axis drum: rims above and below the word.
          const half = Math.min(areaH * 0.46, px * 0.95)
          const rx = Math.min(Rh * 1.02, w * 0.47)
          ctx.strokeStyle = rgba(textC, rimA * rimH)
          for (const side of [-1, 1]) {
            ctx.beginPath()
            ctx.ellipse(0, side * half, rx, Rh * 0.1, 0, side < 0 ? Math.PI : 0, side < 0 ? Math.PI * 2 : Math.PI)
            ctx.stroke()
          }
        }
      }

      // ---- words ----
      let rc = 1
      let rs = 0
      /** Draw text on drum `g` at angle theta / radius r, the whole frame turned by (rc, rs). */
      const drawAt = (g: Geo, theta: number, r: number, scale: number, fill: string, text: string) => {
        const along = r * Math.sin(theta)
        const z = r * Math.cos(theta)
        const s = g.F / (g.F - z)
        // Shift so the front face sits dead centre; deeper layers drift toward the camera offset.
        const lx = g.ux * along * s + g.camX * (s0 - s)
        const ly = g.uy * along * s + g.camY * (s0 - s)
        const f = Math.cos(theta + g.phi)
        if (Math.abs(f) < 0.02) return
        const ax = (g.h ? f : 1) * s * scale
        const ay = (g.h ? 1 : f) * s * scale
        const X = cx + lx * rc - ly * rs
        const Y = cy + lx * rs + ly * rc
        ctx.setTransform(dpr * ax * rc, dpr * ax * rs, -dpr * ay * rs, dpr * ay * rc, dpr * X, dpr * Y)
        ctx.fillStyle = fill
        ctx.fillText(text, 0, 0)
      }

      type Item = { k: number; tok: Token; g: Geo; theta: number; alpha: number; c: number; rot: number; fit: number }
      const items: Item[] = []
      /** Largest word scale that keeps the front face (rotated by rot, pulsing) inside the fit box. */
      const fitFor = (text: string, rot: number) => {
        const tw = measure(text, p.font) * px * s0 * PULSE_MAX
        const th = px * 1.05 * s0 * PULSE_MAX
        const ac = Math.abs(Math.cos(rot))
        const as = Math.abs(Math.sin(rot))
        return Math.min(1, fitW / Math.max(1, ac * tw + as * th), fitH / Math.max(1, as * tw + ac * th))
      }

      if (reduced) {
        const f = smooth(0, 0.3, clock - fadeStart)
        const push = (k: number, alpha: number, front: boolean) => {
          const tok = tokAt(k)
          if (!tok) return
          const g = geos[planAt(lineOf(k, tok)).dir]
          const it = { k, tok, g, theta: 0, alpha, c: 1, rot: 0, fit: fitFor(tok.text, 0) }
          if (front) items.push(it)
          else items.unshift(it)
        }
        push(shownIdx, f, true)
        if ((prevIdx >= 0 || !synced) && f < 1) push(prevIdx, 1 - f, false)
      } else {
        const behind = preview ? 5 : BEHIND_V
        for (let k = Math.floor(pos) - behind; k <= Math.ceil(pos) + 2; k++) {
          const tok = tokAt(k)
          if (!tok) continue
          const L = lineOf(k, tok)
          const plan = planAt(L)
          const g = geos[plan.dir]
          const d = pos - k // > 0: already rolled past
          if (d > g.behind + 0.5) continue
          const theta = d * g.step
          const c = Math.cos(theta + g.phi)
          const cosT = Math.cos(theta)
          let alpha =
            c >= 0
              ? g.h
                ? 0.12 + 0.88 * smooth(0.25, 1, cosT)
                : 0.3 + 0.7 * smooth(0, 1, cosT)
              : (preview ? 0.18 : g.h ? 0.24 : 0.3) * smooth(0, 0.45, -c)
          alpha *= smooth(-1.15, -0.15, d) // upcoming words fade in as they roll in
          alpha *= smooth(g.behind, g.behind - 2, d) // the oldest ones fade out
          if (L !== curL) alpha *= 0.6
          const tr = Math.abs(plan.turns - turnPos)
          alpha *= Math.max(0, 1 - 0.6 * smooth(0.1, 1, tr) - 0.4 * smooth(1, 2, tr)) // turned-away lines fade
          const rot = wob + (plan.turns - turnPos) * QUARTER
          if (alpha > 0.01) items.push({ k, tok, g, theta, alpha, c, rot, fit: fitFor(tok.text, rot) })
        }
        // Far side first, then front faces from the edges toward the centre.
        items.sort((x, y) => x.c - y.c)
      }

      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `${px}px ${p.font}`

      const layers = preview ? 4 : 11
      const blur = !preview && !reduced && Math.abs(vel) > 1.4

      for (const it of items) {
        const { tok, g, theta, alpha } = it
        rc = Math.cos(it.rot)
        rs = Math.sin(it.rot)
        const isCur = it.k === target
        const pulse = isCur && !reduced ? 1 + 0.06 * pop + 0.035 * a.bass + 0.02 * a.beat : 1
        const scale = it.fit * Math.min(PULSE_MAX, pulse)
        const front = it.c >= 0
        // Light falls from the front, a touch from the leading side: faces turned toward us are brightest.
        const lit = 0.55 + 0.45 * Math.max(0, Math.cos(theta - 0.25))
        let face: RGB
        if (tok.kind === 'gap') face = mix(textC, hl, 0.5 + 0.5 * Math.sin(clock * 2.4))
        else if (tok.kind === 'intro') face = hl
        else face = isCur ? mix(textC, hl, 0.6 + 0.4 * pop) : textC
        face = mix([0, 0, 0], face, lit)

        // Motion smear along the roll (vertical for up/down drums, horizontal for left/right).
        if (blur && front) {
          const sm = clamp(vel, -10, 10) * g.step * 0.025
          for (let j = 3; j >= 1; j--) drawAt(g, theta - sm * j, g.R, scale, rgba(face, (alpha * 0.2) / j), tok.text)
        }

        // Extrusion: the same word at smaller radii, darker the deeper it goes. Draw far to near.
        const nl = front ? layers : Math.min(3, layers)
        for (let s = 0; s <= nl; s++) {
          const i = front ? nl - s : s
          if (i === 0) {
            const glow = isCur && front && tok.kind === 'word'
            if (glow) {
              ctx.shadowColor = rgba(hl, Math.min(0.9, 0.35 + 0.4 * pop + 0.3 * a.bass) * alpha)
              ctx.shadowBlur = px * (preview ? 0.12 : 0.28) * dpr * (1 + 0.5 * a.bass)
            }
            drawAt(g, theta, g.R, scale, rgba(face, alpha), tok.text)
            if (glow) ctx.shadowBlur = 0
          } else {
            const col = mix(mix(accent, deep, i / nl), [0, 0, 0], 1 - lit)
            drawAt(g, theta, g.R - (depth * i) / nl, scale, rgba(col, alpha * (front ? 1 : 0.8)), tok.text)
          }
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [getTime, audio])

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: props.overlay ? 'transparent' : props.palette.bg,
      }}
    >
      <canvas ref={canvasRef} style={canvasStyle} aria-hidden />
    </div>
  )
}

const sphere: ThemeDef = {
  id: 'sphere',
  name: 'Sphere',
  blurb: 'Roll, but the drum changes axis line by line, with 90° cube-face turns: words always roll up, or in from the side the way you read.',
  font: "'Archivo Black', system-ui",
  palette: {
    bg: '#120d0a',
    text: '#f3e6d4',
    highlight: '#ff6a4d',
    secondary: 'rgba(243,230,212,0.3)',
    accent: '#a8642a',
  },
  Component: SphereTheme,
}

export default sphere
