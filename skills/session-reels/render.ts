// Draws one frame of a reel onto a 2D canvas. A pure function of (reel, t): no state carries
// between frames, so playback, scrubbing and frame-by-frame export are identical.
// The look: notes from someone making something. Warm paper, one regular sans, short lines,
// screenshots pinned in like photos in a notebook. Nothing bold, nothing loud.
// The motion: opacity only. One scene fades out, the next fades in; screenshots move slowly or not at all.

import { fmtDuration, sceneAt, type Reel, type Scene } from './storyboard.ts'

// t: seconds into the scene, for a picture that moves
export type Assets = { image: (ref: number, t: number) => CanvasImageSource | null }
type Ctx = CanvasRenderingContext2D
type Of<K extends Scene['kind']> = Extract<Scene, { kind: K }>

export const SANS = '"Inter Variable", Inter, "Helvetica Neue", Arial, sans-serif'
export const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
const C = {
  paper: '#f6f5f1',
  card: '#ffffff',
  ink: '#262521',
  soft: '#55534d',
  dim: '#8f8c84',
  faint: '#bcb9b1',
  line: 'rgba(38,37,33,0.09)',
  add: '#3f8a5c',
  addBg: 'rgba(63,138,92,0.08)',
  del: '#b85c4a',
  delBg: 'rgba(184,92,74,0.07)',
}

// Feed apps cover the right edge (the action rail) and the bottom (caption, handle) of every
// video, so nothing that must be read goes there. In 1080×1920 frame pixels.
export const SAFE = { top: 220, right: 160, bottom: 460, left: 80 }
const RIGHT = 1080 - SAFE.right
const BOTTOM = 1920 - SAFE.bottom
const TEXT_W = RIGHT - SAFE.left

// One grid for every scene: a note at the top, the picture below it.
// Pictures may run under the rail; words never do.
// It starts low enough that the block sits near the middle of the frame, not against its top.
const NOTE_Y = 360
const MEDIA = { x: 60, y: 640, w: 960, h: BOTTOM - 640 }

// One family, one weight for words (400), sizes close together. Hierarchy comes from colour.
const TYPE = {
  note: `400 46px ${SANS}`,
  big: `400 60px ${SANS}`,
  small: `400 32px ${SANS}`,
  code: `400 27px ${MONO}`,
  codeSmall: `400 24px ${MONO}`,
}
const LH = { note: 62, big: 78, small: 44 }

// The transition between scenes, opacity only: out to paper, then in
const FADE_OUT = 0.2
const FADE_IN = 0.25

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const outCubic = (x: number) => 1 - Math.pow(1 - clamp(x), 3)
const inOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
const seg = (t: number, a: number, d: number) => clamp((t - a) / d)
// Text arriving: opacity 0 → 1 over half a second, starting at `at`
const settle = (t: number, at = 0) => outCubic(seg(t, at, 0.5))
const soften = (ctx: Ctx, k: number) => void (ctx.globalAlpha *= k)

function size(img: CanvasImageSource): [number, number] {
  const i = img as { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number; width: number; height: number }
  return [i.videoWidth || i.naturalWidth || i.width, i.videoHeight || i.naturalHeight || i.height]
}

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function wrap(ctx: Ctx, text: string, width: number, maxLines = 99): string[] {
  const words = text.split(' ')
  const out: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (ctx.measureText(next).width > width && line) {
      out.push(line)
      line = w
    } else line = next
  }
  if (line) out.push(line)
  if (out.length > maxLines) {
    const kept = out.slice(0, maxLines)
    let last = kept[maxLines - 1]
    while (last && ctx.measureText(last + '…').width > width) last = last.slice(0, -1)
    kept[maxLines - 1] = last.replace(/\s+\S*$/, '') + '…'
    return kept
  }
  return out
}

function fit(ctx: Ctx, text: string, width: number, fromStart = false) {
  let s = text
  while (s.length > 4 && ctx.measureText(s).width > width) s = fromStart ? '…' + s.slice(2) : s.slice(0, -2) + '…'
  return s
}

// A note: a few short lines at the top of the frame, settling in
function note(ctx: Ctx, text: string, t: number, opts: { y?: number; color?: string; font?: keyof typeof LH; lines?: number; at?: number } = {}) {
  if (!text) return 0
  const font = opts.font ?? 'note'
  ctx.save()
  soften(ctx, settle(t, opts.at ?? 0.05))
  ctx.font = TYPE[font]
  ctx.letterSpacing = font === 'big' ? '-1px' : '-0.4px'
  ctx.fillStyle = opts.color ?? C.ink
  ctx.textBaseline = 'top'
  const rows = wrap(ctx, text, TEXT_W, opts.lines ?? 4)
  rows.forEach((row, i) => ctx.fillText(row, SAFE.left, (opts.y ?? NOTE_Y) + i * LH[font]))
  ctx.restore()
  return rows.length * LH[font]
}

// A screenshot pinned to the page: white edge, hairline, a soft contact shadow
function photo(ctx: Ctx, x: number, y: number, w: number, h: number, draw: () => void) {
  ctx.save()
  ctx.shadowColor = 'rgba(38,37,33,0.12)'
  ctx.shadowBlur = 40
  ctx.shadowOffsetY = 14
  rrect(ctx, x, y, w, h, 14)
  ctx.fillStyle = C.card
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.clip()
  draw()
  ctx.restore()
  rrect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 14)
  ctx.strokeStyle = C.line
  ctx.lineWidth = 1.5
  ctx.stroke()
}

type Focus = [number, number, number, number] // x, y, w, h as fractions of the screenshot

// The whole screenshot, fitted and still. With a focus, it opens whole and eases in on that part.
function picture(ctx: Ctx, img: CanvasImageSource, p: number, box = MEDIA, focus: Focus | null = null) {
  const [w, h] = size(img)
  const s = Math.min(box.w / w, box.h / h)
  const dw = w * s
  const dh = h * s
  const x = box.x + (box.w - dw) / 2
  const y = box.y
  const [fx, fy, fw, fh] = focus ?? [0, 0, 1, 1]
  const e = inOut(clamp(p * 1.4))
  const z = focus ? 1 + (Math.min(2.5, 1 / Math.max(fw, fh)) - 1) * e : 1
  // Centre of the view, kept inside the picture so no edge shows
  const at = (c: number, len: number) => Math.min(len - len / z / 2, Math.max(len / z / 2, (0.5 + (c - 0.5) * (focus ? e : 0)) * len))
  const cx = at(fx + fw / 2, dw)
  const cy = at(fy + fh / 2, dh)
  photo(ctx, x, y, dw, dh, () => ctx.drawImage(img, x + dw / 2 - cx * z, y + dh / 2 - cy * z, dw * z, dh * z))
}

// The poster: complete from the first frame, so a reel swiped into view doesn't blink
function hero(ctx: Ctx, _reel: Reel, s: Of<'hero'>, t: number, a: Assets) {
  const img = s.image !== null ? a.image(s.image, t) : null
  if (img) {
    picture(ctx, img, t / s.dur)
    note(ctx, s.title, t + 1, { font: 'big', lines: 3 })
    return
  }
  // No screen to show: just the title, a little lower
  note(ctx, s.title, t + 1, { font: 'big', lines: 6, y: (SAFE.top + BOTTOM) / 2 - 140 })
}

// The ask, as it was typed: in quotes, softer than a heading
function ask(ctx: Ctx, _reel: Reel, s: Of<'ask'>, t: number) {
  ctx.save()
  ctx.font = TYPE.big
  const rows = wrap(ctx, `“${s.text}”`, TEXT_W, 10)
  ctx.restore()
  note(ctx, `“${s.text}”`, t, { font: 'big', lines: 10, color: C.soft, y: (SAFE.top + BOTTOM) / 2 - (rows.length * LH.big) / 2 })
}

// A follow-up ask (quoted, light), then what came of it (ink), over the screen that shows it.
// With a before screen, the same view cross-fades from before to after halfway through.
function outcome(ctx: Ctx, _reel: Reel, s: Of<'outcome'>, t: number, a: Assets) {
  let y = NOTE_Y
  if (s.ask && s.text) y += note(ctx, `“${s.ask}”`, t, { color: C.dim, lines: 3 }) + 20
  if (s.text) y += note(ctx, s.text, t, { font: 'big', lines: 3, y, at: s.ask ? 0.3 : 0.05 })
  // No outcome in words: the ask carries the scene, over its screen
  else if (s.ask) y += note(ctx, `“${s.ask}”`, t, { font: 'big', lines: 3, color: C.soft })
  const img = s.image !== null ? a.image(s.image, t) : null
  if (!img) return
  const top = Math.max(MEDIA.y, y + 56)
  const box = { ...MEDIA, y: top, h: BOTTOM - top }
  const before = s.before !== null ? a.image(s.before, 0) : null
  if (!before) return picture(ctx, img, t / s.dur, box, s.focus)
  const k = inOut(seg(t, s.dur * 0.42, 0.7))
  const [bw, bh] = size(before)
  const [aw, ah] = size(img)
  const same = Math.abs(bw / bh - aw / ah) < 0.01
  // Same shape: the new screen fades in over the old one, so the paper never shows through
  ctx.save()
  if (!same) ctx.globalAlpha *= 1 - k
  if (k < 1) picture(ctx, before, 0, box)
  ctx.restore()
  ctx.save()
  ctx.globalAlpha *= k
  if (k > 0) picture(ctx, img, 0, box)
  ctx.restore()
}

function files(ctx: Ctx, _reel: Reel, s: Of<'files'>, t: number) {
  const h = note(ctx, `Touched ${s.count} file${s.count === 1 ? '' : 's'}`, t)
  ctx.save()
  soften(ctx, settle(t, 0.05))
  ctx.textBaseline = 'top'
  ctx.font = TYPE.small
  ctx.fillStyle = C.add
  const plus = `+${s.added.toLocaleString('en-US')}`
  ctx.fillText(plus, SAFE.left, NOTE_Y + h + 8)
  ctx.fillStyle = C.del
  ctx.fillText(`−${s.removed.toLocaleString('en-US')}`, SAFE.left + ctx.measureText(plus).width + 18, NOTE_Y + h + 8)
  ctx.restore()
  // The files arrive one after another, each settling in
  const list = s.files.slice(0, 7)
  list.forEach((f, i) => {
    const y = MEDIA.y + i * 110
    ctx.save()
    soften(ctx, settle(t, 0.3 + i * 0.12))
    ctx.textBaseline = 'top'
    const slash = f.file.lastIndexOf('/')
    ctx.font = TYPE.note
    ctx.letterSpacing = '-0.4px'
    ctx.fillStyle = C.ink
    const name = fit(ctx, f.file.slice(slash + 1), TEXT_W - 220)
    ctx.fillText(name, SAFE.left, y)
    const nameW = ctx.measureText(name).width
    ctx.font = TYPE.small
    ctx.letterSpacing = '0px'
    ctx.fillStyle = C.faint
    ctx.fillText(fit(ctx, slash >= 0 ? f.file.slice(0, slash) : '', TEXT_W - nameW - 240, true), SAFE.left + nameW + 18, y + 11)
    ctx.textAlign = 'right'
    ctx.fillStyle = C.dim
    ctx.fillText(`+${f.added} −${f.removed}`, RIGHT, y + 11)
    ctx.restore()
  })
}

function diff(ctx: Ctx, _reel: Reel, s: Of<'diff'>, t: number) {
  const { x, y: top, w } = MEDIA
  const lh = 42
  const rows = s.lines.length
  const h = Math.min(rows * lh + 120, MEDIA.h)
  const slash = s.file.lastIndexOf('/')
  note(ctx, s.caption || `Wrote ${s.file.slice(slash + 1)}`, t)
  ctx.save()
  soften(ctx, settle(t, 0.15))
  photo(ctx, x, top, w, h, () => {
    ctx.textBaseline = 'middle'
    ctx.font = TYPE.code
    const del = `−${s.removed}`
    const right = x + w - 180 // counts stay clear of the rail
    ctx.textAlign = 'right'
    ctx.fillStyle = C.del
    ctx.fillText(del, right, top + 48)
    ctx.fillStyle = C.add
    ctx.fillText(`+${s.added}`, right - ctx.measureText(del).width - 14, top + 48)
    ctx.textAlign = 'left'
    ctx.fillStyle = C.dim
    ctx.fillText(fit(ctx, s.file, right - x - 240, true), x + 34, top + 48)
    ctx.fillStyle = C.line
    ctx.fillRect(x, top + 94, w, 1.5)
    // A hunk taller than the card scrolls once, slowly, after a beat to read the top
    const overflow = Math.max(0, rows * lh - (h - 116))
    const scroll = overflow * inOut(seg(t, 1, s.dur - 1.3))
    s.lines.forEach((l, i) => {
      const y = top + 108 + i * lh - scroll
      if (y < top + 90 || y > top + h) return
      const sign = l[0]
      const changed = sign === '+' || sign === '-'
      if (changed) {
        ctx.fillStyle = sign === '+' ? C.addBg : C.delBg
        ctx.fillRect(x, y, w, lh)
      }
      ctx.fillStyle = sign === '+' ? C.add : sign === '-' ? C.del : C.faint
      ctx.fillText(changed ? (sign === '-' ? '−' : '+') : ' ', x + 28, y + lh / 2)
      ctx.fillStyle = changed ? C.ink : C.dim
      ctx.fillText(fit(ctx, l.slice(1).replace(/\t/g, '  '), w - 220), x + 62, y + lh / 2)
    })
  })
  ctx.restore()
}

function shot(ctx: Ctx, _reel: Reel, s: Of<'shot'>, t: number, a: Assets) {
  const img = a.image(s.image, t)
  if (img) picture(ctx, img, t / s.dur)
  note(ctx, s.caption, t)
}

// A small mark beside a line: filled when it worked, an open ring when it didn't
function mark(ctx: Ctx, x: number, y: number, ok: boolean) {
  ctx.beginPath()
  ctx.arc(x, y, 7, 0, Math.PI * 2)
  if (ok) {
    ctx.fillStyle = C.add
    ctx.fill()
  } else {
    ctx.strokeStyle = C.del
    ctx.lineWidth = 2.5
    ctx.stroke()
  }
}

// What was run, written down as a list: why first, then the command, small and faint
function terminal(ctx: Ctx, _reel: Reel, s: Of<'terminal'>, t: number) {
  const lh = 140
  const step = Math.min(0.5, (s.dur - 0.8) / s.lines.length)
  s.lines.forEach((l, i) => {
    const y = NOTE_Y + i * lh
    ctx.save()
    soften(ctx, settle(t, 0.05 + i * step))
    ctx.textBaseline = 'top'
    mark(ctx, SAFE.left + 7, y + 25, l.ok)
    ctx.font = TYPE.note
    ctx.letterSpacing = '-0.4px'
    ctx.fillStyle = C.ink
    ctx.fillText(fit(ctx, l.label || l.command, TEXT_W - 44), SAFE.left + 40, y)
    if (l.label) {
      ctx.font = TYPE.codeSmall
      ctx.letterSpacing = '0px'
      ctx.fillStyle = C.faint
      ctx.fillText(fit(ctx, l.command, TEXT_W - 44), SAFE.left + 40, y + 62)
    }
    ctx.restore()
  })
}

// One line, like a note in a margin. A recovered run reads as a correction: the failing count,
// then the passing one written beneath it.
function tests(ctx: Ctx, _reel: Reel, s: Of<'tests'>, t: number) {
  const y = NOTE_Y
  const line = (text: string, ok: boolean, yy: number, at: number, color = C.ink) => {
    ctx.save()
    soften(ctx, settle(t, at))
    mark(ctx, SAFE.left + 7, yy + 32, ok)
    ctx.font = TYPE.big
    ctx.letterSpacing = '-1px'
    ctx.fillStyle = color
    ctx.textBaseline = 'top'
    ctx.fillText(text, SAFE.left + 44, yy)
    ctx.restore()
  }
  const plural = (n: number) => `${n} test${n === 1 ? '' : 's'}`
  if (s.recovered) {
    line(`${plural(s.failed || 1)} failing`, false, y, 0.05, C.dim)
    line(`${plural(s.passed)} passing`, true, y + 100, 1.0)
  } else line(`${plural(s.passed)} passing`, true, y, 0.05)
}

function commit(ctx: Ctx, _reel: Reel, s: Of<'commit'>, t: number) {
  const y = NOTE_Y
  note(ctx, 'Committed', t, { color: C.dim, y })
  note(ctx, s.message, t, { font: 'big', y: y + 80, lines: 5, at: 0.35 })
}

// What changed, as a short list, then one quiet line of numbers
function outro(ctx: Ctx, _reel: Reel, s: Of<'outro'>, t: number) {
  let y = NOTE_Y + note(ctx, s.title, t, { font: 'big', lines: 2 }) + 64
  s.outcomes.forEach((o, i) => {
    ctx.save()
    soften(ctx, settle(t, 0.35 + i * 0.14))
    ctx.font = TYPE.note
    ctx.letterSpacing = '-0.4px'
    ctx.textBaseline = 'top'
    ctx.fillStyle = C.ink
    const rows = wrap(ctx, o, TEXT_W, 2)
    rows.forEach((row, j) => ctx.fillText(row, SAFE.left, y + j * LH.note))
    ctx.restore()
    y += rows.length * LH.note + 28
  })
  const get = (label: string) => s.stats.find((x) => x.label.startsWith(label))
  const time = s.stats.find((x) => x.unit === 'ms')
  const prompts = get('prompt')
  const add = s.stats.find((x) => x.unit === '+')
  const del = s.stats.find((x) => x.unit === '−')
  const parts: [string, string][] = []
  if (time) parts.push([`${fmtDuration(time.value)} of work`, C.dim])
  if (prompts) parts.push([`${prompts.value} ${prompts.value === 1 ? 'prompt' : 'prompts'}`, C.dim])
  if (add) parts.push([`+${add.value.toLocaleString('en-US')}`, C.add])
  if (del) parts.push([`−${del.value.toLocaleString('en-US')}`, C.del])
  y += s.outcomes.length ? 36 : 0
  ctx.save()
  soften(ctx, settle(t, 0.45 + s.outcomes.length * 0.14))
  ctx.fillStyle = C.line
  ctx.fillRect(SAFE.left, y, TEXT_W, 1.5)
  ctx.font = TYPE.small
  ctx.textBaseline = 'top'
  let x = SAFE.left
  for (const [text, color] of parts) {
    ctx.fillStyle = color
    ctx.fillText(text, x, y + 32)
    x += ctx.measureText(text).width + 30
  }
  ctx.restore()
}

function drawScene(ctx: Ctx, reel: Reel, scene: Scene, local: number, assets: Assets) {
  ctx.save()
  ctx.fillStyle = C.paper
  ctx.fillRect(0, 0, reel.w, reel.h)
  ctx.textBaseline = 'alphabetic'
  switch (scene.kind) {
    case 'hero':
      hero(ctx, reel, scene, local, assets)
      break
    case 'ask':
      ask(ctx, reel, scene, local)
      break
    case 'outcome':
      outcome(ctx, reel, scene, local, assets)
      break
    case 'files':
      files(ctx, reel, scene, local)
      break
    case 'diff':
      diff(ctx, reel, scene, local)
      break
    case 'shot':
      shot(ctx, reel, scene, local, assets)
      break
    case 'terminal':
      terminal(ctx, reel, scene, local)
      break
    case 'tests':
      tests(ctx, reel, scene, local)
      break
    case 'commit':
      commit(ctx, reel, scene, local)
      break
    case 'outro':
      outro(ctx, reel, scene, local)
      break
  }
  ctx.restore()
}

// A scene in transition is drawn to a layer so it fades as one
const layers = new WeakMap<object, HTMLCanvasElement | OffscreenCanvas>()
function layer(ctx: Ctx, w: number, h: number) {
  let c = layers.get(ctx)
  if (!c || c.width !== w || c.height !== h) {
    c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h })
    layers.set(ctx, c)
  }
  return c
}

// Scenes change through the paper: the old one fades out, then the new one fades in. Two
// scenes are never on screen together, so their words never overlap.
export function drawFrame(ctx: Ctx, reel: Reel, t: number, assets: Assets) {
  const { scene, local, index } = sceneAt(reel, t)
  if (index === 0) return drawScene(ctx, reel, scene, local, assets) // the first frame is the poster
  if (local >= FADE_OUT + FADE_IN) return drawScene(ctx, reel, scene, local - FADE_OUT, assets)
  const leaving = local < FADE_OUT
  const c = layer(ctx, reel.w, reel.h)
  const g = c.getContext('2d') as Ctx
  g.setTransform(1, 0, 0, 1, 0, 0)
  // A scene after the first starts FADE_OUT late, so that is where its clock stands when it ends
  const prev = reel.scenes[index - 1]
  if (leaving) drawScene(g, reel, prev, prev.dur - (index > 1 ? FADE_OUT : 0) - 1e-3, assets)
  else drawScene(g, reel, scene, local - FADE_OUT, assets)
  ctx.save()
  ctx.fillStyle = C.paper
  ctx.fillRect(0, 0, reel.w, reel.h)
  ctx.globalAlpha = leaving ? 1 - inOut(local / FADE_OUT) : inOut((local - FADE_OUT) / FADE_IN)
  ctx.drawImage(c as CanvasImageSource, 0, 0)
  ctx.restore()
}
