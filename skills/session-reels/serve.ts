// Node only: the feed's small local server. createApi() answers /list, /session, /image, /export
// and /file from the transcripts on this machine; startFeed() adds the page and listens on
// 127.0.0.1 only. Nothing is uploaded, and other sites and machines are refused.

import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findFont, renderMp4 } from './export.ts'
import { readNotes } from './notes.ts'
import type { Session } from './parse.ts'
import { fileForKey, listSessions, loadSession } from './sessions.ts'
import { storyboard } from './storyboard.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

export function createApi() {
  const recent = new Map<string, { stamp: string; session: Session }>()
  const get = (key: string): Session | null => {
    const file = fileForKey(key)
    if (!file) return null
    const st = statSync(file)
    const stamp = `${st.size}:${st.mtimeMs}`
    const hit = recent.get(key)
    if (hit?.stamp === stamp) return hit.session
    const session = loadSession(file)
    recent.delete(key)
    recent.set(key, { stamp, session })
    while (recent.size > 4) recent.delete(recent.keys().next().value!)
    return session
  }
  const files = new Map<string, { path: string; name: string }>()
  let exporting = false

  return async (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? '/', 'http://localhost')
    const fail = (code: number, text: string) => {
      res.statusCode = code
      res.end(text)
    }
    const json = (v: unknown) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(v))
    }
    res.setHeader('x-content-type-options', 'nosniff')
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') return fail(403, 'this feed is private')
    try {
      if (u.pathname === '/list') return json(listSessions().map((s) => ({ ...s, title: readNotes(s.id)?.title || s.title })))
      if (u.pathname === '/file') {
        const f = files.get(u.searchParams.get('id') ?? '')
        if (!f) return fail(404, 'no such file')
        res.setHeader('content-type', 'video/mp4')
        res.setHeader('content-disposition', `attachment; filename="${f.name}"`)
        return void res.end(readFileSync(f.path))
      }
      const session = get(u.searchParams.get('key') ?? '')
      if (!session) return fail(404, 'no such session')
      const notes = readNotes(session.id)
      if (u.pathname === '/session') return json({ session: { ...session, images: [] }, notes })
      if (u.pathname === '/image') {
        const img = session.images[Number(u.searchParams.get('ref'))]
        if (!img || !/^image\/(png|jpeg|webp|gif)$/.test(img.mediaType)) return fail(404, 'no such image')
        res.setHeader('content-type', img.mediaType)
        res.setHeader('cache-control', 'private, max-age=3600')
        return void res.end(Buffer.from(img.data, 'base64'))
      }
      if (u.pathname === '/export' && req.method === 'POST') {
        if (exporting) return fail(409, 'another export is running')
        exporting = true
        try {
          const id = Math.random().toString(36).slice(2)
          const name = `reel-${session.project.replace(/[^\w.-]/g, '-')}-${session.id.slice(0, 8)}.mp4`
          const path = join(mkdtempSync(join(tmpdir(), 'session-reel-out-')), name)
          res.setHeader('content-type', 'text/plain')
          await renderMp4(storyboard(session, { notes }), session.images, path, (done, total) => done % 15 === 0 && res.write(`${done / total}\n`))
          files.set(id, { path, name })
          res.end(`file ${id}\n`)
        } catch (e) {
          res.end(`error ${(e as Error).message.split('\n')[0]}\n`)
        } finally {
          exporting = false
        }
        return
      }
      fail(404, 'not found')
    } catch (e) {
      if (!res.headersSent) fail(500, (e as Error).message)
      else res.end()
    }
  }
}

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Session reels</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/page.css">
<style>@font-face{font-family:'Inter Variable';src:url(/font.woff2);font-weight:100 900}body{margin:0}</style>
<div id="feed"></div><script type="module">import { mountFeed } from '/page.ts'; mountFeed(document.getElementById('feed'), { api: '' })</script></html>`

// Listens on a steady port when it is free, so the link stays the same from run to run
export async function startFeed(port = 4747): Promise<string> {
  const api = createApi()
  const font = findFont()
  const server = createServer((req, res) => {
    // Only this machine's browser, addressing it by a local name
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) return void ((res.statusCode = 403), res.end())
    const path = (req.url ?? '/').split('?')[0]
    const send = (type: string, body: string | Buffer) => {
      res.setHeader('content-type', type)
      res.end(body)
    }
    if (path === '/') return send('text/html', PAGE)
    if (path === '/page.css') return send('text/css', readFileSync(join(HERE, 'page.css')))
    if (path === '/font.woff2') return font ? send('font/woff2', readFileSync(font)) : void ((res.statusCode = 404), res.end())
    const mod = path.match(/^\/(page|feed|render|storyboard|parse|redact)\.ts$/)
    if (mod) return send('text/javascript', stripTypeScriptTypes(readFileSync(join(HERE, `${mod[1]}.ts`), 'utf8')))
    void api(req, res)
  })
  const listen = (p: number) =>
    new Promise<number>((ok, no) => {
      server.once('error', no)
      server.listen(p, '127.0.0.1', () => ok((server.address() as { port: number }).port))
    })
  const at = await listen(port).catch((e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? listen(0) : Promise.reject(e)))
  return `http://127.0.0.1:${at}/`
}
