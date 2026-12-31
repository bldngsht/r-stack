import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import { CODE_FILE, SKIPPED_FOLDERS, describeKey, invalidKeyReason, listKeys, missingKeys, readsIn, setKey } from './envfile'
import { isSecretFile, maskKeys, secretCommand } from './secrets'

// Keeps keys out of the conversation. Claude cannot open or write secret files, cannot run a
// command that prints one, and a key that still shows up in a tool's output is masked before
// Claude reads it. env_list and env_set let Claude work with .env by key name, never by value.

type Args = Record<string, unknown>
type Output = { masked: unknown; count: number }

const OPENING_TOOLS = new Set(['Read', 'Grep'])
const WRITING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
// The result fields that carry what the tool printed or read, per BuiltinToolResults in claude-code.d.ts.
const OUTPUT_FIELDS: Record<string, readonly (readonly string[])[]> = {
  Bash: [['stdout'], ['stderr']],
  PowerShell: [['stdout'], ['stderr']],
  Read: [['file', 'content'], ['file', 'cells']],
  Grep: [['content']],
  WebFetch: [['result']],
}
const GUARDED_TOOLS = new Set([...OPENING_TOOLS, ...WRITING_TOOLS, ...SHELL_TOOLS, ...Object.keys(OUTPUT_FIELDS)])
const WITHHELD = '[secrets-guard could not check this output, so it is withheld]'
const CHECK_FAILED = { deny: 'secrets-guard could not check this call, so it was stopped. Nothing was run.' }
const MAX_SCANNED_FILES = 2000

const TOOLS = [
  {
    name: 'env_list',
    description:
      'List the keys a .env file sets, as names with the length of each value; never a character of a value. Also names keys the code reads that no .env file sets. Defaults to every .env file in the working folder.',
    inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'One .env file to list instead' } } },
  },
  {
    name: 'env_set',
    description: 'Set one key in a .env file (default .env in the working folder), replacing its line or adding it. The value is never echoed back.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Defaults to .env in the working folder' },
        name: { type: 'string', description: 'The variable name, for example STRIPE_SECRET_KEY' },
        value: { type: 'string', description: 'The value, on one line' },
      },
      required: ['name', 'value'],
    },
  },
]

let ready: Promise<boolean> | undefined

// Runs once, and again after a hot reload, which does not fire session.start. A failed
// registration is retried on the next event instead of blocking the hook.
function setup($: EngineInterface): Promise<boolean> {
  ready ??= Promise.all(TOOLS.map(tool => $.tool.register(tool))).then(
    () => true,
    () => {
      ready = undefined
      return false
    },
  )
  return ready
}

function toast($: EngineInterface, text: string): void {
  try {
    $.ui.toast(text)
  } catch {
    // A toast is a courtesy; the masked output stands on its own.
  }
}

function argsOf(e: unknown): Args {
  return e as Args
}

function shortPath(path: string): string {
  return path.split(/[\\/]+/).filter(Boolean).slice(-2).join('/')
}

function toFsPath(path: string, cwd: string): string {
  const gitBashDrive = /^[A-Za-z]:/.test(cwd) ? path.match(/^\/([A-Za-z])(\/.*)?$/) : null
  if (gitBashDrive) return `${(gitBashDrive[1] ?? '').toUpperCase()}:${gitBashDrive[2] ?? '/'}`
  if (/^[A-Za-z]:[\\/]|^[\\/]/.test(path)) return path
  return `${cwd.replace(/[\\/]+$/, '')}/${path}`
}

function fileDenial(path: string, verb: string, nothing: string): string {
  return `secrets-guard: ${shortPath(path)} holds secrets, so Claude does not ${verb} it. Call mcp__secrets-guard__env_list to see which keys it sets, or mcp__secrets-guard__env_set to set one. ${nothing}`
}

// Returns the deny text for a call that would read, write or print a secret, or null.
function refusalFor(tool: string, args: Args): string | null {
  const path = String(args.file_path ?? args.notebook_path ?? args.path ?? '')
  if (WRITING_TOOLS.has(tool) && isSecretFile(path)) return fileDenial(path, 'write', 'Nothing was written.')
  if (tool === 'Read' && isSecretFile(path)) return fileDenial(path, 'open', 'Nothing was read.')
  const grepTarget = [path, String(args.glob ?? '')].find(isSecretFile)
  if (tool === 'Grep' && grepTarget) return fileDenial(grepTarget, 'search', 'Nothing was read.')
  const reason = SHELL_TOOLS.has(tool) ? secretCommand(String(args.command ?? '')) : null
  return reason ? `secrets-guard stopped this: ${reason}. Nothing was run.` : null
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value)
  if (Array.isArray(value)) return value.map(item => mapStrings(item, change))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]))
  }
  return value
}

function mapAt(value: unknown, path: readonly string[], change: (inner: unknown) => unknown): unknown {
  const [key, ...rest] = path
  if (key === undefined) return change(value)
  if (!value || typeof value !== 'object' || !(key in value)) return value
  const record = value as Args
  return { ...record, [key]: mapAt(record[key], rest, change) }
}

function mapOutput(tool: string, result: unknown, change: (text: string) => string): unknown {
  const fields = OUTPUT_FIELDS[tool] ?? []
  return fields.reduce((current, path) => mapAt(current, path, inner => mapStrings(inner, change)), result)
}

function maskOutput(tool: string, ran: ToolCallResult): Output {
  let count = 0
  const mask = (text: string) => {
    const masked = maskKeys(text)
    count += masked.count
    return masked.text
  }
  const masked = ran.isError
    ? { isError: true, result: mapStrings(ran.result, mask), text: mask(ran.text ?? ''), context: ran.context }
    : { result: mapOutput(tool, ran.result, mask), context: ran.context }
  return { masked, count }
}

function maskResult($: EngineInterface, tool: string, ran: ToolCallResult): ToolCallResult {
  if (ran.deny !== undefined) return ran
  const { masked, count } = maskOutput(tool, ran)
  if (count === 0) return ran
  toast($, `secrets-guard masked ${count} key(s) in the output`)
  return masked as ToolCallResult
}

// Fails closed: when masking broke, Claude gets no output rather than unchecked output.
function withhold(tool: string, ran: ToolCallResult): ToolCallResult {
  if (ran.deny !== undefined) return ran
  if (ran.isError) return { isError: true, result: WITHHELD, text: WITHHELD, context: ran.context }
  return { result: mapOutput(tool, ran.result, () => WITHHELD), context: ran.context } as ToolCallResult
}

async function envFilesIn($: EngineInterface, cwd: string): Promise<string[]> {
  const entries = await $.fs.list(cwd)
  return entries
    .filter(entry => entry.kind === 'file' && entry.name.startsWith('.env') && isSecretFile(entry.name))
    .map(entry => `${cwd.replace(/[\\/]+$/, '')}/${entry.name}`)
    .sort()
}

async function keysReadByCode($: EngineInterface, root: string): Promise<string[]> {
  const names = new Set<string>()
  const folders = [root]
  let budget = MAX_SCANNED_FILES
  while (folders.length && budget > 0) {
    const folder = folders.shift() ?? root
    const entries = await $.fs.list(folder).catch(() => [])
    for (const entry of entries) {
      if (entry.kind === 'dir' && !SKIPPED_FOLDERS.has(entry.name)) folders.push(`${folder}/${entry.name}`)
    }
    const codeFiles = entries.filter(entry => entry.kind === 'file' && CODE_FILE.test(entry.name)).slice(0, budget)
    budget -= codeFiles.length
    const sources = await Promise.all(codeFiles.map(entry => $.fs.read(`${folder}/${entry.name}`).catch(() => '')))
    for (const source of sources) for (const name of readsIn(String(source))) names.add(name)
  }
  return [...names]
}

async function envListText($: EngineInterface, file: unknown): Promise<string> {
  const cwd = await $.session.cwd()
  const files = typeof file === 'string' && file ? [toFsPath(file, cwd)] : await envFilesIn($, cwd)
  const sections: string[] = []
  const setNames: string[] = []
  for (const path of files) {
    const text = await $.fs.read(path).catch(() => undefined)
    const keys = typeof text === 'string' ? listKeys(text) : []
    setNames.push(...keys.map(key => key.name))
    const body = typeof text !== 'string' ? ['not found'] : keys.length ? keys.map(describeKey) : ['no keys']
    sections.push([`${shortPath(path)}:`, ...body].join('\n'))
  }
  if (!files.length) sections.push(`No .env file in ${cwd}.`)
  const missing = missingKeys(await keysReadByCode($, cwd), setNames)
  if (missing.length) sections.push(`Read by the code but not set: ${missing.join(', ')}`)
  return sections.join('\n\n')
}

async function envSetText($: EngineInterface, args: Args): Promise<string> {
  const name = String(args.name ?? '')
  const value = typeof args.value === 'string' ? args.value : ''
  const invalid = invalidKeyReason(name, value)
  if (invalid) return invalid
  const cwd = await $.session.cwd()
  const path = toFsPath(typeof args.file === 'string' && args.file ? args.file : '.env', cwd)
  const current = (await $.fs.exists(path)) ? String(await $.fs.read(path)) : ''
  await $.fs.write(path, setKey(current, name, value))
  return `${name} is now set in ${shortPath(path)} (${value.length} chars).`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await setup($)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await setup($)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await setup($)
    const tool = String(e.tool)
    const refusal = refusalFor(tool, argsOf(e))
    if (refusal) return { deny: refusal }
    if (!(tool in OUTPUT_FIELDS)) return next(e)
    const ran = await next(e)
    try {
      return maskResult($, tool, ran)
    } catch {
      return withhold(tool, ran)
    }
  }).catch(async ($, e, next) => {
    const tool = String(e.tool)
    if (!next.called) return GUARDED_TOOLS.has(tool) ? CHECK_FAILED : next(e)
    return tool in OUTPUT_FIELDS ? withhold(tool, await next(e)) : next(e)
  })

  // RegExp matchers: the typed tool names only list the plugin's own tools after the first reload.
  on('tool.call', { tool: /^mcp__secrets-guard__env_list$/ }, async ($, e) => {
    await setup($)
    return { result: await envListText($, argsOf(e).file) }
  })

  on('tool.call', { tool: /^mcp__secrets-guard__env_set$/ }, async ($, e) => {
    await setup($)
    return { result: await envSetText($, argsOf(e)) }
  })
}
