// Everything a reel shows comes from a private transcript, and a transcript also holds text from
// files, pages and tools nobody here wrote. Before any string reaches a frame, the terminal or
// the agent, strip what should not be shown (home directories, user names, emails, anything
// shaped like a credential) and what should not be obeyed (terminal escapes, hidden characters).
// This is a floor, not a review: it cannot know every secret, and screenshots are not redacted.

export type RedactContext = { home: string; cwd: string }

// Longer than anything a reel shows. Redacting only this much keeps hostile input from being slow;
// callers cut to their own length afterwards, so a secret is never cut in half first.
export const MAX_TEXT = 12_000

const HIDDEN = '••••••'

const SECRETS: RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  // Well-known token prefixes
  /\b(?:sk|pk|rk)[-_](?:[a-z0-9]{2,8}[-_])*[A-Za-z0-9_-]{16,200}/g,
  /\b(?:gh[pousr]|github_pat|glpat|gldt|glrt|npm|pypi|hf|npg|dop_v1|doo_v1|shpat|shpss|shpca|figd|whsec|lin_api|dapi|rnd|vcp|sbp|xai|gsk|r8|nvapi|tvly|pplx|ATATT3)[-_][A-Za-z0-9_-]{12,400}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,200}|\bxapp-[A-Za-z0-9-]{10,200}/g,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,60}|\bya29\.[0-9A-Za-z_-]{20,400}/g,
  /\bSG\.[A-Za-z0-9_-]{16,40}\.[A-Za-z0-9_-]{16,60}/g,
  /\bAGE-SECRET-KEY-[0-9A-Z]{20,80}/g,
  /\beyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,4000}(?:\.[A-Za-z0-9_-]{0,4000})?/g,
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s\/@:'"]{0,200}:[^\s\/@'"]{1,400}@[^\s'"]{0,400}/gi, // user:password@ in any URL
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s'"]{1,600}/gi,
  /\bhttps:\/\/(?:hooks\.[a-z0-9.-]{1,60}|[a-z0-9.-]{1,60})\/(?:api\/webhooks|services|webhooks?|hooks)\/[^\s'"<>)]{8,400}/gi,
]

// NAME=value, "name": "value", --name value, where the name says it is secret
const NAMED = /((?:secret|token|passw(?:or)?d|passwd|passphrase|pwd|api[-_ ]?key|apikey|private[-_]?key|access[-_]?key|client[-_]?secret|auth[-_]?key|credential|cookie|session[-_]?id)s?[A-Za-z0-9_-]{0,40}["'`]?\s{0,3}(?:=>|[:=])\s{0,3}["'`]?)(?!["'`\s])([^\s"'`,;}]{4,400})/gi
const FLAG = /(--?(?:[a-z-]{0,20})(?:secret|token|password|passwd|api-?key|access-?key)[a-z-]{0,20}[ =]["']?)([^\s"']{4,400})/gi
// "Bearer …" and the like, unless what follows is an ordinary word ("basic understanding")
const SCHEME = /\b(Bearer|Basic|Token)(\s+)([A-Za-z0-9+/=._~-]{12,4000})/gi
const isWord = (v: string) => /^[A-Za-z]?[a-z]+[.]?$/.test(v)
// A long run mixing cases and digits is a key more often than it is a word
const RANDOM = /(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_-]{32,512}={0,2}(?![A-Za-z0-9+/_=-])/g
const looksRandom = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && (s.match(/\d/g)?.length ?? 0) >= 3 && !/^(?:[A-Za-z][a-z-]*\/)+/.test(s)

const EMAIL = /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,6}[A-Za-z]{2,24}\b/g
const PHONE = /(?<![\w.])\+\d{1,3}(?:[ .()-]{1,2}\d{1,4}){3,6}(?!\w)/g
const IPV4 = /(?<![\d.])(?!127\.0\.0\.1|0\.0\.0\.0)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const QUERY = /(\bhttps?:\/\/[^\s?#"'<>)]{1,400})\?[^\s"'<>)]{1,2000}/gi

// Terminal escapes, other control characters, and characters that hide or reorder text
const ESCAPES = /\x1b(?:\[[0-?]{0,40}[ -\/]{0,10}[@-~]|\][^\x07\x1b]{0,400}(?:\x07|\x1b\\)?|.)?/g
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}\u{e0000}-\u{e007f}]/gu

// Short or common account names are also ordinary words; hiding those would garble the text
const COMMON = new Set(['admin', 'ubuntu', 'debian', 'guest', 'users', 'shared', 'runner', 'vscode', 'codespace', 'developer', 'workspace', 'default'])

export function redact(input: string, ctx: Partial<RedactContext> = {}): string {
  let s = input.slice(0, MAX_TEXT).replace(ESCAPES, '').replace(CONTROL, '')
  for (const re of SECRETS) s = s.replace(re, HIDDEN)
  s = s.replace(SCHEME, (m, scheme: string, gap: string, v: string) => (isWord(v) ? m : scheme + gap + HIDDEN))
  // "tokens: not working" is prose; "password: hunter" is not
  s = s.replace(NAMED, (m, name: string, v: string) => (isWord(v) && /(?:tokens?|cookies?|credentials?|keys?|ids?)\s{0,3}:\s{1,3}$/i.test(name) ? m : name + HIDDEN)).replace(FLAG, (_, name: string) => name + HIDDEN)
  if (ctx.cwd && ctx.cwd.length > 1) s = s.split(ctx.cwd + '/').join('').split(ctx.cwd).join('.')
  if (ctx.home && ctx.home.length > 1) s = s.split(ctx.home).join('~')
  // Any other home directory, including ones that name the user
  s = s.replace(/\/(?:Users|home)\/[^/\s'"`:]{1,64}/g, '~').replace(/(?<=^|[\s/'"`(])-(?:Users|home)-[^-\s/'"`]{1,64}(?=-|$|[\s/'"`)])/g, '-~').replace(/\b[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s'"`:]{1,64}/g, '~')
  s = s.replace(/\/private\/(?:tmp|var\/folders)\/[^\s'"]{0,400}/g, '<tmp>').replace(/\/var\/folders\/[^\s'"]{0,400}/g, '<tmp>')
  s = s.replace(QUERY, '$1')
  s = s.replace(EMAIL, '•••@•••').replace(PHONE, '•••').replace(IPV4, '•••').replace(UUID, (u) => u.slice(0, 8))
  s = s.replace(RANDOM, (m) => (looksRandom(m) ? HIDDEN : m))
  // The account name on its own, as it appears in prompts and shell output
  const user = ctx.home?.split(/[\\/]/).filter(Boolean).pop() ?? ''
  if (user.length >= 5 && /^[\w.-]+$/.test(user) && !COMMON.has(user.toLowerCase())) s = s.replace(new RegExp(`(?<![\\w-])${user.replace(/[.\\-]/g, '\\$&')}(?![\\w-])`, 'gi'), '•••')
  return s
}

// Files whose contents are secrets by nature: their diffs are never shown
export const isSensitiveFile = (file: string) =>
  /(?:^|[\\/])(?:\.env[^\\/]*|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)[^\\/]*|known_hosts|[^\\/]*(?:secret|credential|password)s?[^\\/]*\.(?:json|ya?ml|toml|ini|txt|env|cfg|conf|properties)|[^\\/]+\.(?:pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|tfvars|tfstate))$|(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|docker)[\\/]/i.test(file)
