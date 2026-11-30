// Node side: find transcripts on disk and read them line by line without loading a whole
// file into one string (transcripts with screenshots run to hundreds of MB).
// Claude Code keeps one folder per working directory under ~/.claude/projects, and one
// <session-id>.jsonl per session in it. Subagent transcripts live in <session-id>/ folders and
// are not sessions of their own.

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { parseSession, summarize, type Session, type SessionSummary } from './parse.ts'

// SESSION_REELS_ROOT points the feed at other transcripts, such as a set made for a demo
export const PROJECTS_ROOT = process.env.SESSION_REELS_ROOT || join(homedir(), '.claude', 'projects')

export function* readLines(file: string, chunk = 1 << 20): Generator<string> {
  const fd = openSync(file, 'r')
  const buf = Buffer.alloc(chunk)
  let rest: Buffer[] = []
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, chunk, null)
      if (n === 0) break
      let from = 0
      for (let i = buf.indexOf(10, 0); i >= 0 && i < n; i = buf.indexOf(10, i + 1)) {
        rest.push(buf.subarray(from, i))
        yield Buffer.concat(rest).toString('utf8')
        rest = []
        from = i + 1
      }
      if (from < n) rest.push(Buffer.from(buf.subarray(from, n)))
    }
    if (rest.length) yield Buffer.concat(rest).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

export type Listed = SessionSummary & { key: string }

// key = "<project folder>/<session id>", the only thing the browser ever sends back
export function fileForKey(key: string, root = PROJECTS_ROOT): string | null {
  if (!/^[\w.-]+\/[\w-]+$/.test(key)) return null
  const file = resolve(root, key + '.jsonl')
  if (!file.startsWith(resolve(root) + sep) || !existsSync(file)) return null
  return file
}

const summaries = new Map<string, { stamp: string; summary: Listed }>()

export function listSessions(root = PROJECTS_ROOT): Listed[] {
  if (!existsSync(root)) return []
  const out: Listed[] = []
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    for (const f of readdirSync(join(root, dir.name))) {
      if (!f.endsWith('.jsonl')) continue
      const file = join(root, dir.name, f)
      const st = statSync(file)
      const stamp = `${st.size}:${st.mtimeMs}`
      const key = `${dir.name}/${f.slice(0, -6)}`
      let hit = summaries.get(file)
      if (!hit || hit.stamp !== stamp) {
        const summary = { ...summarize(parseSession(readLines(file), f.slice(0, -6), { home: homedir() })), key }
        hit = { stamp, summary }
        summaries.set(file, hit)
      }
      out.push(hit.summary)
    }
  }
  return out.sort((a, b) => b.start.localeCompare(a.start))
}

export function loadSession(file: string, images = true): Session {
  const id = file.split(sep).pop()!.replace(/\.jsonl$/, '')
  return parseSession(readLines(file), id, { images, home: homedir() })
}
