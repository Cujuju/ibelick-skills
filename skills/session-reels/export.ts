// Node only: renders a reel to MP4 with no dev server and no bundler. A throwaway local server
// hands render.ts to headless Chrome (TypeScript types stripped by Node), Chrome draws each
// frame on a canvas, and ffmpeg encodes the frames. Needs Chrome (or Chromium) and ffmpeg.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionImage } from './parse.ts'
import type { Reel } from './storyboard.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

// Type stripping is stable in practice but still flagged experimental; keep that note out of the output
const emitWarning = process.emitWarning.bind(process)
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (!String(warning).includes('stripTypeScriptTypes')) (emitWarning as (...a: unknown[]) => void)(warning, ...rest)
}) as typeof process.emitWarning

export function findChrome(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  return candidates.find((p) => p && existsSync(p)) ?? null
}

// Inter, when the project has it installed; otherwise the renderer falls back to system sans
// Looks up from the working directory, then from the skill's own folder
export function findFont(): string | null {
  for (const start of [process.cwd(), HERE])
    for (let dir = start; ; dir = dirname(dir)) {
      const f = join(dir, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
      if (existsSync(f)) return f
      if (dirname(dir) === dir) break
    }
  return null
}

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
<canvas id="c" width="1080" height="1920"></canvas>
<script type="module">
import { drawFrame } from '/render.ts'
const reel = await fetch('/reel.json').then((r) => r.json())
const images = new Map()
try {
  const font = new FontFace('Inter Variable', 'url(/font.woff2)', { weight: '100 900' })
  document.fonts.add(await font.load())
} catch {}
await Promise.all(reel.images.map((ref) => new Promise((ok) => {
  const img = new Image()
  img.onload = () => (images.set(ref, img), ok())
  img.onerror = ok
  img.src = '/img/' + ref
})))
const canvas = document.getElementById('c')
const ctx = canvas.getContext('2d')
const assets = { image: (ref) => images.get(ref) ?? null }
window.frame = (i) => (drawFrame(ctx, reel, i / reel.fps, assets), canvas.toDataURL('image/jpeg', 0.93))
window.ready = true
</script>`

export async function renderMp4(reel: Reel, images: SessionImage[], out: string, onProgress?: (done: number, total: number) => void) {
  const chrome = findChrome()
  if (!chrome) throw new Error('Chrome or Chromium not found; set CHROME_PATH')
  const font = findFont()
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    const send = (type: string, body: string | Buffer) => {
      res.setHeader('content-type', type)
      res.end(body)
    }
    if (url === '/') return send('text/html', PAGE)
    if (url === '/reel.json') return send('application/json', JSON.stringify(reel))
    if (url === '/font.woff2' && font) return send('font/woff2', readFileSync(font))
    const img = url.match(/^\/img\/(\d+)$/)
    if (img && images[+img[1]]) return send(images[+img[1]].mediaType, Buffer.from(images[+img[1]].data, 'base64'))
    const mod = url.match(/^\/(render|storyboard|parse|redact)\.ts$/)
    if (mod) return send('text/javascript', stripTypeScriptTypes(readFileSync(join(HERE, `${mod[1]}.ts`), 'utf8')))
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const port = (server.address() as { port: number }).port
  const work = mkdtempSync(join(tmpdir(), 'session-reel-'))
  const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${work}`, '--remote-debugging-port=0', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })
  const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(reel.fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] })
  let ffErr = ''
  ffmpeg.stderr.on('data', (d) => (ffErr += d))
  const ffDone = new Promise<number>((ok, fail) => {
    ffmpeg.on('error', () => fail(new Error('ffmpeg not found')))
    ffmpeg.on('close', (c) => ok(c ?? 1))
  })
  try {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    let port2 = ''
    let path = ''
    for (const t0 = Date.now(); !port2; ) {
      if (Date.now() - t0 > 30_000) throw new Error('Chrome did not start')
      try {
        ;[port2, path] = readFileSync(join(work, 'DevToolsActivePort'), 'utf8').split('\n')
      } catch {
        await sleep(100)
      }
    }
    const ws = new WebSocket(`ws://127.0.0.1:${port2}${path}`)
    await new Promise((ok, fail) => {
      ws.onopen = ok
      ws.onerror = () => fail(new Error('DevTools connection failed'))
    })
    let id = 0
    const pending = new Map<number, (m: { result?: Record<string, unknown>; error?: { message: string } }) => void>()
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data))
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    }
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
      new Promise<Record<string, unknown>>((ok, fail) => {
        pending.set(++id, (msg) => (msg.error ? fail(new Error(msg.error.message)) : ok(msg.result ?? {})))
        ws.send(JSON.stringify({ id, method, params, sessionId }))
      })
    const { targetId } = (await send('Target.createTarget', { url: `http://127.0.0.1:${port}/` })) as { targetId: string }
    const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string }
    const evaluate = async (expression: string) => {
      const r = (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)) as { result: { value: unknown }; exceptionDetails?: { text: string } }
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
      return r.result.value
    }
    for (const t0 = Date.now(); !(await evaluate('window.ready === true')); ) {
      if (Date.now() - t0 > 30_000) throw new Error('render page did not load')
      await sleep(100)
    }
    const total = Math.round(reel.duration * reel.fps)
    for (let i = 0; i < total; i++) {
      const url = String(await evaluate(`window.frame(${i})`))
      const ok = ffmpeg.stdin.write(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
      if (!ok) await new Promise((r) => ffmpeg.stdin.once('drain', r))
      onProgress?.(i + 1, total)
    }
    ffmpeg.stdin.end()
    const code = await ffDone
    if (code !== 0) throw new Error(ffErr || `ffmpeg exit ${code}`)
    ws.close()
  } finally {
    if (!ffmpeg.stdin.writableEnded) ffmpeg.stdin.end()
    // Chrome keeps writing its profile while it exits: wait for it before removing the folder
    const exited = new Promise((r) => (browser.exitCode !== null ? r(null) : browser.once('exit', r)))
    browser.kill()
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
    server.close()
    // Chrome's helpers can still be writing to the profile; it's a temp folder, so a failed
    // cleanup must not fail a finished render
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {}
  }
}
