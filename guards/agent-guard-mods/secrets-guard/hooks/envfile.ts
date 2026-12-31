// Reads key names out of a .env file without exposing values, sets one key, and finds the keys code reads.

export type EnvKey = { name: string; length: number }

const KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const NEEDS_QUOTES = /[\s#"'$]/

function lineEnding(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

function valueOf(raw: string): string {
  const trimmed = raw.trim()
  const quoted = trimmed.match(/^(["'])(.*)\1/)
  if (quoted) return quoted[2] ?? ''
  return trimmed.replace(/\s+#.*$/, '')
}

export function listKeys(text: string): EnvKey[] {
  const keys: EnvKey[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(KEY_LINE)
    if (match?.[1]) keys.push({ name: match[1], length: valueOf(match[2] ?? '').length })
  }
  return keys
}

export function describeKey(key: EnvKey): string {
  return key.length ? `${key.name}  hidden · ${key.length} chars` : `${key.name}  empty`
}

// Returns why a key cannot be set, or null when the name and value are fine.
export function invalidKeyReason(name: string, value: string): string | null {
  if (!KEY_NAME.test(name)) return `"${name}" is not a valid variable name. Use letters, digits and _, not starting with a digit.`
  if (!value) return 'The value is empty, so nothing was set.'
  if (/[\r\n]/.test(value)) return 'The value has a line break in it, so nothing was set.'
  return null
}

// Single quotes keep $ and # literal in dotenv and shells; double quotes only when the value holds a single quote.
function quoted(value: string): string {
  if (!NEEDS_QUOTES.test(value)) return value
  if (!value.includes("'")) return `'${value}'`
  return `"${value.replace(/(["\\$])/g, '\\$1')}"`
}

// Replaces the key's line when it is there, otherwise appends it.
export function setKey(text: string, name: string, value: string): string {
  const eol = lineEnding(text)
  const line = `${name}=${quoted(value)}`
  const lines = text ? text.split(/\r?\n/) : []
  const index = lines.findIndex(existing => existing.match(KEY_LINE)?.[1] === name)
  if (index >= 0) {
    lines[index] = line
    return lines.join(eol)
  }
  if (lines[lines.length - 1] === '') lines.pop()
  return [...lines, line, ''].join(eol)
}

const ENV_READS: readonly RegExp[] = [
  /process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /process\.env\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /os\.environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /os\.environ\.get\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /os\.getenv\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /Deno\.env\.get\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
]
const PLATFORM_VARIABLES = new Set(['NODE_ENV', 'HOME', 'PATH', 'PWD', 'USER', 'SHELL', 'TERM', 'CI', 'PORT', 'TZ', 'LANG'])

export const CODE_FILE = /\.(ts|tsx|js|mjs|cjs|py|sh)$/i
export const SKIPPED_FOLDERS = new Set(['node_modules', '.git', '.next', 'dist', 'build'])

export function readsIn(code: string): string[] {
  const names = new Set<string>()
  for (const pattern of ENV_READS) {
    for (const match of code.matchAll(pattern)) {
      const name = match[1]
      if (name && !PLATFORM_VARIABLES.has(name)) names.add(name)
    }
  }
  return [...names]
}

export function missingKeys(read: readonly string[], set: readonly string[]): string[] {
  const present = new Set(set)
  return [...new Set(read)].filter(name => !present.has(name)).sort()
}
