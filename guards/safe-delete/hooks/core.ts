// The pure part of safe-delete: reading a command, mapping its paths to Windows form, and the
// moves in and out of the holding folder. Every outside effect goes through a `Run` function, so
// tests drive this file with a fake and the mod drives it with $.process.run.

export type Tool = 'Bash' | 'PowerShell'
export type RunOptions = { cwd?: string; stdin?: string }
export type RunResult = { exitCode: number; stdout: string; stderr: string }
export type Run = (argv: string[], options?: RunOptions) => Promise<RunResult>

export type PathArg = { text: string; glob: boolean }
export type Plan =
  | { kind: 'none' }
  | { kind: 'refuse'; reason: string }
  | { kind: 'paths'; args: PathArg[] }
  | { kind: 'find'; command: string }
  | { kind: 'git-clean'; argv: string[] }
export type Item = { from: string; to: string }
export type Receipt = { at: string; tool: Tool; command: string; items: Item[]; undone?: boolean; purgedAt?: string }

type Token = { text: string; quoted: boolean; expands: boolean; glob: boolean }

const BASH_DELETE_HEADS = new Set(['rm', 'unlink', 'rmdir'])
const BASH_WRAPPERS = new Set(['sudo', 'command', 'nice', 'env', 'xargs', 'exec', 'time'])
const POWERSHELL_DELETE_HEADS = new Set(['remove-item', 'ri', 'rm', 'del', 'erase', 'rd', 'rmdir'])
const POWERSHELL_VALUE_PARAMS = [
  'erroraction', 'ea', 'errorvariable', 'ev', 'warningaction', 'wa', 'warningvariable', 'wv',
  'informationaction', 'infa', 'informationvariable', 'iv', 'outvariable', 'ov', 'outbuffer', 'ob',
  'pipelinevariable', 'pv', 'credential', 'stream',
]
const POWERSHELL_FILTER_PARAMS = ['filter', 'include', 'exclude']
const SEPARATOR = /;|&&|\|\||\||&|\n|\$\(|@\(|`|\(|\)|\{|\}/
const REDIRECTION = /\d*[<>]+(&\d+)?/g
const COMPOUND_REASON = 'the delete is joined to another command'

// ---------- reading a command ----------

// Heredoc bodies are text, not commands: drop them so a line like "rm -rf x" inside one passes.
function stripHeredocs(command: string): string {
  const lines = command.split('\n')
  const kept: string[] = []
  let delimiter: string | undefined
  for (const line of lines) {
    if (delimiter !== undefined) {
      if (line.trim() === delimiter) delimiter = undefined
      continue
    }
    kept.push(line)
    delimiter = /<<-?\s*['"]?(\w+)['"]?/.exec(line)?.[1]
  }
  return kept.join('\n')
}

// Quoted text is blanked so only real syntax is left. A double-quoted string that runs a
// command inside it ($( or a backtick) stays, because that inner command really runs.
function maskQuotedText(command: string): string {
  return command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, quoted =>
    quoted.startsWith('"') && /\$\(|`/.test(quoted) ? quoted : '""',
  )
}

function headWords(segment: string, tool: Tool): string[] {
  const words = segment.trim().split(/\s+/).filter(Boolean)
  if (tool === 'PowerShell') return words
  let start = 0
  while (start < words.length && (BASH_WRAPPERS.has(words[start]!) || /^\w+=/.test(words[start]!) || /^-/.test(words[start]!))) start++
  return words.slice(start)
}

function commandName(word: string, tool: Tool): string {
  const base = word.split(tool === 'Bash' ? '/' : /[\\/]/).pop() ?? ''
  return tool === 'PowerShell' ? base.toLowerCase() : base
}

function isDeleteWords(words: string[], tool: Tool): boolean {
  const head = commandName(words[0] ?? '', tool)
  if (head === 'git') return words.includes('clean')
  if (tool === 'PowerShell') return POWERSHELL_DELETE_HEADS.has(head)
  return BASH_DELETE_HEADS.has(head) || (head === 'find' && words.includes('-delete'))
}

function tokenizeBash(command: string): Token[] | undefined {
  const tokens: Token[] = []
  let token: Token | undefined
  let quote: string | undefined
  const current = () => (token ??= { text: '', quoted: false, expands: false, glob: false })
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === "'") {
      if (c === "'") quote = undefined
      else current().text += c
    } else if (quote === '"') {
      if (c === '"') quote = undefined
      else if (c === '\\' && /["\\$`]/.test(command[i + 1] ?? '')) current().text += command[++i]
      else {
        if (c === '$') current().expands = true
        current().text += c
      }
    } else if (/\s/.test(c)) {
      if (token) tokens.push(token)
      token = undefined
    } else if (c === "'" || c === '"') {
      quote = c
      current().quoted = true
    } else if (c === '\\') {
      if (i + 1 < command.length) current().text += command[++i]
    } else {
      if (c === '$') current().expands = true
      if (/[*?[]/.test(c)) current().glob = true
      current().text += c
    }
  }
  if (quote) return undefined
  if (token) tokens.push(token)
  return dropRedirections(tokens)
}

function dropRedirections(tokens: Token[]): Token[] {
  const kept: Token[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.quoted || !/^\d*[<>]/.test(t.text)) kept.push(t)
    else if (/^\d*[<>]+&?$/.test(t.text)) i++
  }
  return kept
}

function tokenizePowerShell(command: string): Token[] | undefined {
  const tokens: Token[] = []
  let token: Token | undefined
  let quote: string | undefined
  const current = () => (token ??= { text: '', quoted: false, expands: false, glob: false })
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote && command[i + 1] === quote) current().text += command[++i]
      else if (c === quote) quote = undefined
      else {
        if (c === '$' && quote === '"') current().expands = true
        current().text += c
      }
    } else if (/[\s,]/.test(c)) {
      if (token) tokens.push(token)
      token = undefined
    } else if (c === "'" || c === '"') {
      quote = c
      current().quoted = true
    } else {
      if (c === '$') current().expands = true
      current().text += c
    }
  }
  if (quote) return undefined
  if (token) tokens.push(token)
  return dropRedirections(tokens)
}

function bashOperands(tokens: Token[]): Token[] {
  const operands: Token[] = []
  let isPastOptions = false
  for (const t of tokens) {
    if (!isPastOptions && t.text === '--') isPastOptions = true
    else if (isPastOptions || !t.text.startsWith('-') || t.text === '-') operands.push(t)
  }
  return operands
}

function isPrefixOf(word: string, names: string[]): boolean {
  return names.some(name => name.startsWith(word))
}

function powerShellParamKind(name: string): 'path' | 'literal' | 'filter' | 'value' | 'switch' {
  if (name.length >= 2 && 'path'.startsWith(name)) return 'path'
  if (name === 'lp' || name === 'pspath' || (name.length >= 1 && 'literalpath'.startsWith(name))) return 'literal'
  if (name.length >= 2 && isPrefixOf(name, POWERSHELL_FILTER_PARAMS)) return 'filter'
  if (POWERSHELL_VALUE_PARAMS.includes(name)) return 'value'
  return 'switch'
}

function powerShellPathArgs(tokens: Token[]): PathArg[] | { reason: string } {
  const args: PathArg[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.quoted || !t.text.startsWith('-') || t.text.length < 2) {
      args.push({ text: t.text, glob: true })
      continue
    }
    const colon = t.text.indexOf(':')
    const name = t.text.slice(1, colon < 0 ? undefined : colon).toLowerCase()
    const inline = colon < 0 ? undefined : t.text.slice(colon + 1)
    const kind = powerShellParamKind(name)
    if (kind === 'filter') return { reason: `-${name} narrows what is deleted; list the paths to delete instead` }
    if (kind === 'switch') continue
    const value = inline ?? tokens[++i]?.text
    if (value !== undefined && kind !== 'value') args.push({ text: value, glob: kind === 'path' })
  }
  return args
}

function gitCleanDryRun(tokens: Token[]): string[] {
  const options = tokens.slice(2).map(t => t.text)
  const kept = options
    .filter(o => !['--force', '-i', '--interactive'].includes(o))
    .map(o => (/^-[a-zA-Z]+$/.test(o) ? o.replace(/[fi]/g, '') : o))
    .filter(o => o !== '-')
  return ['git', 'clean', '-n', ...kept]
}

function classifySingle(command: string, tool: Tool): Plan {
  const tokens = tool === 'Bash' ? tokenizeBash(command) : tokenizePowerShell(command)
  if (!tokens) return { kind: 'none' }
  const start = tool === 'Bash' ? tokens.findIndex(t => !(BASH_WRAPPERS.has(t.text) || /^\w+=/.test(t.text) || /^-/.test(t.text))) : 0
  const words = tokens.slice(Math.max(start, 0))
  const head = commandName(words[0]?.text ?? '', tool)
  if (head === 'git') {
    if (words[1]?.text === 'clean') return { kind: 'git-clean', argv: gitCleanDryRun(words) }
    return words.some(w => w.text === 'clean') ? { kind: 'refuse', reason: 'run git clean as "git clean ..." from the folder it cleans' } : { kind: 'none' }
  }
  if (tool === 'Bash' && head === 'find' && words.some(w => w.text === '-delete')) {
    return { kind: 'find', command: command.replace(/(^|\s)-delete(?=\s|$)/, '$1-print0') }
  }
  if (!isDeleteWords([head], tool)) return { kind: 'none' }
  const rest = words.slice(1)
  const args = tool === 'Bash' ? bashOperands(rest).map(t => ({ text: t.text, glob: t.glob })) : powerShellPathArgs(rest)
  if (!Array.isArray(args)) return { kind: 'refuse', reason: args.reason }
  const variable = rest.find(t => t.expands && args.some(a => a.text === t.text))
  if (variable) return { kind: 'refuse', reason: `${variable.text} uses a variable; write the path out in full` }
  return { kind: 'paths', args }
}

export function classify(command: string, tool: Tool): Plan {
  const masked = maskQuotedText(stripHeredocs(command)).replace(REDIRECTION, ' ')
  const segments = masked.split(SEPARATOR).filter(s => s.trim())
  const hasDelete = segments.some(s => isDeleteWords(headWords(s, tool), tool))
  if (!hasDelete) return { kind: 'none' }
  if (segments.length > 1) return { kind: 'refuse', reason: COMPOUND_REASON }
  return classifySingle(command, tool)
}

// ---------- paths ----------

// Maps one argument to an absolute Windows path, or undefined for a Git Bash path with no drive
// (/tmp, /usr) whose Windows location this module cannot know.
export function toWindowsPath(text: string, cwd: string, home: string, tool: Tool): string | undefined {
  const slashed = text.replace(/\\/g, '/')
  const base = cwd.replace(/[\\/]+$/, '')
  let path: string
  if (slashed === '~' || slashed.startsWith('~/')) path = home + slashed.slice(1)
  else if (/^[a-zA-Z]:\//.test(slashed)) path = slashed
  else if (tool === 'Bash' && /^\/[a-zA-Z](\/|$)/.test(slashed)) path = `${slashed[1]!.toUpperCase()}:/${slashed.slice(3)}`
  else if (slashed.startsWith('/')) {
    if (tool === 'Bash') return undefined
    path = base.slice(0, 2) + slashed
  } else path = `${base}/${slashed}`
  const tidy = path.replace(/\/\.(?=\/|$)/g, '').replace(/\/+/g, '/')
  return tidy.replace(/\//g, '\\').replace(/\\+$/, '').replace(/^([a-zA-Z]:)$/, '$1\\')
}

// The folder that holds the moved files and the receipts. Empty means the default under the
// home folder; a relative setting is read from the home folder, as PowerShell would.
export function holdingRoot(configured: string, home: string): string {
  const text = configured.trim()
  if (!text) return `${home}\\.claude\\safe-delete`
  return toWindowsPath(text, home, home, 'PowerShell')!
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? ''
}

// PowerShell wildcards match names that start with a dot; a Bash glob does not unless asked.
export function dropDotfiles(pattern: string, matches: string[]): string[] {
  return lastSegment(pattern).startsWith('.') ? matches : matches.filter(m => !lastSegment(m).startsWith('.'))
}

// Keep only top-level paths: a folder that moves takes its contents with it.
export function topLevel(paths: string[]): string[] {
  const key = (p: string) => p.toLowerCase().replace(/\\+$/, '')
  const unique = [...new Map(paths.map(p => [key(p), p])).values()]
  return unique.filter(p => !unique.some(q => q !== p && key(p).startsWith(`${key(q)}\\`)))
}

// Names inside one batch folder never collide: a repeated name gets " 2", " 3".
export function binDestinations(paths: string[], batchDir: string): Item[] {
  const taken = new Set<string>()
  return paths.map(from => {
    const base = lastSegment(from) || 'item'
    let name = base
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`
    taken.add(name.toLowerCase())
    return { from, to: `${batchDir}\\${name}` }
  })
}

export function batchStamp(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(/[:.]/g, '-')
}

export function preview(paths: string[]): string {
  const shown = paths.slice(0, 10).map(p => `  ${p}`).join('\n')
  return `${paths.length} item(s)${paths.length > 10 ? ', first 10' : ''}:\n${shown}`
}

// ---------- PowerShell scripts ----------
// Paths cross into PowerShell as base64 of UTF-8 lines on stdin and come back the same way, so
// no quoting or console code page can change a name on the way.

const RESOLVE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = [Text.Encoding]::UTF8
function Decode($b) { $utf8.GetString([Convert]::FromBase64String($b)) }
$i = 0
foreach ($line in ([Console]::In.ReadToEnd() -split '\\r?\\n')) {
  if (-not $line.Trim()) { continue }
  $mode, $b = $line.Trim().Split(' ')
  $path = Decode $b
  $found = if ($mode -eq 'G') { Get-Item -Path $path -Force -ErrorAction SilentlyContinue } else { Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
  foreach ($f in @($found)) { if ($f) { [Console]::Out.WriteLine("$i " + [Convert]::ToBase64String($utf8.GetBytes($f.FullName))) } }
  $i++
}
`

const MOVE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = [Text.Encoding]::UTF8
function Decode($b) { $utf8.GetString([Convert]::FromBase64String($b)) }
function Move-Safely($from, $to) {
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
  $sameDrive = [IO.Path]::GetPathRoot($from) -eq [IO.Path]::GetPathRoot($to)
  if ($sameDrive -or -not (Test-Path -LiteralPath $from -PathType Container)) {
    Move-Item -LiteralPath $from -Destination $to
    return
  }
  # Move-Item cannot carry a folder to another drive: copy it whole, then remove the source.
  Copy-Item -LiteralPath $from -Destination $to -Recurse -Force
  Remove-Item -LiteralPath $from -Recurse -Force
}
$i = 0
foreach ($line in ([Console]::In.ReadToEnd() -split '\\r?\\n')) {
  if (-not $line.Trim()) { continue }
  $a, $b = $line.Trim().Split(' ')
  $from = Decode $a
  $to = Decode $b
  if (Test-Path -LiteralPath $to) { [Console]::Out.WriteLine("$i taken") }
  else {
    try { Move-Safely $from $to; [Console]::Out.WriteLine("$i ok") }
    catch { [Console]::Out.WriteLine("$i failed " + [Convert]::ToBase64String($utf8.GetBytes($_.Exception.Message))) }
  }
  $i++
}
`

export function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

export function decodeBase64(b64: string): string {
  const binary = atob(b64)
  return new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)))
}

// -EncodedCommand takes the script as base64 of UTF-16LE, which needs no quoting on a command line.
function encodeCommand(script: string): string {
  let binary = ''
  for (let i = 0; i < script.length; i++) {
    const code = script.charCodeAt(i)
    binary += String.fromCharCode(code & 0xff, code >> 8)
  }
  return btoa(binary)
}

export function powershellArgv(script: string): string[] {
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeCommand(script)]
}

function parseIndexedLines(stdout: string): Array<{ index: number; fields: string[] }> {
  return stdout
    .split(/\r?\n/)
    .filter(l => l.trim())
    .map(l => {
      const [index, ...fields] = l.trim().split(' ')
      return { index: Number(index), fields }
    })
}

// ---------- resolving what a command would delete ----------

export type Resolved = { paths: string[]; missing: string[]; error?: string }

async function resolvePathArgs(args: PathArg[], cwd: string, home: string, tool: Tool, run: Run): Promise<Resolved> {
  const unmapped = args.filter(a => toWindowsPath(a.text, cwd, home, tool) === undefined).map(a => a.text)
  if (unmapped.length) return { paths: [], missing: [], error: `${unmapped.join(', ')} has no drive letter; use a path like /c/... or C:\\...` }
  const stdin = args.map(a => `${a.glob ? 'G' : 'L'} ${encodeBase64(toWindowsPath(a.text, cwd, home, tool)!)}`).join('\n')
  const r = await run(powershellArgv(RESOLVE_SCRIPT), { cwd, stdin })
  if (r.exitCode !== 0) return { paths: [], missing: [], error: r.stderr.trim() || 'PowerShell could not resolve the paths' }
  const found = args.map((): string[] => [])
  for (const { index, fields } of parseIndexedLines(r.stdout)) found[index]?.push(decodeBase64(fields[0] ?? ''))
  const perArg = args.map((a, i) => (tool === 'Bash' && a.glob ? dropDotfiles(a.text, found[i]!) : found[i]!))
  return { paths: perArg.flat(), missing: args.filter((_, i) => perArg[i]!.length === 0).map(a => a.text) }
}

async function resolveFind(command: string, cwd: string, home: string, shell: string, run: Run): Promise<Resolved> {
  const r = await run([shell, '-c', command], { cwd })
  if (r.exitCode !== 0) return { paths: [], missing: [], error: r.stderr.trim() || `find exited with ${r.exitCode}` }
  const listed = r.stdout.split('\0').filter(p => p && p !== '.')
  const paths = listed.map(p => toWindowsPath(p, cwd, home, 'Bash')).filter((p): p is string => p !== undefined)
  const cwdKey = cwd.replace(/[\\/]+$/, '').toLowerCase()
  return { paths: paths.filter(p => p.toLowerCase() !== cwdKey), missing: [] }
}

async function resolveGitClean(argv: string[], cwd: string, home: string, run: Run): Promise<Resolved> {
  const r = await run(argv, { cwd })
  if (r.exitCode !== 0) return { paths: [], missing: [], error: r.stderr.trim() || `git clean -n exited with ${r.exitCode}` }
  const paths = r.stdout
    .split(/\r?\n/)
    .map(l => /^Would remove (.+)$/.exec(l)?.[1])
    .filter((p): p is string => p !== undefined)
    .map(p => toWindowsPath(p.replace(/\/$/, ''), cwd, home, 'Bash')!)
  return { paths, missing: [] }
}

export async function resolvePlan(plan: Plan, cwd: string, home: string, tool: Tool, shell: string, run: Run): Promise<Resolved> {
  if (plan.kind === 'paths') return resolvePathArgs(plan.args, cwd, home, tool, run)
  if (plan.kind === 'find') return resolveFind(plan.command, cwd, home, shell, run)
  if (plan.kind === 'git-clean') return resolveGitClean(plan.argv, cwd, home, run)
  return { paths: [], missing: [] }
}

// ---------- build output ----------
// Compiler output is rebuilt by the next build and runs to tens of gigabytes, so holding it only
// fills the drive the holding folder is on. It is recognized by proof on disk, never by its name
// alone: a folder named "target" beside a Cargo.toml that cargo tagged as a cache (or that holds
// nothing but folders cargo tagged), or a path inside one. A link or junction is never counted, because deleting through one reaches elsewhere.

const BUILD_OUTPUT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = [Text.Encoding]::UTF8
function Decode($b) { $utf8.GetString([Convert]::FromBase64String($b)) }
function Is-Link($item) { [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint) }
function Has-CargoTag($dir) {
  $tag = Join-Path $dir.FullName 'CACHEDIR.TAG'
  return (Test-Path -LiteralPath $tag -PathType Leaf) -and ([IO.File]::ReadAllText($tag) -match 'created by cargo')
}
# A build given its own --target-dir under target (target\\dist) puts cargo's tag one level down
# and leaves target itself untagged. That counts only when everything in target is such a folder.
function Holds-OnlyCargoFolders($dir) {
  $entries = @($dir.EnumerateFileSystemInfos())
  if (-not $entries.Count) { return $false }
  foreach ($e in $entries) {
    if (-not ($e -is [IO.DirectoryInfo]) -or (Is-Link $e) -or -not (Has-CargoTag $e)) { return $false }
  }
  return $true
}
function Is-CargoTarget($dir) {
  if ($dir.Name -ne 'target' -or -not $dir.Parent -or (Is-Link $dir)) { return $false }
  if (-not (Test-Path -LiteralPath (Join-Path $dir.Parent.FullName 'Cargo.toml') -PathType Leaf)) { return $false }
  return (Has-CargoTag $dir) -or (Holds-OnlyCargoFolders $dir)
}
function Is-BuildOutput($path) {
  $item = Get-Item -LiteralPath $path -Force
  if (Is-Link $item) { return $false }
  $dir = if ($item -is [IO.DirectoryInfo]) { $item } else { $item.Directory }
  while ($dir) {
    if (Is-CargoTarget $dir) { return $true }
    if (Is-Link $dir) { return $false }
    $dir = $dir.Parent
  }
  return $false
}
$i = 0
foreach ($line in ([Console]::In.ReadToEnd() -split '\\r?\\n')) {
  if (-not $line.Trim()) { continue }
  $verb, $b = $line.Trim().Split(' ')
  $answer = 'other'
  try { if (Is-BuildOutput (Decode $b)) { $answer = 'build' } } catch { $answer = 'other' }
  [Console]::Out.WriteLine("$i $answer")
  $i++
}
`

// True only when every path is proven build output. Any doubt (a path that is not, a script that
// fails or gives no answer for a path) is false, so the delete is held as before.
export async function isAllBuildOutput(paths: string[], run: Run): Promise<boolean> {
  if (!paths.length) return false
  const r = await run(powershellArgv(BUILD_OUTPUT_SCRIPT), { stdin: paths.map(p => `B ${encodeBase64(p)}`).join('\n') })
  if (r.exitCode !== 0) return false
  const answers = parseIndexedLines(r.stdout)
  return paths.every((_, i) => answers.some(a => a.index === i && a.fields[0] === 'build'))
}

// ---------- moving ----------

export type MoveOutcome = { moved: Item[]; taken: Item[]; failed: Array<Item & { reason: string }> }

// Moves each item from `from` to `to`, never over something already at `to`.
export async function moveItems(items: Item[], run: Run): Promise<MoveOutcome> {
  const outcome: MoveOutcome = { moved: [], taken: [], failed: [] }
  if (!items.length) return outcome
  const stdin = items.map(i => `${encodeBase64(i.from)} ${encodeBase64(i.to)}`).join('\n')
  const r = await run(powershellArgv(MOVE_SCRIPT), { stdin })
  const reported = new Set<number>()
  for (const { index, fields } of parseIndexedLines(r.stdout)) {
    const item = items[index]
    if (!item) continue
    reported.add(index)
    if (fields[0] === 'ok') outcome.moved.push(item)
    else if (fields[0] === 'taken') outcome.taken.push(item)
    else outcome.failed.push({ ...item, reason: fields[1] ? decodeBase64(fields[1]) : 'unknown error' })
  }
  const silent = items.filter((_, i) => !reported.has(i))
  outcome.failed.push(...silent.map(i => ({ ...i, reason: r.stderr.trim() || 'PowerShell gave no answer' })))
  return outcome
}

// Puts a batch back. An item whose original path is now occupied stays in the holding folder.
export async function undoBatch(receipt: Receipt, run: Run): Promise<MoveOutcome> {
  const back = await moveItems(receipt.items.map(i => ({ from: i.to, to: i.from })), run)
  const flip = (i: Item): Item => ({ from: i.to, to: i.from })
  return { moved: back.moved.map(flip), taken: back.taken.map(flip), failed: back.failed.map(f => ({ ...flip(f), reason: f.reason })) }
}

// ---------- receipts ----------

export function parseReceipts(text: string): Receipt[] {
  return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Receipt)
}

// A receipt whose time does not parse is kept: dropping it would lose history on a guess.
function isWithinDays(receipt: Receipt, now: number, days: number): boolean {
  const at = Date.parse(receipt.at)
  return Number.isNaN(at) || now - at <= days * DAY_MS
}

export function serializeReceipts(receipts: Receipt[], now: number, receiptDays: number): string {
  return receipts.filter(r => isWithinDays(r, now, receiptDays)).map(r => JSON.stringify(r)).join('\n') + '\n'
}

export function lastOpenReceipt(receipts: Receipt[]): Receipt | undefined {
  return [...receipts].reverse().find(r => !r.undone && !r.purgedAt)
}

export function undoText(receipt: Receipt, outcome: MoveOutcome): string {
  const lines = [`Put back ${outcome.moved.length} item(s) from ${receipt.at}:`, ...outcome.moved.slice(0, 10).map(i => `  ${i.from}`)]
  if (outcome.taken.length) lines.push(`Left in the holding folder, something already sits at the original path: ${outcome.taken.map(i => i.from).join(', ')}`)
  if (outcome.failed.length) lines.push(`Could not put back: ${outcome.failed.map(f => `${f.from} (${f.reason})`).join(', ')}`)
  return lines.join('\n')
}

// ---------- purging the holding folder ----------

export type Files = { read: (path: string) => Promise<string>; write: (path: string, text: string) => Promise<void> }
export type Holding = { bin: string; receipts: string; stamp: string }
export type PurgeSettings = { retentionDays: number; holdingCapMb: number; receiptDays: number }
export type PurgeRequest = { kind: 'all' } | { kind: 'cap' } | { kind: 'batch'; name: string }
export type Batch = { name: string; time: number; bytes: number }
export type PurgeResult = { purged: Batch[]; failed: Array<{ name: string; reason: string }> }

const DAY_MS = 86_400_000
const MB = 1_048_576
const BATCH_NAME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/

// One script, one verb per stdin line: list the batch folders with their sizes, delete one batch
// folder, or replace a file with another in one step.
const HOLDING_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = [Text.Encoding]::UTF8
function Decode($b) { $utf8.GetString([Convert]::FromBase64String($b)) }
function Encode($s) { [Convert]::ToBase64String($utf8.GetBytes($s)) }
# Walks a folder without entering links or junctions, so nothing outside the holding folder is
# measured or changed.
function Get-Entries($dir) {
  $stack = New-Object System.Collections.Stack
  $stack.Push([IO.DirectoryInfo]$dir)
  while ($stack.Count) {
    foreach ($e in $stack.Pop().EnumerateFileSystemInfos()) {
      $e
      $isLink = $e.Attributes -band [IO.FileAttributes]::ReparsePoint
      if ($e -is [IO.DirectoryInfo] -and -not $isLink) { $stack.Push($e) }
    }
  }
}
function Get-Batches($bin) {
  if (-not (Test-Path -LiteralPath $bin)) { return }
  foreach ($d in ([IO.DirectoryInfo]$bin).EnumerateDirectories()) {
    if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    $sum = 0
    foreach ($e in Get-Entries $d) { if ($e -is [IO.FileInfo]) { $sum += $e.Length } }
    "dir " + (Encode $d.Name) + " $sum"
  }
}
# Read-only entries (git objects) block a delete. Links and junctions are removed on their own
# first, never their targets: a recursive delete that meets one reports it as access denied.
function Remove-Batch($path) {
  foreach ($e in @(Get-Entries $path)) {
    if ($e.Attributes -band [IO.FileAttributes]::ReadOnly) { $e.Attributes = $e.Attributes -bxor [IO.FileAttributes]::ReadOnly }
    if ($e -is [IO.DirectoryInfo] -and ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $e.Delete() }
  }
  [IO.Directory]::Delete($path, $true)
}
function Replace-File($from, $to) {
  if (Test-Path -LiteralPath $to) { [IO.File]::Replace($from, $to, [NullString]::Value) } else { [IO.File]::Move($from, $to) }
}
$i = 0
foreach ($line in ([Console]::In.ReadToEnd() -split '\\r?\\n')) {
  if (-not $line.Trim()) { continue }
  $verb, $a, $b = $line.Trim().Split(' ')
  try {
    if ($verb -eq 'list') { foreach ($row in Get-Batches (Decode $a)) { [Console]::Out.WriteLine("$i $row") } }
    elseif ($verb -eq 'delete') { Remove-Batch (Decode $a) }
    elseif ($verb -eq 'replace') { Replace-File (Decode $a) (Decode $b) }
    [Console]::Out.WriteLine("$i ok")
  } catch { [Console]::Out.WriteLine("$i failed " + (Encode $_.Exception.Message)) }
  $i++
}
`

export function batchTime(name: string): number | undefined {
  const m = BATCH_NAME.exec(name)
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : undefined
}

function runHoldingScript(lines: string[], run: Run): Promise<RunResult> {
  return run(powershellArgv(HOLDING_SCRIPT), { stdin: lines.join('\n') })
}

function failureOf(result: RunResult, index: number): string | undefined {
  const line = parseIndexedLines(result.stdout).find(l => l.index === index && (l.fields[0] === 'ok' || l.fields[0] === 'failed'))
  if (!line) return result.stderr.trim() || 'PowerShell gave no answer'
  return line.fields[0] === 'failed' ? decodeBase64(line.fields[1] ?? '') || 'unknown error' : undefined
}

// Oldest first. A folder whose name is not a batch stamp is never listed, so never purged.
export async function listBatches(bin: string, run: Run): Promise<Batch[]> {
  const r = await runHoldingScript([`list ${encodeBase64(bin)}`], run)
  const failure = failureOf(r, 0)
  if (failure) throw new Error(`could not list the holding folder: ${failure}`)
  const batches = parseIndexedLines(r.stdout)
    .filter(l => l.fields[0] === 'dir')
    .map(l => ({ name: decodeBase64(l.fields[1] ?? ''), bytes: Number(l.fields[2]) || 0 }))
    .map(b => ({ ...b, time: batchTime(b.name) }))
    .filter((b): b is Batch => b.time !== undefined)
  return batches.sort((a, b) => a.time - b.time)
}

// The age rule (for 'all') then the size rule. The newest batch is the one /undo-delete puts
// back next, so neither rule takes it.
export function choosePurge(batches: Batch[], kind: 'all' | 'cap', now: number, settings: PurgeSettings): Batch[] {
  const candidates = batches.slice(0, -1)
  const expired = kind === 'all' ? candidates.filter(b => now - b.time > settings.retentionDays * DAY_MS) : []
  const overCap: Batch[] = []
  let total = batches.reduce((sum, b) => sum + b.bytes, 0) - expired.reduce((sum, b) => sum + b.bytes, 0)
  for (const b of candidates.filter(c => !expired.includes(c))) {
    if (total <= settings.holdingCapMb * MB) break
    overCap.push(b)
    total -= b.bytes
  }
  return [...expired, ...overCap]
}

async function deleteBatches(bin: string, batches: Batch[], run: Run): Promise<PurgeResult> {
  if (!batches.length) return { purged: [], failed: [] }
  const r = await runHoldingScript(batches.map(b => `delete ${encodeBase64(`${bin}\\${b.name}`)}`), run)
  const failures = batches.map((_, i) => failureOf(r, i))
  return {
    purged: batches.filter((_, i) => failures[i] === undefined),
    failed: batches.flatMap((b, i) => (failures[i] === undefined ? [] : [{ name: b.name, reason: failures[i]! }])),
  }
}

function isReceiptOfBatch(receipt: Receipt, names: string[]): boolean {
  const at = Date.parse(receipt.at)
  return !Number.isNaN(at) && names.includes(batchStamp(at))
}

export function markPurged(receipts: Receipt[], names: string[], at: string): Receipt[] {
  return receipts.map(r => (!r.purgedAt && isReceiptOfBatch(r, names) ? { ...r, purgedAt: at } : r))
}

// The receipts are the only history of what was deleted, so they are written beside the file and
// swapped in whole: a crash mid-write leaves the old file, never half of one. A receipts file that
// does not parse is left untouched rather than replaced with a shorter one.
async function recordPurged(holding: Holding, names: string[], now: number, receiptDays: number, files: Files, run: Run): Promise<void> {
  let receipts: Receipt[]
  try {
    receipts = parseReceipts(await files.read(holding.receipts))
  } catch {
    return
  }
  const temporary = `${holding.receipts}.tmp`
  await files.write(temporary, serializeReceipts(markPurged(receipts, names, new Date(now).toISOString()), now, receiptDays))
  const r = await runHoldingScript([`replace ${encodeBase64(temporary)} ${encodeBase64(holding.receipts)}`], run)
  const failure = failureOf(r, 0)
  if (failure) throw new Error(`could not update the receipts: ${failure}`)
}

export async function purge(holding: Holding, request: PurgeRequest, now: number, settings: PurgeSettings, files: Files, run: Run): Promise<PurgeResult> {
  const batches = await listBatches(holding.bin, run)
  const chosen = request.kind === 'batch' ? batches.filter(b => b.name === request.name) : choosePurge(batches, request.kind, now, settings)
  const result = await deleteBatches(holding.bin, chosen, run)
  if (result.purged.length) await recordPurged(holding, result.purged.map(b => b.name), now, settings.receiptDays, files, run)
  return result
}

export function isSweepDue(stampText: string, now: number): boolean {
  const last = Number(stampText.trim())
  return !stampText.trim() || Number.isNaN(last) || now - last >= DAY_MS
}

export async function sweepIfDue(holding: Holding, now: number, settings: PurgeSettings, files: Files, run: Run): Promise<PurgeResult | undefined> {
  if (!isSweepDue(await files.read(holding.stamp), now)) return undefined
  // Stamped before the sweep, so several sessions opened together do not all sweep at once.
  await files.write(holding.stamp, String(now))
  return purge(holding, { kind: 'all' }, now, settings, files, run)
}

function megabytes(batches: Batch[]): number {
  return Math.round(batches.reduce((sum, b) => sum + b.bytes, 0) / MB)
}

function capLabel(capMb: number): string {
  return capMb % 1024 === 0 ? `${capMb / 1024} GB` : `${capMb} MB`
}

export function sweepToast(result: PurgeResult, settings: PurgeSettings): string | undefined {
  if (!result.purged.length) return undefined
  return `safe-delete: purged ${result.purged.length} batches, ${megabytes(result.purged)} MB (older than ${settings.retentionDays} days or over ${capLabel(settings.holdingCapMb)})`
}

const PURGE_LIST_LIMIT = 10

// A purge can take hundreds of batches, so only the largest are named; the receipts hold them all.
export function purgeText(result: PurgeResult): string {
  if (!result.purged.length && !result.failed.length) return 'Nothing to purge.'
  const largest = [...result.purged].sort((a, b) => b.bytes - a.bytes).slice(0, PURGE_LIST_LIMIT)
  const hidden = result.purged.length - largest.length
  const lines = result.purged.length ? [`Purged ${result.purged.length} batch(es), ${megabytes(result.purged)} MB${hidden ? `. Largest ${largest.length}:` : ':'}`] : []
  lines.push(...largest.map(b => `  ${b.name} (${megabytes([b])} MB)`))
  if (hidden) lines.push(`  and ${hidden} smaller batch(es)`)
  if (result.failed.length) lines.push(`Could not purge: ${result.failed.map(f => `${f.name} (${f.reason})`).join(', ')}`)
  return lines.join('\n')
}
