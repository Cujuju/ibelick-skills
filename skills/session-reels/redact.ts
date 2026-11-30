// Everything a reel shows comes from a private transcript. Before any string reaches a frame,
// strip what should not be filmed: the home directory and user name in paths, email addresses,
// and anything shaped like a credential. This is a floor, not a review: watch the reel before
// sharing it, since screenshots are shown as captured.

export type RedactContext = { home: string; cwd: string }

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, // Anthropic / OpenAI keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g, // payment API keys
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bnpg_[A-Za-z0-9]{12,}/g, // Neon
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"]+/g, // connection strings carry passwords
]
// KEY=value / "token": "value" where the name says it is secret
const NAMED_SECRET = /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)(\s*[=:]\s*["']?)([^\s"']{6,})/gi
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

export function redact(input: string, ctx: Partial<RedactContext> = {}): string {
  let s = input
  if (ctx.cwd) s = s.split(ctx.cwd + '/').join('').split(ctx.cwd).join('.')
  if (ctx.home) s = s.split(ctx.home).join('~')
  // Any other home directory, including ones that name the user
  s = s.replace(/\/(?:Users|home)\/[^/\s'"]+/g, '~')
  s = s.replace(/\/private\/(?:tmp|var\/folders)\/[^\s'"]*/g, '<tmp>')
  for (const re of SECRET_PATTERNS) s = s.replace(re, '••••••')
  s = s.replace(NAMED_SECRET, (_, k: string, sep: string) => `${k}${sep}••••••`)
  s = s.replace(EMAIL, '•••@•••')
  s = s.replace(UUID, (u) => u.slice(0, 8))
  return s
}
