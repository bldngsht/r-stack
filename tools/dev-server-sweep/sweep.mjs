// dev-server-sweep: stops dev servers that a Claude Code session started with a tool call and then left running.
//   node sweep.mjs                dry run (same as --dry-run): prints what it would stop and why, stops nothing, writes no log
//   node sweep.mjs --apply        stops the process tree of every server that is due, checks its port is free, logs the run
//   --dry-run                     never stop anything; wins over --apply when both are given
//   --idle-hours N                the idle limit in hours (default DEFAULT_IDLE_HOURS)
//   --runner NAME                 a program (such as orchestrator.exe) that starts headless claude.exe runs; a server under
//                                 a live run of it is kept. Repeat for several programs
//   --verbose                     also prints the servers it keeps, and the worktrees it keeps
//   --worktree-root DIR           look for stale git worktrees under DIR (repeatable; worktree-roots.txt also adds roots)
//   --worktree-days N             a worktree must be quiet this many days before it can go (default DEFAULT_WORKTREE_DAYS)
//   --no-worktrees                skips the stale worktree pass (worktrees.mjs)
// One hidden PowerShell snapshot per run (snapshot.ps1), then pure decisions. Plain node, no dependencies.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WORKTREE_DAYS, countWorktrees, renderWorktrees, runWorktreePass, worktreeKeysLoggedOn, worktreeLogRecord, worktreeRowsToLog,
} from './worktrees.mjs';

export const DEFAULT_IDLE_HOURS = 4;
const LOG_KEEP_DAYS = 30;
const LOG_COMMAND_CHARS = 300;
const SCREEN_COMMAND_CHARS = 140;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEEP_FILE = path.join(HERE, 'keep.txt');
const SNAPSHOT_SCRIPT = path.join(HERE, 'snapshot.ps1');
const LOG_FILE = path.join(HERE, 'log', 'sweep.jsonl');
// Claude Code keeps its sessions and transcripts here; CLAUDE_CONFIG_DIR moves the folder.
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_HOME, 'sessions');
const PROJECTS_DIR = path.join(CLAUDE_HOME, 'projects');

const DEV_RUNTIMES = new Set(['node.exe', 'bun.exe', 'deno.exe', 'python.exe', 'pythonw.exe']);
const SHELLS = new Set(['bash.exe', 'sh.exe', 'powershell.exe', 'pwsh.exe']);
// npm and npx run as node.exe with npm-cli.js or npx-cli.js; the other launchers are matched by name.
const LAUNCHER = /npm-cli\.js|npx-cli\.js|\bpnpm\b|\byarn\b|(^|[\\\s"])(npm|npx)(\.cmd)?("|\s|$)|\bnext(\.cmd)?"?\s+(dev|start)\b|\bvite\b/i;
// `cmd /c <script>` is how npm runs a package script; a cmd.exe without /c is someone's open terminal.
const CMD_RUNS_ONE_COMMAND = /(^|\s)\/c(\s|$)/i;
// Claude Code's Bash tool sources a shell snapshot first; its PowerShell tool passes an encoded command.
const BASH_TOOL_MARK = '.claude\\shell-snapshots\\';
const POWERSHELL_TOOL_MARK = /-encodedcommand\b/i;
const INSTALLED_FOLDERS = ['c:\\program files', 'c:\\windows\\', '\\appdata\\local\\programs\\'];
const EVERY_INTERFACE = new Set(['0.0.0.0', '::']);
const EVERY_INTERFACE_FLAG = 'listens on every network interface';
const TOKEN = /[A-Za-z0-9_-]{32,}/g;

// ---------- pure helpers ----------

// Lower case with forward slashes turned back, so `tools/docs/` and `tools\docs\` match the same entry.
const normal = (text) => String(text ?? '').replace(/\//g, '\\').toLowerCase();
const nameOf = (proc) => proc.name.toLowerCase();
// WMI start times carry seven fraction digits, more than Date.parse accepts.
const toMs = (stamp) => Date.parse(String(stamp).replace(/(\.\d{3})\d+/, '$1'));
const hoursSince = (ms, now) => (now - ms) / 3600000;
const oneDecimal = (hours) => Math.round(hours * 10) / 10;

const pad = (n) => String(n).padStart(2, '0');
// The machine's own time zone, so log lines read like the clock on the screen.
export function localStamp(date) {
  const offset = -date.getTimezoneOffset();
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${offset >= 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function parseKeepFile(text) {
  const ports = new Set();
  const marks = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    if (/^\d+$/.test(line)) ports.add(Number(line));
    else marks.push(normal(line));
  }
  return { ports, marks };
}

// A run that may stop servers never goes without the keep list: a missing file would leave the servers that must
// live unprotected. A dry run stops nothing, so it goes on with an empty list and says so.
export function keepListFor(text, { apply }) {
  if (text != null) return { keep: parseKeepFile(text), note: null };
  if (apply) throw new Error('keep.txt is missing: copy keep.example.txt to keep.txt and edit it; --apply refuses to run without it');
  return { keep: parseKeepFile(''), note: 'keep.txt not found: this dry run uses an empty keep list' };
}

// A recorded parent that started after its child is a reused process id, not the real parent.
function isRealParent(parent, child) {
  return !(parent.created && child.created && toMs(parent.created) > toMs(child.created));
}

function ancestorsOf(proc, byPid) {
  const chain = [];
  const seen = new Set([proc.pid]);
  let child = proc;
  let parent = byPid.get(proc.ppid);
  while (parent && !seen.has(parent.pid) && isRealParent(parent, child)) {
    chain.push(parent);
    seen.add(parent.pid);
    child = parent;
    parent = byPid.get(parent.ppid);
  }
  return chain;
}

function descendantsOf(root, processes) {
  const found = [root];
  for (let i = 0; i < found.length; i += 1) {
    const parent = found[i];
    for (const child of processes) {
      if (child.ppid === parent.pid && !found.includes(child) && isRealParent(parent, child)) found.push(child);
    }
  }
  return found;
}

// The processes between a shell and the server it runs: the runtimes, npm's `cmd /c` and the named launchers.
function isLauncherStep(proc) {
  const name = nameOf(proc);
  if (SHELLS.has(name) || name === 'claude.exe') return false;
  if (DEV_RUNTIMES.has(name)) return true;
  if (name === 'cmd.exe') return CMD_RUNS_ONE_COMMAND.test(proc.cmd);
  return LAUNCHER.test(normal(proc.cmd));
}

const isBashToolShell = (proc) => ['bash.exe', 'sh.exe'].includes(nameOf(proc)) && normal(proc.cmd).includes(BASH_TOOL_MARK);
const isPowerShellToolShell = (proc) => ['powershell.exe', 'pwsh.exe'].includes(nameOf(proc)) && POWERSHELL_TOOL_MARK.test(proc.cmd);
const isToolShell = (proc) => isBashToolShell(proc) || isPowerShellToolShell(proc);

// A headless run is a claude.exe somewhere under one of the programs named with --runner.
function runnerAbove(claude, byPid, runners) {
  if (!runners.size) return null;
  return ancestorsOf(claude, byPid).find((a) => runners.has(nameOf(a))) ?? null;
}

// Groups every listening socket of a dev runtime with the launcher tree above it, so one stop takes the whole tree.
export function findServers(snapshot) {
  const { processes } = snapshot;
  const byPid = new Map(processes.map((proc) => [proc.pid, proc]));
  const servers = new Map();
  const others = new Map();
  for (const socket of snapshot.listening) {
    const listener = byPid.get(socket.pid);
    if (!listener || listener.session === 0) continue; // Windows services run in session 0
    const ancestors = ancestorsOf(listener, byPid);
    const firstOutside = ancestors.findIndex((a) => !isLauncherStep(a));
    const chain = [listener, ...(firstOutside < 0 ? ancestors : ancestors.slice(0, firstOutside))];
    const isDev = !SHELLS.has(nameOf(listener)) && nameOf(listener) !== 'claude.exe'
      && (DEV_RUNTIMES.has(nameOf(listener)) || chain.some((p) => LAUNCHER.test(normal(p.cmd))));
    if (!isDev) {
      others.set(listener.name, (others.get(listener.name) ?? new Set()).add(listener.pid));
      continue;
    }
    const root = chain.at(-1);
    const key = `${root.pid}@${root.created}`;
    if (!servers.has(key)) {
      servers.set(key, { key, root, listener, chain, above: ancestors.slice(chain.length - 1), ports: [], bind: [] });
    }
    const server = servers.get(key);
    if (!server.ports.includes(socket.port)) server.ports.push(socket.port);
    if (!server.bind.includes(socket.address)) server.bind.push(socket.address);
  }
  return {
    servers: [...servers.values()],
    others: [...others].map(([name, pids]) => ({ name, count: pids.size })),
    byPid,
  };
}

// Installed apps are kept by where their program lives; for a runtime that is the script, not node.exe itself.
function runsFromInstalledFolder(proc) {
  const where = DEV_RUNTIMES.has(nameOf(proc)) ? normal(proc.cmd).replace(/^\s*("[^"]*"|\S+)/, '') : normal(proc.exe || proc.cmd);
  return INSTALLED_FOLDERS.some((folder) => where.includes(folder));
}

function keepListReason(server, keep) {
  const port = server.ports.find((p) => keep.ports.has(p));
  if (port) return `keep list: port ${port}`;
  const mark = keep.marks.find((m) => server.chain.some((p) => normal(p.cmd).includes(m) || normal(p.exe).includes(m)));
  if (mark) return `keep list: "${mark}"`;
  if (runsFromInstalledFolder(server.listener)) return 'runs from an installed program folder';
  return null;
}

function describeEnd(server, byPid) {
  const last = server.above.at(-1) ?? server.root;
  return byPid.has(last.ppid) ? `${byPid.get(last.ppid).name} ${last.ppid}` : `a parent that has exited (pid ${last.ppid})`;
}

// Who started the server: the nearest claude.exe above it, and which of its children leads down to it.
function ownerOf(server, byPid, sessionOf, runners) {
  const at = server.above.findIndex((p) => nameOf(p) === 'claude.exe');
  if (at < 0) {
    if (server.above.some(isBashToolShell)) return { kind: 'orphan' };
    return { kind: 'unknown', end: describeEnd(server, byPid) };
  }
  const claude = server.above[at];
  const runner = runnerAbove(claude, byPid, runners);
  if (runner) return { kind: 'runner', claudePid: claude.pid, runner: runner.name };
  const top = at === 0 ? server.root : server.above[at - 1];
  if (!isToolShell(top)) return { kind: SHELLS.has(nameOf(top)) ? 'doubtful' : 'session-server', claudePid: claude.pid, top };
  const session = sessionOf(claude.pid);
  return session ? { kind: 'session', claudePid: claude.pid, ...session } : { kind: 'unregistered', claudePid: claude.pid };
}

const sessionLabel = (owner) => `${owner.name ? `"${owner.name}" ` : ''}${String(owner.sessionId).slice(0, 8)}`;

function decide(server, owner, { now, idleHours }) {
  switch (owner.kind) {
    case 'keep-list': return { decision: 'keep', reason: owner.reason };
    case 'runner': return { decision: 'keep', reason: `a live headless run (claude.exe ${owner.claudePid} under ${owner.runner}) owns it` };
    case 'session-server':
      return { decision: 'keep', reason: `claude.exe ${owner.claudePid} launched it directly (${owner.top.name}), so it is an MCP or plugin server of the session, not a tool call` };
    case 'doubtful':
      return { decision: 'report', reason: `started by a ${owner.top.name} under claude.exe ${owner.claudePid} that does not carry the tool-shell mark; cannot tell a tool call from a plugin` };
    case 'unregistered':
      return { decision: 'report', reason: `started by a tool call of claude.exe ${owner.claudePid}, which has no session record to read its idle time from` };
    case 'session': {
      if (owner.lastActive == null) return { decision: 'report', reason: `its session ${sessionLabel(owner)} has no activity time` };
      const idle = hoursSince(owner.lastActive, now);
      if (idle < idleHours) return { decision: 'keep', reason: `its session ${sessionLabel(owner)} was active ${oneDecimal(idle)} h ago` };
      return { decision: 'stop', reason: `its session ${sessionLabel(owner)} has been idle ${oneDecimal(idle)} h (limit ${idleHours} h)` };
    }
    case 'orphan': {
      const up = hoursSince(toMs(server.root.created), now);
      const what = 'started by a Claude Code Bash tool shell whose session has exited';
      if (up < idleHours) return { decision: 'keep', reason: `${what}; up ${oneDecimal(up)} h, under the ${idleHours} h limit` };
      return { decision: 'stop', reason: `${what}; up ${oneDecimal(up)} h (limit ${idleHours} h)` };
    }
    default:
      return { decision: 'report', reason: `no Claude Code session above it; its tree ends at ${owner.end}` };
  }
}

export function planSweep(snapshot, { keep, sessionOf, now, idleHours = DEFAULT_IDLE_HOURS, runners = new Set() }) {
  const { servers, others, byPid } = findServers(snapshot);
  const rows = servers.map((server) => {
    const keepReason = keepListReason(server, keep);
    const owner = keepReason ? { kind: 'keep-list', reason: keepReason } : ownerOf(server, byPid, sessionOf, runners);
    const { decision, reason } = decide(server, owner, { now, idleHours });
    const everyInterface = server.bind.some((address) => EVERY_INTERFACE.has(address));
    return {
      key: server.key,
      rootPid: server.root.pid,
      pids: descendantsOf(server.root, snapshot.processes).map((p) => p.pid),
      ports: server.ports.sort((a, b) => a - b),
      bind: server.bind,
      cmd: server.listener.cmd,
      started: server.root.created,
      owner,
      decision,
      reason,
      flags: !keepReason && everyInterface ? [EVERY_INTERFACE_FLAG] : [],
    };
  });
  return { rows: rows.sort((a, b) => a.ports[0] - b.ports[0]), others };
}

// Stops each due tree once, then reads the listening ports again to confirm each port was let go.
export function applyStops(rows, io) {
  const due = rows.filter((row) => row.decision === 'stop');
  if (!due.length) return rows;
  const failures = new Map();
  for (const row of due) {
    try {
      io.kill(row.rootPid);
    } catch (error) {
      failures.set(row.key, `taskkill failed: ${String(error.message).split('\n')[0].slice(0, 200)}`);
    }
  }
  const stillListening = io.listeningPorts();
  return rows.map((row) => {
    if (row.decision !== 'stop') return row;
    if (failures.has(row.key)) return { ...row, result: failures.get(row.key) };
    const busy = row.ports.filter((port) => stillListening.has(port));
    return { ...row, result: busy.length ? `stopped, but port ${busy.join(', ')} is still listening` : 'stopped; port free' };
  });
}

export function maskCommand(cmd, limit = LOG_COMMAND_CHARS) {
  return String(cmd ?? '').replace(TOKEN, '<masked>').slice(0, limit);
}

function logDecision(row, mode) {
  if (row.decision === 'stop') return mode === 'apply' ? 'stopped' : 'would-stop';
  if (row.decision === 'report') return 'reported';
  return row.flags.length ? 'flagged' : 'kept';
}

// Stops are logged every time; a report or a flag once per server per day; a plain keep only with --verbose.
export function rowsToLog(rows, { verbose, loggedToday }) {
  return rows.filter((row) => {
    if (row.decision === 'stop') return true;
    if (row.decision === 'report' || row.flags.length) return !loggedToday.has(row.key);
    return verbose;
  });
}

export function keysLoggedOn(lines, day) {
  return new Set(lines.filter((line) => line.kind === 'server' && String(line.time).startsWith(day)).map((line) => line.key));
}

export function keepRecentLines(lines, now, days = LOG_KEEP_DAYS) {
  const cutoff = now - days * 86400000;
  return lines.filter((line) => toMs(line.time) >= cutoff);
}

export function logRecord(row, { mode, time }) {
  return {
    time,
    kind: 'server',
    mode,
    decision: logDecision(row, mode),
    reason: row.reason,
    flags: row.flags,
    ports: row.ports,
    bind: row.bind,
    pids: row.pids,
    cmd: maskCommand(row.cmd),
    cwd: row.owner.cwd ?? null,
    sessionId: row.owner.sessionId ?? null,
    sessionName: row.owner.name ?? null,
    idleHours: row.owner.lastActive != null ? oneDecimal(hoursSince(row.owner.lastActive, toMs(time))) : null,
    started: row.started,
    key: row.key,
    ...(row.result ? { result: row.result } : {}),
  };
}

function countOf(rows) {
  return {
    servers: rows.length,
    stop: rows.filter((r) => r.decision === 'stop').length,
    reported: rows.filter((r) => r.decision === 'report').length,
    kept: rows.filter((r) => r.decision === 'keep').length,
    flagged: rows.filter((r) => r.flags.length).length,
  };
}

export function summaryRecord(rows, { mode, time, ms, worktrees }) {
  const worktreePart = worktrees ? { ...worktrees.counts, worktreeMs: worktrees.ms, ...(worktrees.error ? { worktreeError: worktrees.error } : {}) } : {};
  return { time, kind: 'summary', mode, ...countOf(rows), ...worktreePart, ms };
}

function rowLines(row) {
  const where = row.ports.map((port) => `port ${port}`).join(', ');
  const lines = [
    `  ${where} on ${row.bind.join(', ')}, pids ${row.pids.join(' ')}`,
    `      ${maskCommand(row.cmd, SCREEN_COMMAND_CHARS)}`,
    `      why: ${row.reason}`,
  ];
  if (row.owner.cwd) lines.push(`      session folder: ${row.owner.cwd}`);
  if (row.result) lines.push(`      result: ${row.result}`);
  return lines;
}

function section(title, rows) {
  if (!rows.length) return [];
  return ['', `${title} (${rows.length}):`, ...rows.flatMap(rowLines)];
}

export function renderReport({ rows, others }, { mode, idleHours, time, verbose, notes = [] }) {
  const stops = rows.filter((r) => r.decision === 'stop');
  const reports = rows.filter((r) => r.decision === 'report');
  const keeps = rows.filter((r) => r.decision === 'keep');
  const flagged = rows.filter((r) => r.flags.length);
  const head = mode === 'apply' ? 'stops what is due' : 'dry run, nothing is stopped';
  const lines = [`Dev-server sweep, ${head}. ${time.slice(0, 16).replace('T', ' ')}, idle limit ${idleHours} h.`];
  lines.push(...notes.map((note) => `Note: ${note}`));
  lines.push(...section(mode === 'apply' ? 'Stopped' : 'Would stop', stops));
  lines.push(...section('Reported only, never stopped', reports));
  if (flagged.length) {
    lines.push('', `Flagged (${flagged.length}):`);
    for (const row of flagged) lines.push(`  port ${row.ports.join(', ')} (${row.decision}): ${row.flags.join('; ')}`);
  }
  if (verbose) {
    lines.push(...section('Kept', keeps));
    if (others.length) {
      lines.push('', 'Other listening programs, not dev runtimes, never looked at:');
      lines.push(`  ${others.map((o) => (o.count > 1 ? `${o.name} (${o.count})` : o.name)).join(', ')}`);
    }
  }
  const count = countOf(rows);
  lines.push('', `${count.servers} listening dev-runtime servers: ${count.stop} ${mode === 'apply' ? 'stopped' : 'would stop'}, ` +
    `${count.reported} reported, ${count.kept} kept; ${count.flagged} flagged.`);
  return lines.join('\n');
}

export function parseArgs(argv) {
  const options = {
    apply: false, dryRun: false, verbose: false, idleHours: DEFAULT_IDLE_HOURS, runners: new Set(),
    worktrees: true, worktreeDays: DEFAULT_WORKTREE_DAYS, worktreeRoots: [],
  };
  const hasValue = (value) => value != null && !value.startsWith('--');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--no-worktrees') options.worktrees = false;
    else if (arg === '--idle-hours' && Number(value) > 0) { options.idleHours = Number(value); i += 1; }
    else if (arg === '--worktree-days' && Number(value) > 0) { options.worktreeDays = Number(value); i += 1; }
    else if (arg === '--runner' && hasValue(value)) { options.runners.add(value.toLowerCase()); i += 1; }
    else if (arg === '--worktree-root' && hasValue(value)) { options.worktreeRoots.push(value); i += 1; }
    else return null;
  }
  return { ...options, apply: options.apply && !options.dryRun };
}

// ---------- reading the machine ----------

function takeSnapshot() {
  const out = execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', SNAPSHOT_SCRIPT],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  const raw = JSON.parse(out.replace(/^\uFEFF/, ''));
  return {
    processes: raw.processes.map((p) => ({
      pid: Number(p.pid), ppid: Number(p.ppid), name: p.name ?? '', cmd: p.cmd ?? '', exe: p.exe ?? '',
      session: p.session, created: p.created ?? '',
    })),
    listening: (raw.listening ?? []).map((s) => ({ pid: Number(s.pid), address: String(s.address), port: Number(s.port) })),
  };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const attempt = (fn) => { try { return fn(); } catch { return null; } };

// Claude Code names a transcript folder after the session's starting folder with every other character a dash;
// when that guess misses, every project folder is searched for the session's file.
function transcriptOf(entry) {
  const slug = String(entry.cwd).replace(/[^A-Za-z0-9]/g, '-');
  const direct = path.join(PROJECTS_DIR, slug, `${entry.sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  const folders = attempt(() => fs.readdirSync(PROJECTS_DIR)) ?? [];
  return folders.map((folder) => path.join(PROJECTS_DIR, folder, `${entry.sessionId}.jsonl`)).find((file) => fs.existsSync(file)) ?? null;
}

// Claude Code keeps sessions\<pid>.json while a session runs; its transcript is written on every turn,
// so the transcript's last change is the session's last activity.
function sessionOf(pid) {
  const entry = attempt(() => readJson(path.join(SESSIONS_DIR, `${pid}.json`)));
  if (!entry?.sessionId) return null;
  const transcript = transcriptOf(entry);
  const lastActive = transcript ? fs.statSync(transcript).mtimeMs : entry.updatedAt ?? null;
  return { sessionId: entry.sessionId, name: entry.name ?? null, cwd: entry.cwd ?? null, lastActive };
}

function killTree(pid) {
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 30000 });
}

function readLogLines() {
  const text = attempt(() => fs.readFileSync(LOG_FILE, 'utf8')) ?? '';
  return text.split('\n').filter(Boolean).map((line) => attempt(() => JSON.parse(line))).filter(Boolean);
}

function writeLog(oldLines, records, now) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const recent = keepRecentLines(oldLines, now);
  const toText = (lines) => lines.map((line) => `${JSON.stringify(line)}\n`).join('');
  if (recent.length === oldLines.length) fs.appendFileSync(LOG_FILE, toText(records));
  else fs.writeFileSync(LOG_FILE, toText([...recent, ...records]));
}

// A failing worktree pass is logged and printed, and never undoes or blocks the server pass.
function worktreePass(processes, options, now) {
  const started = Date.now();
  try {
    const result = runWorktreePass({ processes, apply: options.apply, days: options.worktreeDays, now, extraRoots: options.worktreeRoots });
    return { ...result, counts: countWorktrees(result.rows) };
  } catch (error) {
    const message = String(error.message).split('\n')[0].slice(0, 300);
    return { rows: [], notes: [], ms: Date.now() - started, counts: countWorktrees([]), error: message };
  }
}

function worktreeReport(worktrees, mode, verbose) {
  if (worktrees.error) return `\nWorktree pass failed: ${worktrees.error}`;
  if (worktrees.skipped) return `\nWorktree pass skipped: ${worktrees.skipped}`;
  return renderWorktrees(worktrees.rows, { mode, verbose, notes: worktrees.notes });
}

const USAGE = 'Usage: node sweep.mjs [--dry-run | --apply] [--idle-hours N] [--runner NAME] [--verbose]'
  + ' [--worktree-root DIR] [--worktree-days N] [--no-worktrees]';

// A dry run only reads: it writes no log, so it can be run as often as wanted.
function main(argv) {
  const options = parseArgs(argv);
  if (!options) {
    console.error(USAGE);
    process.exit(2);
  }
  const started = Date.now();
  const mode = options.apply ? 'apply' : 'dry-run';
  const time = localStamp(new Date(started));
  const oldLines = options.apply ? readLogLines() : [];
  try {
    const { keep, note } = keepListFor(attempt(() => fs.readFileSync(KEEP_FILE, 'utf8')), { apply: options.apply });
    const snapshot = takeSnapshot();
    const plan = planSweep(snapshot, { keep, sessionOf, now: started, idleHours: options.idleHours, runners: options.runners });
    const rows = options.apply
      ? applyStops(plan.rows, { kill: killTree, listeningPorts: () => new Set(takeSnapshot().listening.map((s) => s.port)) })
      : plan.rows;
    const worktrees = options.worktrees ? worktreePass(snapshot.processes, options, started) : null;
    const ms = Date.now() - started;
    if (options.apply) {
      const day = time.slice(0, 10);
      const records = rowsToLog(rows, { verbose: options.verbose, loggedToday: keysLoggedOn(oldLines, day) }).map((row) => logRecord(row, { mode, time }));
      const worktreeRecords = worktrees
        ? worktreeRowsToLog(worktrees.rows, { loggedToday: worktreeKeysLoggedOn(oldLines, day) }).map((row) => worktreeLogRecord(row, { mode, time }))
        : [];
      writeLog(oldLines, [...records, ...worktreeRecords, summaryRecord(rows, { mode, time, ms, worktrees })], started);
    }
    const notes = note ? [note] : [];
    console.log(renderReport({ rows, others: plan.others }, { mode, idleHours: options.idleHours, time, verbose: options.verbose, notes }));
    if (worktrees) console.log(worktreeReport(worktrees, mode, options.verbose));
    console.log(worktrees ? `Took ${ms} ms, of which the worktree pass ${worktrees.ms} ms.` : `Took ${ms} ms.`);
  } catch (error) {
    if (options.apply) writeLog(oldLines, [{ time, kind: 'summary', mode, error: String(error.message).split('\n')[0].slice(0, 300) }], started);
    console.error(`Sweep failed: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
