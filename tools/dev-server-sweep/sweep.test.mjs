import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyStops, keepListFor, keepRecentLines, maskCommand, parseArgs, parseKeepFile, planSweep, rowsToLog } from './sweep.mjs';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();
const proc = (pid, ppid, name, cmd = '', created = hoursAgo(50)) => ({ pid, ppid, name, cmd, exe: '', session: 1, created });

const KEEP = parseKeepFile('8080\ntools\\docs\\server.js\n');
const TOOL_BASH = '"C:\\Program Files\\Git\\bin\\bash.exe" -c "source /c/Users/x/.claude/shell-snapshots/snapshot-bash-1.sh && eval \'npm run dev\'"';
const TERMINAL = [proc(1, 0, 'WindowsTerminal.exe', 'WindowsTerminal.exe'), proc(2, 1, 'powershell.exe', 'powershell.exe -NoExit -Command claude')];
const SESSION = proc(10, 2, 'claude.exe', 'claude.exe');

// `npm run dev` from the Bash tool: two shells, npm, `cmd /c vite`, vite (listening) and a child of vite.
function devTree(shellParent, started = hoursAgo(50)) {
  return [
    proc(20, shellParent, 'bash.exe', TOOL_BASH, started),
    proc(21, 20, 'bash.exe', TOOL_BASH, started),
    proc(30, 21, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\nodejs/node_modules/npm/bin/npm-cli.js" run dev', started),
    proc(31, 30, 'cmd.exe', 'C:\\Windows\\system32\\cmd.exe /d /s /c vite', started),
    proc(32, 31, 'node.exe', '"node" "D:\\site\\node_modules\\vite\\bin\\vite.js"', started),
    proc(33, 32, 'esbuild.exe', 'esbuild --service', started),
  ];
}

const plan = (processes, listening, sessionOf = () => null, idleHours = 4, runners = new Set()) =>
  planSweep({ processes, listening }, { keep: KEEP, sessionOf, now: NOW, idleHours, runners }).rows;
const activeFor = (hours) => () => ({ sessionId: 'abcdef12-session', name: 'site-work', cwd: 'D:\\site', lastActive: NOW - hours * 3600000 });

test('a server whose session has been idle past the limit is stopped with its whole launcher tree', () => {
  const [row] = plan([...TERMINAL, SESSION, ...devTree(10)], [{ pid: 32, address: '127.0.0.1', port: 4180 }], activeFor(5));
  assert.equal(row.decision, 'stop');
  assert.equal(row.rootPid, 30);
  assert.deepEqual(row.pids, [30, 31, 32, 33]);
  assert.match(row.reason, /idle 5 h/);
});

test('a server whose session was active within the limit is kept; --idle-hours moves the limit', () => {
  const processes = [...TERMINAL, SESSION, ...devTree(10)];
  const listening = [{ pid: 32, address: '127.0.0.1', port: 4180 }];
  assert.equal(plan(processes, listening, activeFor(1))[0].decision, 'keep');
  assert.equal(plan(processes, listening, activeFor(1), 0.5)[0].decision, 'stop');
});

test('an MCP or plugin server the session launched itself is kept; a shell without the tool mark is only reported', () => {
  const processes = [...TERMINAL, SESSION,
    proc(40, 10, 'bun.exe', 'bun run "D:/x/plugin/server.ts"'),
    proc(50, 10, 'powershell.exe', 'powershell.exe -NoProfile -File hook.ps1'),
    proc(51, 50, 'node.exe', 'node D:\\x\\app.js')];
  const rows = plan(processes, [{ pid: 40, address: '127.0.0.1', port: 5000 }, { pid: 51, address: '127.0.0.1', port: 5001 }], activeFor(30));
  assert.deepEqual(rows.map((r) => r.decision), ['keep', 'report']);
  assert.match(rows[0].reason, /MCP or plugin/);
});

test('a live headless run under a program named with --runner owns its servers; unnamed, its server is only reported', () => {
  const processes = [proc(3, 0, 'orchestrator.exe', 'orchestrator.exe daemon'), proc(11, 3, 'claude.exe', 'claude.exe -p --output-format stream-json'), ...devTree(11)];
  const listening = [{ pid: 32, address: '127.0.0.1', port: 4180 }];
  const [row] = plan(processes, listening, () => null, 4, new Set(['orchestrator.exe']));
  assert.equal(row.decision, 'keep');
  assert.match(row.reason, /headless run .* under orchestrator\.exe/);
  assert.equal(plan(processes, listening)[0].decision, 'report');
});

test('an orphan of an exited session is stopped once it has been up for the limit', () => {
  const listening = [{ pid: 32, address: '127.0.0.1', port: 4180 }];
  assert.equal(plan(devTree(999, hoursAgo(5)), listening)[0].decision, 'stop');
  assert.equal(plan(devTree(999, hoursAgo(2)), listening)[0].decision, 'keep');
});

test('a server no session started is only reported, and its report is logged once per day', () => {
  const processes = [...TERMINAL, proc(60, 2, 'node.exe', 'node server.js')];
  const [row] = plan(processes, [{ pid: 60, address: '127.0.0.1', port: 3000 }]);
  assert.equal(row.decision, 'report');
  assert.deepEqual(rowsToLog([row], { verbose: false, loggedToday: new Set() }), [row]);
  assert.deepEqual(rowsToLog([row], { verbose: false, loggedToday: new Set([row.key]) }), []);
});

test('the keep list wins by port, by command-line piece and by installed program folder, and carries no flag', () => {
  assert.deepEqual(parseKeepFile('# servers\n8080  # docs\n\ntools/docs/server.js\n'), { ports: new Set([8080]), marks: ['tools\\docs\\server.js'] });
  const processes = [...TERMINAL, SESSION, proc(20, 10, 'bash.exe', TOOL_BASH),
    proc(70, 20, 'node.exe', 'node D:\\tools\\docs\\server.js'),
    proc(71, 20, 'node.exe', 'node D:\\other\\server.js'),
    proc(72, 20, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\Vendor\\app.js"')];
  const rows = plan(processes, [
    { pid: 70, address: '0.0.0.0', port: 9000 },
    { pid: 71, address: '127.0.0.1', port: 8080 },
    { pid: 72, address: '127.0.0.1', port: 9100 },
  ], activeFor(30));
  assert.deepEqual(rows.map((r) => [r.decision, r.flags.length]), [['keep', 0], ['keep', 0], ['keep', 0]]);
  assert.deepEqual(rows.map((r) => r.reason), ['keep list: port 8080', 'keep list: "tools\\docs\\server.js"', 'runs from an installed program folder']);
});

test('--apply refuses to run without keep.txt; a dry run goes on with an empty list and says so', () => {
  assert.throws(() => keepListFor(null, { apply: true }), /keep\.txt is missing/);
  const { keep, note } = keepListFor(null, { apply: false });
  assert.deepEqual([keep.ports.size, keep.marks.length], [0, 0]);
  assert.match(note, /keep\.txt not found/);
  assert.deepEqual(keepListFor('8080\n', { apply: true }).keep.ports, new Set([8080]));
});

test('every server not on the keep list that binds every interface is flagged, whatever its decision', () => {
  const processes = [...TERMINAL, SESSION, ...devTree(10), proc(60, 2, 'python.exe', 'python -m http.server')];
  const rows = plan(processes, [
    { pid: 32, address: '0.0.0.0', port: 4180 },
    { pid: 60, address: '::', port: 8000 },
    { pid: 60, address: '127.0.0.1', port: 8001 },
  ], activeFor(1));
  assert.deepEqual(rows.map((r) => [r.decision, r.flags]), [
    ['keep', ['listens on every network interface']],
    ['report', ['listens on every network interface']],
  ]);
});

test('apply kills each due tree by its root once, then confirms the port is free', () => {
  const rows = [
    { key: 'a', rootPid: 30, ports: [4180], decision: 'stop' },
    { key: 'b', rootPid: 40, ports: [5000], decision: 'stop' },
    { key: 'c', rootPid: 50, ports: [6000], decision: 'report' },
  ];
  const killed = [];
  const io = {
    kill: (pid) => { killed.push(pid); if (pid === 40) throw new Error('process not found'); },
    listeningPorts: () => new Set([6000]),
  };
  const result = applyStops(rows, io);
  assert.deepEqual(killed, [30, 40]);
  assert.deepEqual(result.map((r) => r.result), ['stopped; port free', 'taskkill failed: process not found', undefined]);
  const untouched = { kill: () => assert.fail('nothing was due'), listeningPorts: () => assert.fail('nothing was due') };
  assert.deepEqual(applyStops([rows[2]], untouched), [rows[2]]);
});

test('options: a dry run is the default and wins over --apply; a bad or unknown option is refused', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply', '--dry-run']).apply, false);
  const options = parseArgs(['--apply', '--idle-hours', '6', '--runner', 'Orchestrator.exe', '--worktree-root', 'D:\\code']);
  assert.deepEqual([options.apply, options.idleHours, [...options.runners], options.worktreeRoots], [true, 6, ['orchestrator.exe'], ['D:\\code']]);
  assert.equal(parseArgs(['--idle-hours', '0']), null);
  assert.equal(parseArgs(['--runner', '--apply']), null);
  assert.equal(parseArgs(['--stop-everything']), null);
});

test('logged command lines are masked and cut; lines older than 30 days are dropped', () => {
  const secret = 'x'.repeat(40);
  assert.equal(maskCommand(`node app.js --token ${secret}`), 'node app.js --token <masked>');
  assert.equal(maskCommand('node a.js '.repeat(100)).length, 300);
  const lines = [{ time: '2026-10-01T10:00:00Z' }, { time: '2026-11-20T10:00:00Z' }];
  assert.deepEqual(keepRecentLines(lines, NOW), [lines[1]]);
});
