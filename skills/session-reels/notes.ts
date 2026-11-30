// Node only: the outcome notes written for a session, kept on this machine outside any repo.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Notes } from './storyboard.ts'

const dir = () => process.env.SESSION_REELS_NOTES || join(homedir(), '.config', 'session-reels')
const fileFor = (id: string) => (/^[\w-]+$/.test(id) ? join(dir(), `${id}.json`) : null)

// Throws with a message that says what the file should look like
export function parseNotes(text: string): Notes {
  const n = JSON.parse(text) as Notes
  if (!Array.isArray(n?.outcomes) || n.outcomes.some((o) => typeof o?.chapter !== 'number' || typeof o?.text !== 'string'))
    throw new Error('notes should look like {"outcomes": [{"chapter": 1, "text": "Right-click menus on the timeline"}]}')
  return n
}

// A damaged file is the same as none: the reel falls back to guessing
export function readNotes(id: string): Notes | undefined {
  const file = fileFor(id)
  if (!file || !existsSync(file)) return undefined
  try {
    return parseNotes(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

export function saveNotes(id: string, notes: Notes): string {
  const file = fileFor(id)
  if (!file) throw new Error(`not a session id: ${id}`)
  mkdirSync(dir(), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(notes, null, 2), { mode: 0o600 })
  return file
}
