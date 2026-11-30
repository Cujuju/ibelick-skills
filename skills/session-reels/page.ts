// The feed: one session per screen, each playing as a reel. Plain DOM, no framework, so the skill
// can serve it anywhere (serve.ts) and any app can mount it: mountFeed(element, { api }).

import { compact, feedMeta } from './feed.ts'
import { parseSession, summarize, type Session, type SessionSummary } from './parse.ts'
import { drawFrame, SANS } from './render.ts'
import { fmtDuration, storyboard, type Notes, type Reel } from './storyboard.ts'

type Item = SessionSummary & { key: string; local?: Given }
type Given = { session: Session; notes?: Notes; urls: string[]; loops?: number[] } // urls: the session's screens by ref, pictures or .mp4 clips; loops: clips that repeat
type Loaded = { reel: Reel; images: Map<number, HTMLImageElement | HTMLVideoElement> }
export type FeedOptions = {
  api: string // where serve.ts's api answers, "" or "/__session-reels"
  sessions?: Given[] // show these instead of asking the api
  home?: string // a link back, when the feed is a page of something larger
}

const ICONS: Record<string, string> = {
  files: 'M14.5 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V7.5zM14 3.5V8h4.5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2',
  added: 'M12 5v14M5 12h14',
  removed: 'M5 12h14',
  image: 'M6 4h12a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5v-11A2.5 2.5 0 0 1 6 4zM3.5 16l4.5-4.5 4 4 2.5-2.5 6 6M15.5 8.5h.01',
  send: 'M21 3.5L10.5 13.5M21 3.5l-7 17-3.5-7-7-3.5z',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  spark: 'M12 2.5c.5 4.6 2.9 7 7.5 7.5-4.6.5-7 2.9-7.5 7.5-.5-4.6-2.9-7-7.5-7.5 4.6-.5 7-2.9 7.5-7.5z',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
}

function icon(name: string, size = 22, filled = false): HTMLElement {
  const span = document.createElement('span')
  span.className = 'sr-icon'
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${filled ? 'currentColor' : 'none'}" stroke="${filled ? 'none' : 'currentColor'}" stroke-width="${size > 24 ? 1.9 : 2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`
  return span
}

// Everything from a transcript goes in as text, never as HTML
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  e.append(...kids)
  return e
}

function button(cls: string, label: string, onClick: () => void, ...kids: (Node | string)[]) {
  const b = el('button', cls, ...kids)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.addEventListener('click', onClick)
  return b
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement | null>((ok) => {
    const img = new Image()
    img.onload = () => ok(img)
    img.onerror = () => ok(null)
    img.src = src
  })

const loadClip = (src: string, loop: boolean) =>
  new Promise<HTMLVideoElement | null>((ok) => {
    const v = document.createElement('video')
    Object.assign(v, { muted: true, playsInline: true, preload: 'auto', loop })
    v.oncanplaythrough = () => ok(v)
    v.onerror = () => ok(null)
    v.src = src
    v.load()
  })

export function mountFeed(root: HTMLElement, opts: FeedOptions): () => void {
  const params = new URLSearchParams(location.search)
  const frozen = params.has('t') && Number.isFinite(Number(params.get('t'))) ? Number(params.get('t')) : null
  const exact = params.has('exact') // seek clips to every frame, for filming the feed
  const off = new AbortController()
  const on = { signal: off.signal }
  let items: Item[] = []
  let shown: Item[] = []
  let project = params.get('project') ?? ''
  let active = 0
  const views = new Map<number, ReturnType<typeof reelView>>()

  // ---- one session's reel and pictures; only the last few stay in memory
  const cache = new Map<string, Promise<Loaded>>()
  function load(item: Item): Promise<Loaded> {
    let p = cache.get(item.key)
    if (p) return p
    p = (async () => {
      const key = encodeURIComponent(item.key)
      const got: { session: Session; notes?: Notes } = item.local
        ? { session: item.local.session, notes: item.local.notes }
        : await fetch(`${opts.api}/session?key=${key}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`could not read it (${r.status})`))))
      const reel = storyboard(got.session, { notes: got.notes })
      const images: Loaded['images'] = new Map()
      await Promise.all([
        document.fonts.load(`400 46px ${SANS}`).catch(() => {}),
        ...reel.images.map(async (ref) => {
          const src = item.local ? item.local.urls[ref] : `${opts.api}/image?key=${key}&ref=${ref}`
          const img = /\.mp4($|\?)/.test(src) ? await loadClip(src, !!item.local?.loops?.includes(ref)) : await loadImage(src)
          if (img) images.set(ref, img)
        }),
      ])
      return { reel, images }
    })()
    p.catch(() => cache.delete(item.key))
    cache.set(item.key, p)
    while (cache.size > 6) cache.delete(cache.keys().next().value!)
    return p
  }

  // ---- one reel: the card and its rail
  function reelView(item: Item, slot: HTMLElement) {
    const meta = feedMeta(item)
    let data: Loaded | null = null
    let isActive = false
    let paused = frozen !== null
    let time = frozen ?? 0
    let scrubbing = false
    let raf = 0
    let gone = false

    const canvas = el('canvas', 'sr-canvas')
    canvas.width = 1080
    canvas.height = 1920
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', `Reel: ${item.title}`)
    canvas.addEventListener('click', () => toggle())
    const ctx = canvas.getContext('2d')!
    const status = el('div', 'sr-loading', el('span', 'sr-spinner'))
    const play = button('sr-icon-btn', 'Pause', () => toggle(), icon('pause', 22, true))

    const card = el('div', 'sr-meta', el('span', 'sr-tag', meta.tag), el('div', 'sr-name', el('b', '', meta.name), el('span', '', meta.time)))
    if (meta.caption) {
      // Two lines; a click opens all of it, and closes it again
      const cap = button('sr-prompt sr-prompt-btn', 'Prompt', () => cap.setAttribute('aria-expanded', String(cap.classList.toggle('open'))), el('span', '', meta.caption))
      cap.removeAttribute('aria-label')
      cap.setAttribute('aria-expanded', 'false')
      card.append(cap)
    }
    const sound = el('div', 'sr-sound', icon('spark', 14, true))
    if (meta.sound.model) sound.append(el('b', '', meta.sound.model))
    for (const f of meta.sound.facts) sound.append(el('span', '', f))
    card.append(sound)

    const fill = el('div', 'sr-progress-fill')
    const progress = el('div', 'sr-progress', fill)
    const seek = (e: PointerEvent) => {
      if (!data) return
      const box = progress.getBoundingClientRect()
      time = Math.min(Math.max((e.clientX - box.left) / box.width, 0), 0.9999) * data.reel.duration
      draw(time)
    }
    progress.addEventListener('pointerdown', (e) => {
      progress.setPointerCapture(e.pointerId)
      scrubbing = true
      seek(e)
    })
    progress.addEventListener('pointermove', (e) => scrubbing && seek(e))
    for (const end of ['pointerup', 'pointercancel']) progress.addEventListener(end, () => (scrubbing = false))

    const stat = (name: string, value: string, title: string, tone = '') => {
      const s = el('div', `sr-stat ${tone}`, el('span', 'sr-circle', icon(name, 30)), el('b', '', value))
      s.title = title
      return s
    }
    const ring = el('span', 'sr-circle', icon('send', 30))
    const label = el('b', '', 'MP4')
    const send = button('sr-stat sr-export', 'Export MP4', () => void exportMp4(), ring, label)
    send.title = item.local ? 'Export needs a session from this machine' : 'Export MP4'
    send.disabled = true

    slot.replaceChildren(
      el(
        'div',
        'sr-reel',
        el('div', 'sr-stage', canvas, status, el('div', 'sr-controls', play), card, progress),
        el(
          'div',
          'sr-rail',
          stat('clock', fmtDuration(item.activeMs || item.wallMs), 'Time working'),
          stat('files', String(item.files), 'Files changed'),
          stat('added', `+${compact(item.added)}`, `${item.added.toLocaleString('en-US')} lines added`, 'sr-add'),
          stat('removed', `−${compact(item.removed)}`, `${item.removed.toLocaleString('en-US')} lines removed`, 'sr-del'),
          stat('image', String(item.images), 'Screenshots'),
          send,
        ),
      ),
    )

    // A clip keeps to the reel's clock: it plays along, and jumps only when they drift apart
    function follow(v: HTMLVideoElement, t: number) {
      const want = v.loop ? t % v.duration : Math.min(t, v.duration - 0.04)
      const gap = Math.abs(v.currentTime - want)
      const playing = isActive && !paused && !scrubbing && !exact && (v.loop || t < v.duration - 0.04)
      if (gap > (playing ? 0.25 : 0.01) && Math.abs(gap - v.duration) > 0.25) v.currentTime = want
      if (playing && v.paused) void v.play().catch(() => {})
      if (!playing && !v.paused) v.pause()
      v.onseeked = () => !playing && draw(time)
    }
    function draw(at: number) {
      if (!data) return
      const { reel, images } = data
      const used = new Set<HTMLVideoElement>()
      drawFrame(ctx, reel, at, {
        image: (ref, t) => {
          const img = images.get(ref) ?? null
          if (img instanceof HTMLVideoElement && !used.has(img)) {
            used.add(img)
            follow(img, t)
          }
          return img
        },
      })
      for (const v of images.values()) if (v instanceof HTMLVideoElement && !used.has(v)) v.pause()
      fill.style.transform = `scaleX(${isActive ? time / reel.duration : 0})`
    }
    // The reel in view plays and loops; the others hold still
    function run() {
      cancelAnimationFrame(raf)
      play.replaceChildren(icon(paused ? 'play' : 'pause', 22, true))
      play.setAttribute('aria-label', paused ? 'Play' : 'Pause')
      if (!data) return
      if (!isActive) return draw(time)
      if (paused) return draw(time)
      let last = performance.now()
      const tick = (now: number) => {
        if (!scrubbing && data) time = (time + Math.min(0.1, (now - last) / 1000)) % data.reel.duration
        last = now
        draw(time)
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
    function toggle() {
      if (!isActive || !data) return
      paused = !paused
      run()
    }
    async function exportMp4() {
      send.disabled = true
      paused = true
      run()
      try {
        const res = await fetch(`${opts.api}/export?key=${encodeURIComponent(item.key)}`, { method: 'POST' })
        if (!res.ok || !res.body) throw new Error(await res.text())
        // Progress arrives a line at a time, then the file's id
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
        let text = ''
        let id = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          text += value
          const lines = text.split('\n')
          text = lines.pop()!
          for (const l of lines) {
            if (l.startsWith('error ')) throw new Error(l.slice(6))
            if (l.startsWith('file ')) id = l.slice(5)
            else label.textContent = `${Math.round(Number(l) * 100)}%`
          }
        }
        if (!id) throw new Error('the export stopped early')
        const a = el('a')
        a.href = `${opts.api}/file?id=${id}`
        a.download = ''
        a.click()
      } catch (e) {
        alert(`Export failed: ${(e as Error).message}`)
      } finally {
        label.textContent = 'MP4'
        send.disabled = false
      }
    }

    load(item).then(
      (l) => {
        if (gone) return
        data = l
        status.remove()
        send.disabled = !!item.local
        run()
      },
      (e: Error) => !gone && status.replaceChildren(`This session didn't load: ${e.message}`),
    )
    return {
      toggle,
      replay() {
        time = 0
        paused = false
        run()
      },
      setActive(v: boolean) {
        if (v === isActive) return
        isActive = v
        run()
      },
      // Out of sight: back to the opening shot. Not before, or it would jump while sliding away
      rewind() {
        if (isActive) return
        time = 0
        paused = false
        run()
      },
      destroy() {
        gone = true
        cancelAnimationFrame(raf)
        data?.images.forEach((v) => v instanceof HTMLVideoElement && (v.pause(), (v.onseeked = null)))
        slot.replaceChildren()
      },
    }
  }

  // ---- the page
  const chips = el('nav', 'sr-chips')
  chips.setAttribute('aria-label', 'Projects')
  const header = el('header', 'sr-top')
  if (opts.home) {
    const back = el('a', 'sr-home', '←')
    back.href = opts.home
    back.setAttribute('aria-label', 'Back')
    header.append(back)
  }
  header.append(chips)
  const feed = el('div', 'sr-feed', el('div', 'sr-empty', 'Reading your sessions…'))
  const prev = button('', 'Previous reel', () => go(-1), icon('up', 20))
  const next = button('', 'Next reel', () => go(1), icon('down', 20))
  const nav = el('nav', 'sr-nav', prev, next)
  nav.hidden = true
  const drop = el('div', 'sr-drop', 'Drop a session transcript (.jsonl)')
  drop.hidden = true
  root.classList.add('session-reels')
  root.replaceChildren(header, feed, nav, drop)

  // Only the reel in view and its neighbours exist; a canvas per session would fill the memory
  function setActive(i: number) {
    active = i
    for (const [k, v] of views)
      if (Math.abs(k - i) > 1 || k >= shown.length) {
        v.destroy()
        views.delete(k)
      }
    for (let k = i - 1; k <= i + 1; k++) {
      const slot = feed.children[k] as HTMLElement | undefined
      if (shown[k] && slot && !views.has(k)) views.set(k, reelView(shown[k], slot))
    }
    for (const [k, v] of views) v.setActive(k === i)
    prev.disabled = i === 0
    next.disabled = i >= shown.length - 1
  }
  const go = (d: number) => feed.children[Math.min(Math.max(active + d, 0), shown.length - 1)]?.scrollIntoView({ behavior: 'smooth' })
  let io: IntersectionObserver | null = null

  function show() {
    for (const v of views.values()) v.destroy()
    views.clear()
    io?.disconnect()
    const counts = new Map<string, number>()
    for (const s of items) counts.set(s.project, (counts.get(s.project) ?? 0) + 1)
    if (!counts.has(project)) project = ''
    chips.replaceChildren(
      ...[['', 0] as [string, number], ...[...counts].sort((a, b) => Number(b[0] === project) - Number(a[0] === project) || b[1] - a[1])].map(([p, n]) => {
        const b = button(p === project ? 'on' : '', p || 'All projects', () => ((project = p), show()), p || 'All')
        if (n) b.append(' ', el('span', '', String(n)))
        b.setAttribute('aria-pressed', String(p === project))
        return b
      }),
    )
    shown = project ? items.filter((s) => s.project === project) : items
    nav.hidden = shown.length < 2
    if (!shown.length) {
      feed.replaceChildren(el('div', 'sr-empty', 'No sessions here yet. Build something with Claude Code, or drop a .jsonl transcript on this page.'))
      return
    }
    feed.replaceChildren(
      ...shown.map((_, i) => {
        const slot = el('section', 'sr-slot')
        slot.dataset.index = String(i)
        return slot
      }),
    )
    feed.scrollTop = 0
    setActive(0)
    io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const i = Number((e.target as HTMLElement).dataset.index)
          if (e.intersectionRatio > 0.6) setActive(i)
          else if (!e.isIntersecting) views.get(i)?.rewind()
        }
      },
      { root: feed, threshold: [0, 0.6] },
    )
    for (const s of feed.children) io.observe(s)
  }

  addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (['ArrowDown', 'j', 'ArrowUp', 'k'].includes(e.key)) go(e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) views.get(active)?.toggle()
      else if (e.key === 'r') views.get(active)?.replay()
      else return
      e.preventDefault()
    },
    on,
  )
  root.addEventListener('dragover', (e) => (e.preventDefault(), (drop.hidden = false)), on)
  root.addEventListener('dragleave', (e) => !e.relatedTarget && (drop.hidden = true), on)
  root.addEventListener(
    'drop',
    async (e) => {
      e.preventDefault()
      drop.hidden = true
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.name.endsWith('.jsonl'))
      const read = await Promise.all(
        files.map(async (f): Promise<Item> => {
          const session = parseSession((await f.text()).split('\n'), f.name.replace(/\.jsonl$/, ''), { images: true })
          const urls = session.images.map((img) => URL.createObjectURL(new Blob([Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))], { type: img.mediaType })))
          return { ...summarize(session), key: `local/${session.id}-${Date.now()}`, local: { session, urls } }
        }),
      )
      if (!read.length) return
      items = [...read, ...items]
      project = ''
      show()
    },
    on,
  )

  const list: Promise<Item[]> = opts.sessions
    ? Promise.resolve(opts.sessions.map((g) => ({ ...summarize(g.session), title: g.notes?.title || g.session.title, key: `local/${g.session.id}`, local: g })))
    : fetch(`${opts.api}/list`, on).then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : Promise.reject(new Error())))
  list
    .then((list) => {
      // Sessions that built something; ?session=<id prefix> comes first
      items = list.filter((s) => s.edits > 0 || s.images > 2)
      const want = params.get('session')
      const first = want ? items.find((s) => s.id.startsWith(want)) : undefined
      if (first) {
        items = [first, ...items.filter((s) => s !== first)]
        project = ''
      }
      show()
    })
    .catch(() => !off.signal.aborted && feed.replaceChildren(el('div', 'sr-empty', "The session list isn't available: start the feed again.")))

  return () => {
    off.abort()
    io?.disconnect()
    for (const v of views.values()) v.destroy()
    root.replaceChildren()
  }
}
