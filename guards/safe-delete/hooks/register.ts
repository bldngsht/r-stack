import type { EngineInterface, Register } from 'claude-code'

import {
  batchStamp, binDestinations, classify, holdingRoot, isAllBuildOutput, lastOpenReceipt, moveItems, parseReceipts, preview, purge,
  purgeText, resolvePlan, serializeReceipts, sweepIfDue, sweepToast, topLevel, undoBatch, undoText,
} from './core'
import type { Files, MoveOutcome, Plan, PurgeRequest, PurgeSettings, Receipt, Run, Tool } from './core'

// Claude never deletes a file for good. A delete Claude runs through the Bash or PowerShell tool
// (rm, unlink, rmdir, find -delete, git clean, Remove-Item and its aliases) is stopped; the
// targets move to <holding folder>\bin\<stamp>\, a receipt is written, and /undo-delete puts the
// last batch back. Once a day at session start, batches older than retentionDays are deleted for
// good, then the oldest until the folder is under holdingCapMb; /undo-delete purge does the same
// on demand and is the only way to delete inside the holding folder. Receipts older than
// receiptDays are dropped each time the receipts file is written.
// ONE EXCEPTION: a delete whose every path is proven compiler output (a cargo "target" folder or
// a path inside one) runs as typed and is gone for good; see "build output" in core.ts.
// Windows only: the moves run in Windows PowerShell. On any other system the mod lets every
// command through and says once per session that it is off.
// LIMIT: only the command Claude types is read. A delete inside a script or tool it runs
// (bash cleanup.sh, npm run clean, a Node or Python program), a delete through any other tool,
// and anything the user runs themselves are NOT caught.

type Paths = { isActive: boolean; home: string; bin: string; receipts: string; stamp: string; shell: string }
type Settings = PurgeSettings & { holdingFolder: string }

const PURGE_USAGE = 'Usage: /undo-delete purge all | cap | <batch folder name>'
const WINDOWS_ONLY = 'safe-delete works on Windows only, so it is off on this system and deletes run as usual.'
const GIT_CORE_SUFFIX = /[\\/]mingw64[\\/]libexec[\\/]git-core[\\/]?$/i

let ready: Promise<Paths> | undefined

function runner($: EngineInterface): Run {
  return async (argv, options) => {
    try {
      return await $.process.run(argv, { cwd: options?.cwd, stdin: options?.stdin, timeoutMs: 120000 })
    } catch (error) {
      return { exitCode: 1, stdout: '', stderr: `could not run ${argv[0]}: ${String(error)}` }
    }
  }
}

// find runs under Git Bash's own sh; Windows has its own unrelated find.exe on PATH.
async function locateShell($: EngineInterface): Promise<string> {
  const configured = await $.env.get('CLAUDE_CODE_GIT_BASH_PATH').catch(() => undefined)
  if (configured) return configured
  const git = await $.process.run(['git', '--exec-path']).catch(() => undefined)
  const execPath = git?.stdout.trim() ?? ''
  return GIT_CORE_SUFFIX.test(execPath) ? `${execPath.replace(GIT_CORE_SUFFIX, '')}\\bin\\sh.exe` : ''
}

async function loadPaths($: EngineInterface, holdingFolder: string): Promise<Paths> {
  const isActive = (await $.env.get('OS').catch(() => undefined)) === 'Windows_NT'
  const fromHome = await $.env.get('HOME').catch(() => undefined)
  const fromProfile = await $.env.get('USERPROFILE').catch(() => undefined)
  const home = (fromHome ?? fromProfile ?? '').replace(/\//g, '\\').replace(/^\\([a-zA-Z])\\/, '$1:\\')
  const root = holdingRoot(holdingFolder, home)
  await $.command
    .register({
      name: 'undo-delete',
      description: 'Put back the last batch safe-delete moved to its holding folder; "purge" deletes batches for good',
      argumentHint: 'purge all|cap|<batch>',
    })
    .catch(() => undefined)
  return {
    isActive,
    home,
    bin: `${root}\\bin`,
    receipts: `${root}\\receipts.jsonl`,
    stamp: `${root}\\last-sweep`,
    shell: isActive ? await locateShell($).catch(() => '') : '',
  }
}

// Runs once, and again lazily after a hot reload, which does not fire session.start.
function setup($: EngineInterface, settings: Settings): Promise<Paths> {
  ready ??= loadPaths($, settings.holdingFolder)
  return ready
}

async function readReceipts($: EngineInterface, file: string): Promise<Receipt[]> {
  const text = await $.fs.read(file).catch(() => '')
  try {
    return parseReceipts(typeof text === 'string' ? text : '')
  } catch {
    return []
  }
}

function toast($: EngineInterface, text: string): void {
  try {
    $.ui.toast(text)
  } catch {
    // A toast is a courtesy; the deny message already tells Claude what happened.
  }
}

function refusal(reason: string): { deny: string } {
  return { deny: `safe-delete stopped this: ${reason}. Run the delete as its own command, with plain paths. Nothing was deleted.` }
}

function movedMessage(outcome: MoveOutcome, receipts: string): string {
  const lines = [
    `safe-delete moved ${preview(outcome.moved.map(i => i.from))}`,
    `to the holding folder instead of deleting. Receipt: ${receipts}. The user can type /undo-delete to put them back. Treat the delete as done.`,
  ]
  const leftOver = [...outcome.taken.map(i => `${i.from} (name taken in the holding folder)`), ...outcome.failed.map(f => `${f.from} (${f.reason})`)]
  if (leftOver.length) lines.push(`Not moved and not deleted: ${leftOver.join(', ')}`)
  return lines.join('\n')
}

// Answers undefined when the delete should run as typed: it removes only proven build output.
async function divertDelete($: EngineInterface, command: string, tool: Tool, plan: Plan, paths: Paths, receiptDays: number): Promise<{ deny: string } | undefined> {
  if (plan.kind === 'refuse') return refusal(plan.reason)
  if (plan.kind === 'find' && !paths.shell) return refusal('Git Bash was not found, so find cannot be previewed')
  const cwd = await $.session.cwd()
  const run = runner($)
  const resolved = await resolvePlan(plan, cwd, paths.home, tool, paths.shell, run)
  if (resolved.error) return refusal(resolved.error)
  if (resolved.missing.length) return refusal(`${resolved.missing.join(', ')} not found from ${cwd}`)
  if (!resolved.paths.length) return { deny: 'safe-delete: the command matches nothing, so nothing was moved or deleted.' }

  const targets = topLevel(resolved.paths)
  // Only a plain list of paths is let through: find and git clean are previewed with a second
  // command, and what they delete could differ from what was checked.
  if (plan.kind === 'paths' && (await isAllBuildOutput(targets, run))) {
    toast($, `safe-delete: ${targets.length} build folder(s) deleted for good, not held.`)
    return undefined
  }

  const now = await $.clock.now()
  const items = binDestinations(targets, `${paths.bin}\\${batchStamp(now)}`)
  const outcome = await moveItems(items, run)
  if (!outcome.moved.length) return refusal(`nothing could be moved: ${outcome.failed.map(f => `${f.from} (${f.reason})`).join(', ')}`)

  const receipts = await readReceipts($, paths.receipts)
  receipts.push({ at: new Date(now).toISOString(), tool, command, items: outcome.moved })
  await $.fs.write(paths.receipts, serializeReceipts(receipts, now, receiptDays))
  toast($, `Moved ${outcome.moved.length} item(s) to the safe-delete bin. /undo-delete puts them back.`)
  return { deny: movedMessage(outcome, paths.receipts) }
}

function numberOr(value: unknown, fallback: number): number {
  const number = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(number) && number >= 0 ? number : fallback
}

function settingsFrom(options: Record<string, unknown>): Settings {
  return {
    retentionDays: numberOr(options.retentionDays, 8),
    holdingCapMb: numberOr(options.holdingCapMb, 2048),
    receiptDays: numberOr(options.receiptDays, 90),
    holdingFolder: typeof options.holdingFolder === 'string' ? options.holdingFolder : '',
  }
}

function files($: EngineInterface): Files {
  return {
    read: path => $.fs.read(path).then(text => (typeof text === 'string' ? text : ''), () => ''),
    write: (path, text) => $.fs.write(path, text),
  }
}

async function sweepAtStart($: EngineInterface, paths: Paths, settings: Settings): Promise<void> {
  const result = await sweepIfDue(paths, await $.clock.now(), settings, files($), runner($))
  const text = result && sweepToast(result, settings)
  if (text) toast($, text)
}

function purgeRequest(args: string): PurgeRequest | undefined {
  const [target, ...extra] = args.trim().split(/\s+/).slice(1)
  if (!target || extra.length) return undefined
  if (target === 'all' || target === 'cap') return { kind: target }
  return { kind: 'batch', name: target }
}

async function runPurge($: EngineInterface, args: string, paths: Paths, settings: Settings): Promise<{ text: string }> {
  const request = purgeRequest(args)
  if (!request) return { text: PURGE_USAGE }
  const result = await purge(paths, request, await $.clock.now(), settings, files($), runner($))
  const isUnknownBatch = request.kind === 'batch' && !result.purged.length && !result.failed.length
  return { text: isUnknownBatch ? `No batch named ${request.name} in the holding folder.` : purgeText(result) }
}

async function undoLastBatch($: EngineInterface, paths: Paths, receiptDays: number): Promise<{ text: string }> {
  const receipts = await readReceipts($, paths.receipts)
  const last = lastOpenReceipt(receipts)
  if (!last) return { text: 'Nothing to undo: every batch in the receipts is already back.' }
  const outcome = await undoBatch(last, runner($))
  last.undone = true
  await $.fs.write(paths.receipts, serializeReceipts(receipts, await $.clock.now(), receiptDays))
  return { text: undoText(last, outcome) }
}

const FAILED_CLOSED = { deny: 'safe-delete could not move the files, so the delete was stopped. Nothing was deleted.' }

// When the hook breaks, a delete fails closed and every other command goes on.
function letThrough(command: string, tool: Tool, hasCalledNext: boolean): boolean {
  return hasCalledNext || classify(command, tool).kind === 'none'
}

export const register: Register = (on, options) => {
  const settings = settingsFrom(options)

  on('session.start', async ($, e, next) => {
    const paths = await setup($, settings).catch(() => undefined)
    if (paths && !paths.isActive) toast($, WINDOWS_ONLY)
    // Not awaited: sizing the folder must never hold the first prompt.
    else if (paths) void sweepAtStart($, paths, settings).catch(() => undefined)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await setup($, settings).catch(() => undefined)
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const plan = classify(e.command, 'Bash')
    if (plan.kind === 'none') return next(e)
    const paths = await setup($, settings)
    return paths.isActive ? ((await divertDelete($, e.command, 'Bash', plan, paths, settings.receiptDays)) ?? next(e)) : next(e)
  }).catch(($, e, next) => (letThrough(e.command, 'Bash', next.called) ? next(e) : FAILED_CLOSED))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const plan = classify(e.command, 'PowerShell')
    if (plan.kind === 'none') return next(e)
    const paths = await setup($, settings)
    return paths.isActive ? ((await divertDelete($, e.command, 'PowerShell', plan, paths, settings.receiptDays)) ?? next(e)) : next(e)
  }).catch(($, e, next) => (letThrough(e.command, 'PowerShell', next.called) ? next(e) : FAILED_CLOSED))

  on('command.run', { command: 'undo-delete' }, async ($, e) => {
    const paths = await setup($, settings)
    if (!paths.isActive) return { text: WINDOWS_ONLY }
    if (e.args.trim().split(/\s+/)[0] !== 'purge') return undoLastBatch($, paths, settings.receiptDays)
    return runPurge($, e.args, paths, settings).catch(error => ({ text: `safe-delete could not purge: ${String(error)}` }))
  })
}
