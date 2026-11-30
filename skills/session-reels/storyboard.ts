// Turns a Session into a Reel: a short vertical video, as a list of timed scenes. Deterministic:
// the same session (and the same notes) always cut the same reel. The edit:
//   1. Open on the result: the finished screen, with the title.
//   2. The ask: the first prompt, as typed.
//   3. What changed, chapter by chapter: each follow-up ask, then its outcome over its screen.
//      A little code as proof, right after the outcome it backs: a diff, or tests that went from
//      failing to passing.
//   4. Close on the list of what changed, and one quiet line of numbers.
//
// Outcomes are words about results ("Right-click menus on the timeline"). The best ones are
// written by the agent running the skill and passed in as `notes`; without notes, they are
// guessed from the opening sentence of the agent's last reply in each chapter.

import type { Beat, Session } from './parse.ts'

export type FileStat = { file: string; added: number; removed: number }
export type Scene = { start: number; dur: number } & (
  | { kind: 'hero'; image: number | null; title: string }
  | { kind: 'ask'; text: string }
  | { kind: 'outcome'; ask: string; text: string; image: number | null; before: number | null; focus: [number, number, number, number] | null }
  | { kind: 'files'; files: FileStat[]; count: number; added: number; removed: number }
  | { kind: 'diff'; file: string; added: number; removed: number; lines: string[]; caption: string }
  | { kind: 'shot'; image: number; caption: string; index: number; count: number }
  | { kind: 'terminal'; lines: { command: string; label: string; ok: boolean }[] }
  | { kind: 'tests'; passed: number; failed: number; recovered: boolean; caption: string }
  | { kind: 'commit'; message: string }
  | { kind: 'outro'; title: string; outcomes: string[]; stats: { label: string; value: number; unit?: 'ms' | '+' | '−' }[] }
)
export type SceneKind = Scene['kind']
// A scene before it is placed on the timeline
type Draft = Scene extends infer S ? (S extends Scene ? Omit<S, 'start'> : never) : never

export type Reel = {
  id: string
  title: string
  project: string
  w: number
  h: number
  fps: number
  duration: number
  scenes: Scene[]
  images: number[] // image refs the reel shows, to preload
}

// What the agent running the skill writes after reading `reel.ts digest`
export type Notes = {
  title?: string // replaces the session title
  ask?: string // the opening ask, shortened
  heroHold?: number // seconds on the opening screen
  hero?: number // screenshot ref to open on; default: the fullest one from the end of the session
  outcomes: {
    chapter: number // from the digest
    text: string // the result, in a few words: "Right-click menus on the timeline"
    image?: number | null // screenshot ref to show it over; null for none; default: the chapter's last
    before?: number | null // a screenshot of the same view before the change, to fade from
    focus?: [number, number, number, number] // part of the screen to ease in on: x, y, w, h as fractions
    ask?: string // the ask, shortened to the person's own key words; '' hides it
    hold?: number // seconds on screen, when it needs longer than usual
    proof?: string // a file (or the end of its path) whose diff follows this outcome
  }[]
}

export type ReelOptions = {
  maxSeconds?: number // 40 by default
  maxShots?: number // screenshots when a session has no outcomes to tell, 6 by default
  screens?: boolean // false: no screenshots at all, for reels shared without a screen-by-screen review
  notes?: Notes
}

// Seconds per scene. Long enough to read a line, short enough to feel like a feed.
const DUR = { hero: 2.8, outcome: 3.4, beforeAfter: 4.4, textOnly: 2.6, files: 2.4, diff: 2.6, shot: 1.8, terminal: 2.4, tests: 2.2, commit: 2 }
const outroDur = (n: number) => Math.min(6, 3 + n * 0.6)
const MAX_OUTCOMES = 6
const MIN_IMAGE_BYTES = 6000 // icons and 1px captures are not screens

export const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60000)
  if (m < 1) return `${Math.max(1, Math.round(ms / 1000))}s`
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

// First sentence, at most n characters, cut on a word.
export function clip(text: string, n: number): string {
  const s = text.replace(/https?:\/\/\S+/g, (u) => u.replace(/^https?:\/\/(www\.)?/, '').split(/[/?#]/)[0]).replace(/\s+/g, ' ').trim()
  const sentence = s.match(/^.{12,}?[.!?](\s|$)/)?.[0].trim() ?? s
  if (sentence.length <= n) return sentence
  const cut = sentence.slice(0, n - 1)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), n * 0.6)).replace(/[,;:\s]+$/, '') + '…'
}

// Prompts are typed fast and lowercase; on screen they read as sentences
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// Markdown to plain words: no emphasis, code ticks, headings or code blocks
const plain = (s: string) =>
  s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')

// A guess at a chapter's outcome: the opening sentence of the agent's last reply, when it states
// a result. Replies that open with an instruction, a question or a plan say nothing about one.
export function outcomeOf(reply: string, max = 80): string {
  let s = plain(reply).split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim()
  s = s.replace(/^(?:perfect|great|done|okay|ok|sure|all set|got it|excellent|nice|alright)\b[!.,:;—–-]*\s*/i, '')
  s = s.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? s
  if (!s || s.endsWith('?') || /^(?:no|yes|not yet|not quite)\b[,.]/i.test(s) || /^(run|open|try|here|to test|you can test|test it|let me|i'll|i will|i'm going|first,|next,)\b/i.test(s)) return ''
  s = s
    .replace(/\s+(?:at|on|in)\s+(?:https?:\/\/)?localhost[^\s,;]*/gi, '') // where it runs is not what it is
    .replace(/(?:https?:\/\/)?localhost:\d+\S*/gi, '')
    .replace(/(?:[,;]\s*|\s+)(?:and\s+)?(?:it's|it is|they're|they are|everything is|both are)?\s*(?:committed|pushed)\b.*$/i, '') // shipping is not the outcome
    .replace(/^(?:i've|i have|i)\s+(?:now\s+|also\s+)?/i, '') // notes, not a report: "Added…", not "I added…"
    .replace(/[.!:,\s]+$/, '')
    .replace(/(?:\s+(?:of|at|on|in|to|for|from|is|are|was|were|lives|live|now))+$/i, '') // left hanging by a removed link
    .trim()
  // Says that something happened, not what: "All five changes are done", "I made your three changes"
  if (s.length < 8 || s.split(' ').length < 3 || /^(?:all|both|the|your)\s+(?:\S+\s+)?(?:changes|fixes|improvements|updates|removals|things)\b|\b(?:made|did|done with)\s+(?:your|the|all|both)\s+(?:\S+\s+)?(?:changes|fixes|removals)\b|^(?:it's|that's|this is) (?:done|ready|fixed)$|^(?:everything|it) (?:is|now) (?:done|works|working)$/i.test(s)) return ''
  if (s.length > max) {
    // Keep the main clause: cut at the first clause break after a few words
    const m = s.slice(24).search(/[,:;—–]\s| and | with | so | but /)
    if (m >= 0 && m + 24 <= max) s = s.slice(0, m + 24)
  }
  return sentence(s.length > max ? clip(s, max) : s)
}

// A prompt as it can be quoted: pasted blocks are placeholders, not words someone said
export function quotable(prompt: string, n: number): string {
  const said = prompt
    .replace(/\[pasted \d+ lines?\]/g, ' ')
    .replace(/(?:\b(?:in|on|at)\s+)?(?:https?:\/\/)?localhost[^\s,]*,?/gi, ' ') // an address is not what was asked
    .replace(/\s+/g, ' ')
    .trim()
  if (said.replace(/[^\p{L}\p{N}]/gu, '').length < 4) return ''
  if (said.length <= n) return sentence(said)
  // Too long: stop at the last full clause that fits, before cutting a thought with an ellipsis
  const stops = [...said.slice(0, n).matchAll(/[,;:.!?](?=\s)/g)].map((m) => m.index).filter((i) => i >= 20)
  return sentence(stops.length ? said.slice(0, stops.at(-1)) : clip(said, n))
}

type Shot = Extract<Beat, { kind: 'image' }>

export type Chapter = {
  index: number
  ask: string // the prompt that opened it
  t0: number
  t1: number // its last beat
  reply: string // the agent's last words in it
  outcome: string // outcomeOf(reply)
  edits: number
  added: number
  removed: number
  files: string[]
  changes: { file: string; added: number; removed: number }[] // per file, biggest first
  shots: Shot[]
  tests: { ok: boolean; passed: number; failed: number }[]
  commits: string[]
  chore: boolean // nothing to show: no edits, no screens (commit, merge, a question)
}

const isScreen = (b: Beat): b is Shot => b.kind === 'image' && b.from === 'tool' && (b.bytes === 0 || b.bytes >= MIN_IMAGE_BYTES) && !(b.w && b.h && (b.w < 240 || b.h < 160))
const CHORE = /\b(commit|push|merge|rebase|pull request|pr|deploy)\b|valide|fusionn/i

// Each prompt opens a chapter. Beats before the first prompt belong to the first chapter.
export function chapters(session: Session, screens = true): Chapter[] {
  const out: Chapter[] = []
  const open = (ask: string, t: number) => out.push({ index: out.length, ask, t0: t, t1: t, reply: '', outcome: '', edits: 0, added: 0, removed: 0, files: [], changes: [], shots: [], tests: [], commits: [], chore: false })
  for (const b of session.beats) {
    if (b.kind === 'prompt') {
      open(b.text, b.t)
      continue
    }
    if (!out.length) open('', b.t)
    const c = out[out.length - 1]
    c.t1 = b.t
    if (b.kind === 'say') c.reply = b.text
    if (b.kind === 'edit') {
      c.edits++
      c.added += b.added
      c.removed += b.removed
      if (!c.files.includes(b.file)) c.files.push(b.file)
      const change = c.changes.find((x) => x.file === b.file)
      if (change) Object.assign(change, { added: change.added + b.added, removed: change.removed + b.removed })
      else c.changes.push({ file: b.file, added: b.added, removed: b.removed })
    }
    if (b.kind === 'test') c.tests.push({ ok: b.ok, passed: b.passed, failed: b.failed })
    if (b.kind === 'commit') c.commits.push(b.message)
    if (screens && isScreen(b)) c.shots.push(b)
  }
  for (const c of out) {
    c.outcome = outcomeOf(c.reply)
    c.changes.sort((a, b) => b.added - a.added)
    c.chore = (c.edits === 0 && c.shots.length === 0) || (CHORE.test(c.ask) && c.edits <= 2 && c.shots.length === 0)
  }
  return out
}

// The part of a hunk worth filming: the stretch with the most additions and fewest deletions
function diffWindow(hunk: string[], max = 18): string[] {
  const value = (l: string) => (l.startsWith('+') ? 1 : l.startsWith('-') ? -1 : 0)
  let best = 0
  let top = -Infinity
  for (let i = 0; i === 0 || i + max <= hunk.length; i++) {
    const v = hunk.slice(i, i + max).reduce((s, l) => s + value(l), 0)
    if (v > top) [best, top] = [i, v]
  }
  return hunk.slice(best, best + max)
}

// Code worth showing builds something: what is on screen is mostly additions
const builds = (e: Edit) => {
  const w = diffWindow(e.hunk)
  return w.filter((l) => l.startsWith('+')).length >= 4 && w.filter((l) => l.startsWith('-')).length * 3 <= w.filter((l) => l.startsWith('+')).length
}
const biggest = (list: Edit[]) => list.reduce<Edit | null>((b, e) => (!b || e.added > b.added ? e : b), null)

// How interesting a command is to watch run.
const COMMAND_RANK: [RegExp, number][] = [
  [/\b(build|tsc|vite build|next build|cargo build|xcodebuild)\b/, 3],
  [/\b(npm|pnpm|yarn|bun) (i|install|add)\b/, 2],
  [/\b(git (push|merge|checkout -b|switch -c)|gh pr)\b/, 3],
  [/\b(curl|ffmpeg|node|python3?|npx)\b/, 1],
]
const commandRank = (c: string) => COMMAND_RANK.reduce((s, [re, n]) => (re.test(c) ? Math.max(s, n) : s), 0)

type Placed = { t: number; scene: Draft }
type Edit = Extract<Beat, { kind: 'edit' }>
type Pick = { chapter: Chapter; text: string; image: number | null; before: number | null; focus: [number, number, number, number] | null; ask?: string; proof?: string; hold?: number }

export function storyboard(session: Session, opts: ReelOptions = {}): Reel {
  const maxSeconds = opts.maxSeconds ?? 40
  const screens = opts.screens !== false
  const beats = session.beats
  const chs = chapters(session, screens)
  const shots = chs.flatMap((c) => c.shots)
  const known = new Set(screens ? beats.filter((b): b is Shot => b.kind === 'image').map((b) => b.ref) : [])
  const prompts = beats.filter((b): b is Extract<Beat, { kind: 'prompt' }> => b.kind === 'prompt')
  const title = clip(opts.notes?.title || session.title || prompts[0]?.text || 'A session', 64)

  // The result: the fullest view among the last quarter of the session's screens. Area beats
  // bytes: a tight crop of one button can be heavy, a whole page is what was built.
  const tail = shots.slice(Math.floor(shots.length * 0.75))
  const fullness = (s: Shot) => (s.w && s.h ? s.w * s.h : 0) * 1e3 + s.bytes / 1e3 + s.t / 1e9
  const chosen = opts.notes?.hero
  const hero = (chosen !== undefined && shots.find((s) => s.ref === chosen)) || tail.reduce<Shot | null>((best, s) => (!best || fullness(s) >= fullness(best) ? s : best), null)

  const seconds = (n: unknown) => (typeof n === 'number' && n >= 1 && n <= 10 ? n : undefined)
  const opening: Draft[] = [{ kind: 'hero', dur: seconds(opts.notes?.heroHold) ?? DUR.hero, image: hero?.ref ?? null, title }]
  const text = opts.notes?.ask !== undefined ? sentence(opts.notes.ask) : (prompts[0] ? quotable(prompts[0].text, 170) : '')
  if (text) {
    opening.push({ kind: 'ask', dur: Math.min(4, Math.max(1.9, 1.2 + text.length * 0.018)), text })
  }

  // A chapter's own picture: its last screen, unless that is the opening shot and it has another
  const pictureOf = (c: Chapter) => {
    const last = c.shots.at(-1)
    if (last && hero && last.ref === hero.ref && c.shots.length > 1) return c.shots.at(-2)!.ref
    return last?.ref ?? null
  }
  const valid = (ref: number | null | undefined) => (ref != null && known.has(ref) ? ref : null)

  const validFocus = (f: unknown): Pick['focus'] =>
    Array.isArray(f) && f.length === 4 && f.every((n) => typeof n === 'number' && n >= 0 && n <= 1) && f[2] > 0 && f[3] > 0 ? (f as Pick['focus']) : null

  // The outcomes: from the notes when given, otherwise guessed from each chapter that did work
  const picks: Pick[] = opts.notes?.outcomes?.length
    ? opts.notes.outcomes
        .filter((o) => o.text?.trim() && chs[o.chapter])
        .sort((a, b) => a.chapter - b.chapter)
        .map((o) => ({ chapter: chs[o.chapter], text: sentence(o.text.trim().replace(/\.$/, '')), image: o.image === undefined ? pictureOf(chs[o.chapter]) : valid(o.image), before: valid(o.before), focus: validFocus(o.focus), ask: o.ask, proof: o.proof, hold: seconds(o.hold) }))
    : // A chapter with a screen but no clear outcome still tells its part: its ask, over its screen
      // (not the first chapter, whose ask is already on screen, and not the opening shot again)
      chs.filter((c) => !c.chore && (c.outcome || (c.index > 0 && quotable(c.ask, 90) && c.shots.length && pictureOf(c) !== hero?.ref))).map((c) => ({ chapter: c, text: c.outcome, image: pictureOf(c), before: null, focus: null }))
  const outcomeDur = (p: Pick) => p.hold ?? (p.image === null ? DUR.textOnly : p.before !== null ? DUR.beforeAfter : DUR.outcome)

  // Proof belongs to an outcome and follows it. With notes: the diffs they name, at most two.
  // Without: one diff, from the told chapter with the biggest addition. Tests follow the outcome
  // they back, only when a failing run later passed. Nothing suitable means no proof.
  const edits = beats.filter((b): b is Edit => b.kind === 'edit' && b.hunk.length > 3 && b.added > 0)
  const chapterAt = (t: number) => Math.max(0, chs.findLastIndex((c) => c.t0 <= t))
  // The chapters an outcome covers: its own, and the untold ones merged into it
  const covers = (i: number, t: number) => {
    const from = i > 0 ? picks.slice(0, i).findLast((q) => q.chapter !== picks[i].chapter)?.chapter.index ?? -1 : -1
    const c = chapterAt(t)
    return c > from && c <= picks[i].chapter.index
  }
  const diffOf = (e: Edit): Draft => ({ kind: 'diff', dur: DUR.diff, file: e.file, added: e.added, removed: e.removed, lines: diffWindow(e.hunk), caption: '' })
  const proof = new Map<Pick, Draft[]>()
  const addProof = (p: Pick, d: Draft) => proof.set(p, [...(proof.get(p) ?? []), d])
  if (opts.notes) {
    let left = 2
    picks.forEach((p, i) => {
      const named = p.proof ? biggest(edits.filter((e) => e.file.endsWith(p.proof!) && covers(i, e.t))) : null
      if (named && left-- > 0) addProof(p, diffOf(named))
    })
  } else {
    const e = biggest(edits.filter((x) => builds(x) && picks.some((p) => p.chapter.index === chapterAt(x.t))))
    const p = e && picks.find((q) => q.chapter.index === chapterAt(e.t))
    if (e && p) addProof(p, diffOf(e))
  }
  const tests = beats.filter((b): b is Extract<Beat, { kind: 'test' }> => b.kind === 'test')
  const green = tests.filter((x) => x.ok && x.passed > 0).at(-1)
  const recovered = !!green && tests.some((x) => !x.ok && x.t < green.t)
  const testScene = (g: NonNullable<typeof green>): Draft => ({
    kind: 'tests',
    dur: DUR.tests,
    passed: g.passed,
    failed: Math.max(0, ...tests.filter((x) => !x.ok && x.t < g.t).map((x) => x.failed)),
    recovered,
    caption: '',
  })
  if (green && recovered) {
    const i = picks.findLastIndex((_, j) => covers(j, green.t))
    if (i >= 0) addProof(picks[i], testScene(green))
  }

  // Fit the length: proof goes first, then text-only outcomes, then the earliest ones
  const fixed = opening.reduce((s, x) => s + x.dur, 0)
  const sum = (d: Draft[]) => d.reduce((s, x) => s + x.dur, 0)
  const total = () => fixed + picks.reduce((s, p) => s + outcomeDur(p) + sum(proof.get(p) ?? []), 0) + outroDur(picks.length)
  while (total() > maxSeconds && [...proof.keys()].some((p) => picks.includes(p))) proof.delete([...proof.keys()].at(-1)!)
  while (picks.length > MAX_OUTCOMES || (picks.length && total() > maxSeconds)) {
    const i = picks.findIndex((p) => p.image === null)
    picks.splice(i >= 0 ? i : 0, 1)
  }

  const told: Draft[] = []
  picks.forEach((p, i) => {
    // Two outcomes of one ask: quote it once
    const again = i > 0 && picks[i - 1].chapter === p.chapter
    const quoted = p.ask !== undefined ? sentence(p.ask) : (p.chapter.index > 0 && !again ? quotable(p.chapter.ask, 90) : '')
    told.push({ kind: 'outcome', dur: outcomeDur(p), ask: quoted, text: p.text, image: p.image, before: p.before, focus: p.focus })
    told.push(...(proof.get(p) ?? []))
  })
  const middle: Placed[] = []

  // No outcome to tell (one silent chapter, or nothing that reads as a result): show the work
  if (!picks.length) {
    let budget = maxSeconds - total()
    const add = (t: number, scene: Draft) => {
      if (scene.dur > budget) return
      middle.push({ t, scene })
      budget -= scene.dur
    }
    const strongest = biggest(edits.filter(builds))
    if (strongest) add(strongest.t, diffOf(strongest))
    if (green) add(green.t, testScene(green))
    if (session.files.length >= 2) add(-1, { kind: 'files', dur: DUR.files, files: session.files.slice(0, 8), count: session.files.length, added: session.added, removed: session.removed })
    const commands = beats.filter((b): b is Extract<Beat, { kind: 'command' }> => b.kind === 'command' && b.command.length > 2)
    if (commands.length >= 3) {
      const picked = [...commands].sort((a, b) => commandRank(b.command) + (b.description ? 1 : 0) - commandRank(a.command) - (a.description ? 1 : 0) || a.t - b.t).slice(0, 5).sort((a, b) => a.t - b.t)
      add(picked[0].t, { kind: 'terminal', dur: DUR.terminal, lines: picked.map((c) => ({ command: c.command, label: c.description, ok: c.ok })) })
    }
    const commits = beats.filter((b): b is Extract<Beat, { kind: 'commit' }> => b.kind === 'commit')
    if (commits.length) add(commits.at(-1)!.t, { kind: 'commit', dur: DUR.commit, message: clip(commits.at(-1)!.message, 90) })
    const extra = chs.flatMap((c) => c.shots.slice(-2)).filter((s) => s !== hero).slice(-(opts.maxShots ?? 6))
    extra.forEach((s, i) => add(s.t, { kind: 'shot', dur: DUR.shot, image: s.ref, caption: '', index: i + 1, count: extra.length }))
  }
  middle.sort((a, b) => a.t - b.t)

  const scenes: Draft[] = [...opening, ...told, ...middle.map((m) => m.scene)]
  scenes.push({
    kind: 'outro',
    dur: outroDur(picks.length),
    title,
    outcomes: picks.filter((p) => p.text).slice(-5).map((p) => p.text),
    stats: [
      { label: 'working', value: session.activeMs || session.wallMs, unit: 'ms' },
      { label: session.prompts === 1 ? 'prompt' : 'prompts', value: session.prompts },
      { label: 'lines added', value: session.added, unit: '+' },
      { label: 'lines removed', value: session.removed, unit: '−' },
      { label: session.files.length === 1 ? 'file' : 'files', value: session.files.length },
      { label: 'tool calls', value: session.toolCalls },
    ],
  })

  let start = 0
  const timed = scenes.map((s) => {
    const out = { ...s, start } as Scene
    start += s.dur
    return out
  })
  const images = [
    ...new Set(
      timed.flatMap((s) => {
        if (s.kind === 'shot') return [s.image]
        if (s.kind === 'hero' && s.image !== null) return [s.image]
        if (s.kind === 'outcome') return [s.image, s.before].filter((r): r is number => r !== null)
        return []
      }),
    ),
  ]
  return { id: session.id, title, project: session.project, w: 1080, h: 1920, fps: 30, duration: start, scenes: timed, images }
}

export function sceneAt(reel: Reel, t: number): { scene: Scene; local: number; index: number } {
  const clamped = Math.min(Math.max(t, 0), reel.duration - 1e-6)
  let index = reel.scenes.findIndex((s) => clamped < s.start + s.dur)
  if (index < 0) index = reel.scenes.length - 1
  const scene = reel.scenes[index]
  return { scene, local: clamped - scene.start, index }
}
