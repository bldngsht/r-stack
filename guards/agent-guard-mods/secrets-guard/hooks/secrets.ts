// What counts as a secret file, which shell commands would print one, and how keys in text are masked.

const SAFE_ENV_SUFFIXES = new Set(['example', 'sample', 'template', 'dist'])
const SECRET_NAMES = new Set([
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc', '.npmrc', '.pypirc', 'credentials', 'credentials.json',
])
const SECRET_EXTENSION = /\.(pem|key|p12|pfx|keystore|jks)$/
const SECRETS_CONFIG = /^secrets?\.(json|yaml|yml|toml)$/
const SERVICE_ACCOUNT = /^service[-_]account.*\.json$/

export function fileName(path: string): string {
  const trimmed = path.trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}

function isSecretEnvName(name: string): boolean {
  if (name === '.env') return true
  if (!name.startsWith('.env.')) return false
  const lastSuffix = name.slice(name.lastIndexOf('.') + 1)
  return !SAFE_ENV_SUFFIXES.has(lastSuffix)
}

export function isSecretFile(path: string): boolean {
  const name = fileName(path).toLowerCase()
  return (
    isSecretEnvName(name) ||
    SECRET_NAMES.has(name) ||
    SECRET_EXTENSION.test(name) ||
    SECRETS_CONFIG.test(name) ||
    SERVICE_ACCOUNT.test(name)
  )
}

const READERS = new Set([
  'cat', 'less', 'more', 'head', 'tail', 'bat', 'grep', 'rg', 'awk', 'sed', 'strings', 'xxd', 'od', 'hexdump',
  'base64', 'source', '.', 'nl', 'cut', 'sort', 'jq', 'yq', 'diff', 'type', 'get-content', 'gc', 'select-string',
  'sls', 'findstr',
])
const BARE_DUMPERS = new Set(['env', 'printenv', 'export', 'set'])
const ENV_DRIVE_LISTERS = new Set(['get-childitem', 'gci', 'ls', 'dir'])
const ENV_DRIVE = /^env:[\\/]?$/i
// `$(` and backticks start a nested command, so they split like `;` does.
const COMMAND_SEPARATORS = /&&|\|\||\$\(|[;|\n`]/
const INPUT_REDIRECT = /(?<!<)<(?!<)\s*([^\s<>|&;()]+)/g

function wordsOf(part: string): string[] {
  return part
    .split(/\s+/)
    .map(word => word.replace(/^[("']+|[)"']+$/g, ''))
    .filter(Boolean)
}

function dumpReason(head: string, args: string[]): string | null {
  const lower = head.toLowerCase()
  const dumpsAll =
    (BARE_DUMPERS.has(lower) && args.length === 0) ||
    (ENV_DRIVE_LISTERS.has(lower) && args.length === 1 && ENV_DRIVE.test(args[0] ?? ''))
  return dumpsAll ? `\`${head}\` prints every environment variable, keys included` : null
}

function readerReason(head: string, args: string[]): string | null {
  if (!READERS.has(head.toLowerCase())) return null
  const file = args.find(arg => isSecretFile(arg.replace(/^[<>]+/, '')))
  return file ? `\`${head}\` would print ${file}` : null
}

function redirectReason(head: string, part: string): string | null {
  for (const match of part.matchAll(INPUT_REDIRECT)) {
    const file = match[1] ?? ''
    if (isSecretFile(file)) return `\`${head}\` would print ${file}`
  }
  return null
}

// Returns why a Bash or PowerShell command would print a secret, or null when it would not.
export function secretCommand(command: string): string | null {
  for (const part of command.split(COMMAND_SEPARATORS)) {
    const [first, ...args] = wordsOf(part)
    if (!first) continue
    const head = fileName(first)
    const reason = dumpReason(head, args) ?? readerReason(head, args) ?? redirectReason(head, part)
    if (reason) return reason
  }
  return null
}

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*$)/g
const TOKEN_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g, // Anthropic sk-ant-, OpenAI sk- and sk-proj-
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/g, // AWS access key id
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/g,
  /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g, // Google
  /(?<![A-Za-z0-9])(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}/g, // Stripe
  /(?<![A-Za-z0-9_])re_[A-Za-z0-9_]{20,}/g, // Resend
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, // JWT, as Supabase keys are
  /(?<![A-Za-z0-9])sbp_[a-f0-9]{40}/g, // Supabase personal token
]
// Upper case names only, and values that are not code: `password = getPassword()` or
// `API_KEY = process.env.API_KEY` in source must stay intact, or Claude could not edit that line.
const SECRET_ASSIGNMENT =
  /(?<![A-Za-z0-9_])([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)(?!process\.env|import\.meta|os\.environ|os\.getenv|Deno\.env|\$|[^\s"'`(){}[\];,]*\()([^\s"'`(){}[\];,]{8,})/g

export const PRIVATE_KEY_MASK = '[private key masked by secrets-guard]'

export function maskKeys(text: string): { text: string; count: number } {
  let count = 0
  const countAnd = (replacement: string) => {
    count++
    return replacement
  }
  let masked = text.replace(PRIVATE_KEY_BLOCK, () => countAnd(PRIVATE_KEY_MASK))
  for (const pattern of TOKEN_PATTERNS) {
    masked = masked.replace(pattern, token => countAnd(`${token.slice(0, 4)}…[masked]`))
  }
  masked = masked.replace(SECRET_ASSIGNMENT, (whole, name: string, separator: string, quote: string, value: string) =>
    value.includes('[masked]') ? whole : countAnd(`${name}${separator}${quote}[masked]`),
  )
  return { text: masked, count }
}
