import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { batchStamp, classify, decodeBase64, encodeBase64, holdingRoot, isAllBuildOutput, parseReceipts, purge, purgeText, serializeReceipts, sweepIfDue, toWindowsPath, topLevel, undoBatch } from './core'
import type { Files, Run } from './core'

const CWD = 'D:\\work'
const HOME = 'C:\\Users\\alex'
const argsOf = (command: string, tool: 'Bash' | 'PowerShell') => {
  const plan = classify(command, tool)
  return plan.kind === 'paths' ? plan.args.map(a => a.text) : plan.kind
}

test('catches each Bash delete form, honoring quotes and --', () => {
  expect(argsOf('rm notes.txt', 'Bash')).toEqual(['notes.txt'])
  expect(argsOf('rm -rf -- "my folder" -odd', 'Bash')).toEqual(['my folder', '-odd'])
  expect(argsOf('unlink a.txt', 'Bash')).toEqual(['a.txt'])
  expect(argsOf('rmdir old', 'Bash')).toEqual(['old'])
  expect(argsOf('/usr/bin/rm -f x.log', 'Bash')).toEqual(['x.log'])
  for (const prefix of ['sudo', 'command', 'nice', 'env FOO=1']) expect(argsOf(`${prefix} rm -r build`, 'Bash')).toEqual(['build'])
  expect(argsOf('rm -f x.log 2>/dev/null', 'Bash')).toEqual(['x.log'])
  expect(classify("find . -name '*.log' -delete", 'Bash')).toEqual({ kind: 'find', command: "find . -name '*.log' -print0" })
  expect(classify('git clean -fdx', 'Bash')).toEqual({ kind: 'git-clean', argv: ['git', 'clean', '-n', '-dx'] })
})

test('catches each PowerShell delete form, dropping flags', () => {
  expect(argsOf('Remove-Item -Recurse -Force build', 'PowerShell')).toEqual(['build'])
  expect(argsOf("Remove-Item -Path 'a b.txt', c.txt -Force", 'PowerShell')).toEqual(['a b.txt', 'c.txt'])
  expect(argsOf('Remove-Item -LiteralPath x[1].txt -ErrorAction SilentlyContinue', 'PowerShell')).toEqual(['x[1].txt'])
  for (const head of ['ri', 'rm', 'del', 'erase', 'rd', 'rmdir']) expect(argsOf(`${head} old`, 'PowerShell')).toEqual(['old'])
  expect(classify('git clean -f', 'PowerShell').kind).toBe('git-clean')
  expect(classify('Remove-Item * -Exclude keep.txt', 'PowerShell').kind).toBe('refuse')
})

test('a delete joined to another command is refused', () => {
  for (const c of ['cd out && rm -rf build', 'rm a; rm b', 'ls | xargs rm', 'rm $(cat list)', 'rm `cat list`', 'ls\nrm x']) {
    expect(classify(c, 'Bash').kind).toBe('refuse')
  }
  for (const c of ['cd out; Remove-Item build', 'Get-ChildItem | Remove-Item', 'Remove-Item $(Get-Item x)']) {
    expect(classify(c, 'PowerShell').kind).toBe('refuse')
  }
})

test('a delete inside a script or another program is not caught', () => {
  for (const c of ['bash cleanup.sh', './scripts/reset.sh', 'npm run clean', 'cmd /c del x.txt', 'powershell -Command "Remove-Item x.txt"']) {
    expect(classify(c, 'Bash').kind).toBe('none')
  }
  for (const c of ["[IO.File]::Delete('x.txt')", 'cmd /c rd /s /q build']) expect(classify(c, 'PowerShell').kind).toBe('none')
})

test('text that only mentions a delete passes', () => {
  expect(classify('echo "rm -rf is risky" && ls', 'Bash').kind).toBe('none')
  expect(classify("cat > notes.md <<'EOF'\nrm -rf build\nEOF", 'Bash').kind).toBe('none')
  expect(classify("Write-Output 'Remove-Item x'; Get-Date", 'PowerShell').kind).toBe('none')
  expect(classify('grep -r rmdir .', 'Bash').kind).toBe('none')
})

test('Git Bash, forward-slash, ~ and relative paths become Windows paths', () => {
  expect(toWindowsPath('/c/Users/alex/a.txt', CWD, HOME, 'Bash')).toBe('C:\\Users\\alex\\a.txt')
  expect(toWindowsPath('/d/work/b', CWD, HOME, 'Bash')).toBe('D:\\work\\b')
  expect(toWindowsPath('C:/x/y', CWD, HOME, 'Bash')).toBe('C:\\x\\y')
  expect(toWindowsPath('~', CWD, HOME, 'Bash')).toBe('C:\\Users\\alex')
  expect(toWindowsPath('~/notes.md', CWD, HOME, 'PowerShell')).toBe('C:\\Users\\alex\\notes.md')
  expect(toWindowsPath('./sub/c.txt', CWD, HOME, 'Bash')).toBe('D:\\work\\sub\\c.txt')
  expect(toWindowsPath('/tmp/x', CWD, HOME, 'Bash')).toBe(undefined)
})

test('the holding folder defaults under the home folder and takes absolute, ~ and relative settings', () => {
  expect(holdingRoot('', HOME)).toBe('C:\\Users\\alex\\.claude\\safe-delete')
  expect(holdingRoot('  ', HOME)).toBe('C:\\Users\\alex\\.claude\\safe-delete')
  expect(holdingRoot('E:/held/', HOME)).toBe('E:\\held')
  expect(holdingRoot('~\\trash', HOME)).toBe('C:\\Users\\alex\\trash')
  expect(holdingRoot('trash', HOME)).toBe('C:\\Users\\alex\\trash')
})

test('only top-level paths are kept', () => {
  expect(topLevel(['D:\\w\\dir', 'D:\\w\\dir\\a.txt', 'D:\\W\\DIR\\b', 'D:\\w\\dir2'])).toEqual(['D:\\w\\dir', 'D:\\w\\dir2'])
})

// A fake disk: the set of paths that exist, answering the PowerShell scripts by their stdin.
// `buildOutput` holds the paths the build-output check would prove on a real disk.
function fakeDisk(paths: string[], buildOutput: string[] = []) {
  const disk = new Set(paths)
  const run: Run = async (_argv, options) => {
    const lines = (options?.stdin ?? '').split('\n').filter(Boolean)
    const out = lines.flatMap((line, i) => {
      const [first = '', second = ''] = line.split(' ')
      if (first === 'G' || first === 'L') return disk.has(decodeBase64(second)) ? [`${i} ${second}`] : []
      if (first === 'B') return [`${i} ${buildOutput.includes(decodeBase64(second)) ? 'build' : 'other'}`]
      const [from, to] = [decodeBase64(first), decodeBase64(second)]
      if (disk.has(to)) return [`${i} taken`]
      disk.delete(from)
      disk.add(to)
      return [`${i} ok`]
    })
    return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
  }
  return { disk, run }
}

test('undo puts items back and skips an occupied original path', async () => {
  const { disk, run } = fakeDisk(['C:\\bin\\1\\a.txt', 'C:\\bin\\1\\b.txt', 'D:\\work\\b.txt'])
  const items = [{ from: 'D:\\work\\a.txt', to: 'C:\\bin\\1\\a.txt' }, { from: 'D:\\work\\b.txt', to: 'C:\\bin\\1\\b.txt' }]
  const outcome = await undoBatch({ at: 'now', tool: 'Bash', command: 'rm a.txt b.txt', items }, run)
  expect(outcome.moved.map(i => i.from)).toEqual(['D:\\work\\a.txt'])
  expect(outcome.taken.map(i => i.from)).toEqual(['D:\\work\\b.txt'])
  expect(disk.has('D:\\work\\a.txt') && disk.has('C:\\bin\\1\\b.txt')).toBe(true)
})

// Stands in for the engine beneath the mod on a Windows machine whose disk is `run`'s fake.
function engineOnWindows(on: On, run: Run) {
  let receipts = ''
  mock.clock(on, { now: Date.parse('2026-10-08T18:15:25.539Z') })
  mock.env(on, { HOME, OS: 'Windows_NT' })
  on('session.cwd', async () => ({ value: CWD }))
  on('command.register', async () => ({ value: { command: 'undo-delete' } }))
  on('ui.toast', async () => ({ value: undefined }))
  on('fs.read', async () => ({ value: receipts }))
  on('fs.write', async (_$, e) => {
    receipts = e.text
    return { value: undefined }
  })
  on('process.run', async (_$, e) => ({ value: { ...(await run([...e.argv], e.init)), isStdoutTruncated: false, isStderrTruncated: false } }))
  return { receipts: () => receipts }
}

test('the Bash hook moves the file and denies with "safe-delete moved"', async ($, on) => {
  const { disk, run } = fakeDisk([`${CWD}\\old.md`])
  const engine = engineOnWindows(on, run)

  const r = await $.tool.call({ tool: 'Bash', command: 'rm old.md' })
  expect(String(r.deny)).toContain('safe-delete moved 1 item(s)')
  expect(String(r.deny)).toContain(`${CWD}\\old.md`)
  expect(disk.has('C:\\Users\\alex\\.claude\\safe-delete\\bin\\2026-10-08T18-15-25-539Z\\old.md')).toBe(true)
  expect(JSON.parse(engine.receipts().trim()).items[0].from).toBe(`${CWD}\\old.md`)
})

test('a delete of proven build output runs as typed, and a mixed one is held whole', async () => {
  const target = 'D:\\work\\app\\target'
  const { run } = fakeDisk([], [target])
  expect(await isAllBuildOutput([target], run)).toBe(true)
  expect(await isAllBuildOutput([target, 'D:\\work\\notes.md'], run)).toBe(false)
  expect(await isAllBuildOutput([], run)).toBe(false)
  const broken: Run = async () => ({ exitCode: 1, stdout: '', stderr: 'no powershell' })
  expect(await isAllBuildOutput([target], broken)).toBe(false)
})

test('the Bash hook lets a build folder be deleted and moves nothing', async ($, on) => {
  const { disk, run } = fakeDisk([`${CWD}\\target`], [`${CWD}\\target`])
  const engine = engineOnWindows(on, run)
  let ranAsTyped = false
  on('tool.call', async () => {
    ranAsTyped = true
    return { result: 'deleted' }
  })

  const r = await $.tool.call({ tool: 'Bash', command: 'rm -rf target' })
  expect(r.deny).toBe(undefined)
  expect(ranAsTyped).toBe(true)
  expect(disk.has(`${CWD}\\target`)).toBe(true) // the hook moved nothing; the command itself deletes
  expect(engine.receipts()).toBe('')
})

test('a configured holding folder receives the batch and is named in the message', { options: { holdingFolder: 'E:\\held' } }, async ($, on) => {
  const { disk, run } = fakeDisk([`${CWD}\\old.md`])
  engineOnWindows(on, run)

  const r = await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item old.md' })
  expect(disk.has('E:\\held\\bin\\2026-10-08T18-15-25-539Z\\old.md')).toBe(true)
  expect(String(r.deny)).toContain('Receipt: E:\\held\\receipts.jsonl')
})

test('off Windows a delete goes through untouched and nothing is moved', async ($, on) => {
  let ranProcess = false
  let reachedEngine = false
  mock.env(on, { HOME: '/home/alex' })
  on('command.register', async () => ({ value: { command: 'undo-delete' } }))
  on('process.run', async () => {
    ranProcess = true
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', () => {
    reachedEngine = true
    return { result: {} }
  })

  const r = await $.tool.call({ tool: 'Bash', command: 'rm old.md' })
  expect(r.deny).toBe(undefined)
  expect(reachedEngine).toBe(true)
  expect(ranProcess).toBe(false)
})

// A fake holding folder: batch name to size in MB, plus files by path, answering the holding
// script's list, delete and replace lines.
const HOLD = { bin: 'C:\\sd\\bin', receipts: 'C:\\sd\\receipts.jsonl', stamp: 'C:\\sd\\last-sweep' }
const SETTINGS = { retentionDays: 14, holdingCapMb: 2048, receiptDays: 90 }
const NOW = Date.parse('2026-10-11T12:00:00.000Z')
const MB = 1_048_576
const batchAt = (iso: string) => batchStamp(Date.parse(iso))
const OLD = batchAt('2026-09-20T10:00:00.000Z')
const RECENT = batchAt('2026-10-05T10:00:00.000Z')
const NEWEST = batchAt('2026-10-11T11:00:00.000Z')

function fakeHolding(sizesMb: Record<string, number>, receiptAts: string[] = []) {
  const batches = new Map(Object.entries(sizesMb))
  const receipts = receiptAts.map(at => JSON.stringify({ at, tool: 'Bash', command: 'rm x', items: [] })).join('\n')
  const store = new Map([[HOLD.receipts, receipts ? `${receipts}\n` : '']])
  let listCalls = 0
  const run: Run = async (_argv, options) => {
    const out = (options?.stdin ?? '').split('\n').filter(Boolean).flatMap((line, i) => {
      const [verb, a = '', b = ''] = line.split(' ')
      if (verb === 'list') listCalls++
      if (verb === 'list') return [...[...batches].map(([name, mb]) => `${i} dir ${encodeBase64(name)} ${mb * MB}`), `${i} ok`]
      if (verb === 'delete') batches.delete(decodeBase64(a).split('\\').pop()!)
      if (verb === 'replace') store.set(decodeBase64(b), store.get(decodeBase64(a)) ?? '')
      return [`${i} ok`]
    })
    return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
  }
  const files: Files = { read: async path => store.get(path) ?? '', write: async (path, text) => void store.set(path, text) }
  const receiptLines = () => (store.get(HOLD.receipts) ?? '').trim().split('\n').map(l => JSON.parse(l))
  return { batches, run, files, receiptLines, listCalls: () => listCalls }
}

test('a batch older than retention is purged and its receipt gains purgedAt', async () => {
  const h = fakeHolding({ [OLD]: 5, [NEWEST]: 1 }, ['2026-09-20T10:00:00.000Z', '2026-10-11T11:00:00.000Z'])
  const result = await purge(HOLD, { kind: 'all' }, NOW, SETTINGS, h.files, h.run)
  expect(result.purged.map(b => b.name)).toEqual([OLD])
  expect([...h.batches.keys()]).toEqual([NEWEST])
  expect(h.receiptLines().map(r => r.purgedAt)).toEqual(['2026-10-11T12:00:00.000Z', undefined])
})

test('a receipt older than receiptDays is dropped on the next write, a younger one and its purgedAt stay', async () => {
  const h = fakeHolding({ [OLD]: 5, [NEWEST]: 1 }, ['2026-06-01T10:00:00.000Z', '2026-09-20T10:00:00.000Z', 'unparsable', '2026-10-11T11:00:00.000Z'])
  await purge(HOLD, { kind: 'all' }, NOW, SETTINGS, h.files, h.run)
  expect(h.receiptLines().map(r => r.at)).toEqual(['2026-09-20T10:00:00.000Z', 'unparsable', '2026-10-11T11:00:00.000Z'])
  const rewritten = parseReceipts(serializeReceipts(h.receiptLines(), NOW + 86_400_000, SETTINGS.receiptDays))
  expect(rewritten.map(r => r.purgedAt)).toEqual(['2026-10-11T12:00:00.000Z', undefined, undefined])
})

test('a batch inside retention stays, and so does an old newest batch', async () => {
  const inside = fakeHolding({ [RECENT]: 5, [NEWEST]: 1 })
  expect((await purge(HOLD, { kind: 'all' }, NOW, SETTINGS, inside.files, inside.run)).purged).toEqual([])
  const onlyOld = fakeHolding({ [OLD]: 5 })
  expect((await purge(HOLD, { kind: 'all' }, NOW, SETTINGS, onlyOld.files, onlyOld.run)).purged).toEqual([])
})

test('the cap rule removes the oldest batches first until the folder is under the cap', async () => {
  const older = batchAt('2026-10-04T10:00:00.000Z')
  const h = fakeHolding({ [older]: 1000, [RECENT]: 1000, [batchAt('2026-10-06T10:00:00.000Z')]: 1000, [NEWEST]: 100 })
  const result = await purge(HOLD, { kind: 'cap' }, NOW, SETTINGS, h.files, h.run)
  expect(result.purged.map(b => b.name)).toEqual([older, RECENT])
  expect(h.batches.size).toBe(2)
})

test('purging a named batch removes that one and leaves the rest', async () => {
  const h = fakeHolding({ [OLD]: 5, [RECENT]: 5, [NEWEST]: 5 })
  const result = await purge(HOLD, { kind: 'batch', name: NEWEST }, NOW, SETTINGS, h.files, h.run)
  expect(result.purged.map(b => b.name)).toEqual([NEWEST])
  expect([...h.batches.keys()]).toEqual([OLD, RECENT])
})

test('a large purge names only its ten largest batches', () => {
  const purged = Array.from({ length: 12 }, (_, i) => ({ name: `batch-${i}`, time: i, bytes: (i + 1) * 1_048_576 }))
  const lines = purgeText({ purged, failed: [] }).split('\n')
  expect(lines[0]).toBe('Purged 12 batch(es), 78 MB. Largest 10:')
  expect(lines[1]).toBe('  batch-11 (12 MB)')
  expect(lines.length).toBe(12)
  expect(lines[11]).toBe('  and 2 smaller batch(es)')
})

test('the sweep runs at most once a day', async () => {
  const h = fakeHolding({ [OLD]: 5, [NEWEST]: 1 })
  expect((await sweepIfDue(HOLD, NOW, SETTINGS, h.files, h.run))?.purged.length).toBe(1)
  expect(await sweepIfDue(HOLD, NOW + 23 * 3_600_000, SETTINGS, h.files, h.run)).toBe(undefined)
  expect(h.listCalls()).toBe(1)
  expect(await sweepIfDue(HOLD, NOW + 24 * 3_600_000, SETTINGS, h.files, h.run)).not.toBe(undefined)
  expect(h.listCalls()).toBe(2)
})
