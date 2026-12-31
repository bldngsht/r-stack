// Stale git worktree pass of dev-server-sweep: removes a linked worktree only when six checks all say nobody needs
// it any more. Every doubt keeps it: a wrongly kept worktree costs disk, a wrongly removed one costs work.
// Pure decisions over a plain facts record first, then a thin shell that reads git and GitHub.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_WORKTREE_DAYS = 7;
const SEARCH_DEPTH = 3;
const SKIP_WHEN_SEARCHING = new Set(['node_modules', '.next', '.git']);
const SKIP_WHEN_SCANNING = new Set(['node_modules', '.next', 'dist', 'build', '.git']);
const SCAN_BUDGET_MS = 2000;
const SCAN_MAX_ENTRIES = 100000;
const NETWORK_TIMEOUT_MS = 10000;
const FETCH_TIMEOUT_MS = 30000;
// Any of these in the worktree's git folder means a rebase, merge, cherry-pick, revert or bisect is under way.
const OPERATION_MARKS = {
  'rebase-merge': 'a rebase', 'rebase-apply': 'a rebase or am', MERGE_HEAD: 'a merge',
  CHERRY_PICK_HEAD: 'a cherry-pick', REVERT_HEAD: 'a revert', BISECT_LOG: 'a bisect',
};
// Characters cmd.exe treats specially; a path carrying one is never handed to `rd`.
const CMD_SPECIAL = /["&|<>^%!]/;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOTS_FILE = path.join(HERE, 'worktree-roots.txt');
const WORKTREE_KEEP_FILE = path.join(HERE, 'worktree-keep.txt');
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_HOME, 'sessions');

// ---------- pure helpers ----------

// Lower case, backslashes, no trailing backslash: the one form every path comparison uses.
export const normalPath = (text) => String(text ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const isSameOrInside = (child, parent) => normalPath(child) === normalPath(parent) || normalPath(child).startsWith(`${normalPath(parent)}\\`);
const isStrictlyInside = (child, parent) => normalPath(child).startsWith(`${normalPath(parent)}\\`);
const oneDecimal = (n) => Math.round(n * 10) / 10;
const daysSince = (ms, now) => (now - ms) / 86400000;
const firstLine = (text) => String(text ?? '').trim().split('\n')[0].slice(0, 200);

// Same format as keep.txt: one entry per line, everything after # is a comment.
export function parseListFile(text) {
  return text.split(/\r?\n/).map((raw) => raw.replace(/#.*/, '').trim()).filter(Boolean);
}

// The folders to search: the lines of worktree-roots.txt, then each --worktree-root, without duplicates.
// There is no default: the pass only looks where it was told to.
export function rootsFrom(fileText, flagRoots) {
  const entries = [...(fileText == null ? [] : parseListFile(fileText)), ...flagRoots].map((root) => path.win32.resolve(root));
  const seen = new Set();
  return entries.filter((root) => {
    const key = normalPath(root);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// `git worktree list --porcelain`: blocks separated by blank lines; the first block is the main checkout.
export function parsePorcelain(text) {
  return text.split(/\r?\n\r?\n/).filter((block) => block.trim()).map((block, index) => {
    const entry = { path: null, head: null, branch: null, isMain: index === 0, bare: false, locked: null, prunable: false };
    for (const line of block.split(/\r?\n/)) {
      const [word, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (word === 'worktree') entry.path = path.win32.normalize(value);
      else if (word === 'HEAD') entry.head = value;
      else if (word === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      else if (word === 'bare') entry.bare = true;
      else if (word === 'locked') entry.locked = value || 'no reason given';
      else if (word === 'prunable') entry.prunable = true;
    }
    return entry;
  });
}

// A process uses a worktree when its program path or command line names the worktree folder or a path inside it.
export function processesInside(processes, worktreePath) {
  const target = normalPath(worktreePath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = new RegExp(`${target}(?=[\\\\"'\\s]|$)`);
  return processes.filter((proc) => names.test(normalPath(proc.exe)) || names.test(normalPath(proc.cmd)));
}

// The six checks, in order. Each returns null when it passes, or the plain-words reason the worktree is kept.
export const CHECKS = [
  {
    id: 'registered', name: '1 registered',
    test(f) {
      if (f.isMain) return 'it is the main checkout';
      if (f.bare) return 'it is a bare repository';
      if (!f.insideRoots) return 'it is outside the worktree roots';
      if (f.prunable) return 'its folder is gone (git lists it as prunable)';
      if (f.locked) return `it is locked (${f.locked})`;
      if (f.keepEntry) return `worktree-keep.txt names it ("${f.keepEntry}")`;
      return null;
    },
  },
  {
    id: 'merged', name: '2 merged',
    test(f) {
      if (!f.defaultRef) return `no default branch found${f.mergeError ? ` (${f.mergeError})` : ''}`;
      if (f.isAncestor == null) return `cannot tell whether its HEAD is in ${f.defaultRef}: ${f.mergeError}`;
      if (!f.isAncestor) return `its HEAD ${f.headShort} is not in ${f.defaultRef}`;
      return null;
    },
  },
  {
    id: 'clean', name: '3 clean',
    test(f) {
      if (f.statusError) return `git status failed: ${f.statusError}`;
      if (f.changes.length) return `${f.changes.length} uncommitted or untracked file${f.changes.length > 1 ? 's' : ''} (first: "${f.changes[0]}")`;
      if (f.operation) return `${f.operation} is in progress`;
      return null;
    },
  },
  {
    id: 'quiet', name: '4 quiet',
    test(f, { now, days }) {
      if (f.headDateMs == null) return 'cannot read its last commit date';
      const commitAge = daysSince(f.headDateMs, now);
      if (commitAge < days) return `last commit ${oneDecimal(commitAge)} days ago (limit ${days})`;
      if (!f.scanComplete) return `cannot tell when its files last changed: ${f.scanNote}`;
      const fileAge = daysSince(f.newestChangeMs, now);
      // A folder's time moves when something inside it is added or deleted, including a skipped node_modules.
      const what = f.newestChangeIsFolder ? `something was added to or deleted from folder ${f.newestChangeFile}` : `file ${f.newestChangeFile} changed`;
      if (fileAge < days) return `${what} ${oneDecimal(fileAge)} days ago (limit ${days})`;
      return null;
    },
  },
  {
    id: 'unused', name: '5 not in use',
    test(f) {
      if (f.users.length) return `in use by ${f.users.join('; ')}`;
      return null;
    },
  },
  {
    id: 'no-pr', name: '6 no open PR',
    test(f) {
      if (!f.branch || !f.githubRepo) return null; // a detached HEAD or a repo without GitHub has no pull request to ask about
      if (f.prError) return `could not ask GitHub about open pull requests for ${f.branch}: ${f.prError}`;
      if (f.openPrs.length) return `open pull request #${f.openPrs.join(', #')} for ${f.branch}`;
      return null;
    },
  },
];

// Runs the checks in order and stops at the first that fails. `gather` fills in the facts a check needs just
// before it runs, so a worktree that fails early costs no fetch, scan or network call; tests pass full facts instead.
export function decideWorktree(facts, ctx, gather = () => ({})) {
  let known = facts;
  for (const check of CHECKS) {
    known = { ...known, ...gather(check.id, known) };
    const reason = check.test(known, ctx);
    if (reason) return { ...known, decision: 'keep', check: check.name, reason };
  }
  return { ...known, decision: 'remove', check: null, reason: `all six checks pass (HEAD in ${known.defaultRef}, clean, quiet ${ctx.days}+ days, unused)` };
}

// Throws unless `target` is a worktree folder this run found registered, strictly inside a root, holding no main
// checkout and safe to name on a cmd.exe line. Called right before anything is deleted.
export function assertSafeToDelete(target, { roots, mainCheckouts, worktreePaths }) {
  const fail = (why) => { throw new Error(`refused to delete ${target}: ${why}`); };
  if (!path.win32.isAbsolute(target)) fail('not an absolute path');
  if (CMD_SPECIAL.test(target)) fail('the path holds a character cmd.exe treats specially');
  if (!roots.some((root) => isStrictlyInside(target, root))) fail('it is not strictly inside a worktree root');
  if (mainCheckouts.some((main) => isSameOrInside(main, target))) fail('it is or holds a main checkout');
  if (!worktreePaths.some((known) => normalPath(known) === normalPath(target))) fail('it is not a worktree this run found registered');
}

// Removes every junction and symbolic link inside `root`: the link itself, never what it points at, and it never
// descends into one. Git and rd then only meet plain files and folders, so neither can delete through a link into
// another checkout. Throws at the first link it cannot remove.
export function unlinkLinksInside(root, fsApi = fs) {
  if (fsApi.lstatSync(root).isSymbolicLink()) throw new Error(`${root} is itself a link`);
  const unlinked = [];
  const stack = [root];
  while (stack.length) {
    const folder = stack.pop();
    for (const entry of fsApi.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        unlinkOne(full, fsApi);
        unlinked.push(full);
      } else if (entry.isDirectory()) stack.push(full);
    }
  }
  return unlinked;
}

// unlink removes a file link or a junction; rmdir is the fallback for a directory link unlink will not take.
function unlinkOne(link, fsApi) {
  try {
    fsApi.unlinkSync(link);
  } catch {
    fsApi.rmdirSync(link);
  }
}

// Links out first, then `git worktree remove` without --force; when git unregisters the worktree but leaves its
// folder, the leftover folder (by then holding no links) goes with `rd /s /q`. Returns `{ kept }` with the reason
// when the worktree stays, else `{ result }`.
export function removeWorktree(row, io, guard) {
  assertSafeToDelete(row.path, guard);
  try {
    io.unlinkLinks(row.path);
  } catch (error) {
    return { kept: `could not remove the links inside it before removal (any removed before the failure stay removed): ${firstLine(error.message)}` };
  }
  const git = io.gitRemove(row.repo, row.path);
  if (!io.exists(row.path)) return { result: git.ok ? 'removed' : `removed; git said: ${firstLine(git.message)}` };
  if (io.isRegistered(row.repo, row.path)) return { kept: `git refused to remove it: ${firstLine(git.message)}` };
  assertSafeToDelete(row.path, guard);
  io.deleteFolder(row.path);
  io.prune(row.repo);
  if (io.exists(row.path)) return { result: 'git unregistered it, but its leftover folder could not be deleted' };
  return { result: 'removed; git left its folder behind, deleted with rd /s /q' };
}

export function applyRemovals(rows, io, guard) {
  return rows.map((row) => {
    if (row.decision !== 'remove') return row;
    try {
      const outcome = removeWorktree(row, io, guard);
      if (outcome.kept) return { ...row, decision: 'keep', check: 'removal', reason: outcome.kept };
      return { ...row, result: outcome.result };
    } catch (error) {
      return { ...row, result: `failed: ${firstLine(error.message)}` };
    }
  });
}

function logDecision(row, mode) {
  if (row.decision === 'keep') return 'kept';
  if (mode !== 'apply') return 'would-remove';
  return row.result?.startsWith('removed') ? 'removed' : 'remove-failed';
}

// Removals are logged every run; a kept worktree once per day.
export function worktreeRowsToLog(rows, { loggedToday }) {
  return rows.filter((row) => row.decision !== 'keep' || !loggedToday.has(normalPath(row.path)));
}

export function worktreeKeysLoggedOn(lines, day) {
  return new Set(lines
    .filter((line) => line.kind === 'worktree' && line.decision === 'kept' && String(line.time).startsWith(day))
    .map((line) => normalPath(line.path)));
}

export function worktreeLogRecord(row, { mode, time }) {
  return {
    time,
    kind: 'worktree',
    mode,
    decision: logDecision(row, mode),
    repo: row.repo,
    path: row.path,
    branch: row.branch ?? 'detached',
    check: row.check,
    reason: row.reason,
    head: row.headShort ?? String(row.head ?? '').slice(0, 7),
    lastCommit: row.headDateMs != null ? new Date(row.headDateMs).toISOString() : null,
    ...(row.result ? { result: row.result } : {}),
  };
}

export function countWorktrees(rows) {
  return {
    worktrees: rows.length,
    remove: rows.filter((r) => r.decision === 'remove').length,
    kept: rows.filter((r) => r.decision === 'keep').length,
  };
}

function worktreeLine(row) {
  const branch = row.branch ?? 'detached';
  const lines = [`  ${row.path}  [${branch}, ${row.headShort ?? String(row.head ?? '').slice(0, 7)}]`];
  lines.push(row.decision === 'keep' ? `      kept, check ${row.check}: ${row.reason}` : `      why: ${row.reason}`);
  if (row.result) lines.push(`      result: ${row.result}`);
  return lines;
}

export function renderWorktrees(rows, { mode, verbose, notes }) {
  const removals = rows.filter((r) => r.decision === 'remove');
  const kept = rows.filter((r) => r.decision === 'keep');
  const lines = [];
  if (removals.length) lines.push('', `Worktrees ${mode === 'apply' ? 'removed' : 'that would be removed'} (${removals.length}):`, ...removals.flatMap(worktreeLine));
  if (verbose && kept.length) lines.push('', `Worktrees kept (${kept.length}):`, ...kept.flatMap(worktreeLine));
  if (verbose && notes.length) lines.push('', 'Worktree notes:', ...notes.map((note) => `  ${note}`));
  const count = countWorktrees(rows);
  lines.push('', `${count.worktrees} linked worktrees: ${count.remove} ${mode === 'apply' ? 'removed' : 'would remove'}, ${count.kept} kept.`);
  return lines.join('\n');
}

// ---------- reading the machine ----------

// No prompt and no credential window may ever appear: a hidden scheduled run has nobody to answer it.
const NO_PROMPT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0', GH_PROMPT_DISABLED: '1' };

function run(program, args, { cwd, timeout = NETWORK_TIMEOUT_MS } = {}) {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', windowsHide: true, timeout, env: NO_PROMPT_ENV, maxBuffer: 16 * 1024 * 1024 });
  const error = result.error ? (result.error.code === 'ETIMEDOUT' ? `timed out after ${timeout / 1000} s` : result.error.message) : null;
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error };
}

const git = (cwd, args, timeout) => run('git', ['-C', cwd, ...args], { timeout });
const attempt = (fn) => { try { return fn(); } catch { return null; } };
const readOptionalText = (file) => attempt(() => fs.readFileSync(file, 'utf8'));

// Main checkouts (a folder whose .git is a directory) under a root, to SEARCH_DEPTH levels below it.
function findMainCheckouts(root) {
  const found = [];
  const visit = (folder, depth) => {
    const entries = attempt(() => fs.readdirSync(folder, { withFileTypes: true })) ?? [];
    if (entries.some((e) => e.name === '.git' && e.isDirectory())) found.push(folder);
    if (depth === SEARCH_DEPTH) return;
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIP_WHEN_SEARCHING.has(entry.name.toLowerCase())) visit(path.join(folder, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return found;
}

// The newest change among a worktree's files and folders, never following a junction or link, within a time and
// entry budget; past the budget the answer is "cannot tell".
function newestChange(root) {
  const deadline = Date.now() + SCAN_BUDGET_MS;
  let newest = { ms: 0, file: null, isFolder: false };
  let seen = 0;
  const stack = [root];
  while (stack.length) {
    if (Date.now() > deadline) return { complete: false, note: `the file scan ran past ${SCAN_BUDGET_MS / 1000} s` };
    if (seen > SCAN_MAX_ENTRIES) return { complete: false, note: `the file scan passed ${SCAN_MAX_ENTRIES} entries` };
    const folder = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
      const own = fs.lstatSync(folder).mtimeMs;
      if (own > newest.ms) newest = { ms: own, file: folder, isFolder: true };
    } catch (error) {
      return { complete: false, note: `cannot read ${folder}: ${error.code ?? error.message}` };
    }
    for (const entry of entries) {
      seen += 1;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_WHEN_SCANNING.has(entry.name.toLowerCase())) stack.push(full);
        continue;
      }
      const ms = attempt(() => fs.lstatSync(full).mtimeMs);
      if (ms == null) return { complete: false, note: `cannot read ${full}` };
      if (ms > newest.ms) newest = { ms, file: full, isFolder: false };
    }
  }
  return { complete: true, ms: newest.ms, file: path.relative(root, newest.file) || '.', isFolder: newest.isFolder };
}

function githubRepoOf(main) {
  const url = git(main, ['remote', 'get-url', 'origin']).stdout.trim();
  const match = url.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(\.git)?$/i);
  return match ? `${match[1]}/${match[2]}` : null;
}

const refExists = (main, ref) => git(main, ['rev-parse', '--verify', '--quiet', ref]).code === 0;

// origin/HEAD's target, else origin/main, origin/master, else the local main or master.
function defaultRefOf(main) {
  const head = git(main, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).stdout.trim();
  const candidates = [head, 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'].filter(Boolean);
  const found = candidates.find((ref) => refExists(main, ref));
  return found ? found.replace(/^refs\/remotes\//, '').replace(/^refs\/heads\//, '') : null;
}

// Facts about the repository, read once per run and shared by its worktrees; the fetch happens on first need.
function repoFacts(main, cache, notes) {
  if (cache.has(main)) return cache.get(main);
  const hasOrigin = git(main, ['remote']).stdout.split(/\r?\n/).includes('origin');
  if (!hasOrigin) notes.push(`${main}: no origin remote; checked against local branches`);
  else {
    const fetch = git(main, ['fetch', '--quiet', 'origin'], FETCH_TIMEOUT_MS);
    if (fetch.code !== 0) notes.push(`${main}: fetch failed (${fetch.error ?? firstLine(fetch.stderr)}); checked against the refs already here`);
  }
  const facts = { defaultRef: defaultRefOf(main), githubRepo: hasOrigin ? githubRepoOf(main) : null };
  cache.set(main, facts);
  return facts;
}

function mergedFacts(f, repo) {
  if (!repo.defaultRef) return { defaultRef: null };
  const check = git(f.repo, ['merge-base', '--is-ancestor', f.head, repo.defaultRef]);
  if (check.code === 0 || check.code === 1) return { defaultRef: repo.defaultRef, isAncestor: check.code === 0 };
  return { defaultRef: repo.defaultRef, isAncestor: null, mergeError: check.error ?? firstLine(check.stderr) };
}

function cleanFacts(f) {
  const status = git(f.path, ['status', '--porcelain', '--untracked-files=normal']);
  if (status.code !== 0) return { statusError: status.error ?? firstLine(status.stderr), changes: [] };
  const gitDir = git(f.path, ['rev-parse', '--absolute-git-dir']).stdout.trim();
  if (!gitDir) return { statusError: 'cannot find its git folder', changes: [] };
  const mark = Object.keys(OPERATION_MARKS).find((name) => fs.existsSync(path.join(gitDir, name)));
  return { changes: status.stdout.split(/\r?\n/).filter(Boolean), operation: mark ? OPERATION_MARKS[mark] : null };
}

function quietFacts(f) {
  const log = git(f.repo, ['log', '-1', '--format=%cI', f.head]).stdout.trim();
  const headDateMs = log ? Date.parse(log) : null;
  const scan = newestChange(f.path);
  return {
    headDateMs, scanComplete: scan.complete, scanNote: scan.note,
    newestChangeMs: scan.ms, newestChangeFile: scan.file, newestChangeIsFolder: scan.isFolder,
  };
}

// Process working folders are not read: Windows keeps them inside each process's memory, which needs a native
// call per process. The program path and command line are read from the snapshot the server pass already took.
function usersOf(f, processes, sessions) {
  const fromProcesses = processesInside(processes, f.path).map((proc) => `${proc.name} ${proc.pid}`);
  const fromSessions = sessions.filter((s) => isSameOrInside(s.cwd, f.path)).map((s) => `Claude Code session ${String(s.sessionId).slice(0, 8)} (pid ${s.pid})`);
  return [...fromProcesses, ...fromSessions];
}

// Needs the GitHub CLI (`gh`) signed in; without it the check cannot answer, and a branch on GitHub is kept.
function prFacts(f, githubRepo) {
  if (!f.branch || !githubRepo) return { githubRepo, openPrs: [] };
  const list = run('gh', ['pr', 'list', '--repo', githubRepo, '--head', f.branch, '--state', 'open', '--json', 'number']);
  if (list.code !== 0) return { githubRepo, prError: list.error ?? firstLine(list.stderr) };
  const parsed = attempt(() => JSON.parse(list.stdout));
  if (!Array.isArray(parsed)) return { githubRepo, prError: 'gh answered with something that is not a list' };
  return { githubRepo, openPrs: parsed.map((pr) => pr.number) };
}

function readSessions() {
  const files = attempt(() => fs.readdirSync(SESSIONS_DIR).filter((name) => name.endsWith('.json'))) ?? [];
  return files.map((name) => attempt(() => JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, name), 'utf8')))).filter((s) => s?.cwd);
}

export const fileIo = {
  unlinkLinks: (target) => unlinkLinksInside(target),
  gitRemove: (main, target) => {
    const result = git(main, ['worktree', 'remove', target], 120000);
    return { ok: result.code === 0, message: result.error ?? result.stderr };
  },
  isRegistered: (main, target) => parsePorcelain(git(main, ['worktree', 'list', '--porcelain']).stdout)
    .some((entry) => normalPath(entry.path) === normalPath(target)),
  // The path travels as its own argument; assertSafeToDelete has already refused any character cmd.exe would act on.
  deleteFolder: (target) => run('cmd.exe', ['/d', '/c', 'rd', '/s', '/q', target], { timeout: 120000 }),
  prune: (main) => git(main, ['worktree', 'prune']),
  exists: (target) => fs.existsSync(target),
};

// The keep file mirrors keep.txt: a run that may remove worktrees never goes without it; a dry run goes on and says so.
function readWorktreeKeep(apply, notes) {
  const text = readOptionalText(WORKTREE_KEEP_FILE);
  if (text != null) return parseListFile(text).map(normalPath);
  if (apply) return null;
  notes.push('worktree-keep.txt not found: this dry run uses an empty worktree keep list');
  return [];
}

// Reads every main checkout under the roots, decides each linked worktree, and removes the due ones with --apply.
// Returns `skipped` with the reason, and no rows, when the pass has no roots or no keep file to run with.
export function runWorktreePass({ processes, apply, days, now, extraRoots = [] }) {
  const started = Date.now();
  const notes = [];
  const roots = rootsFrom(readOptionalText(ROOTS_FILE), extraRoots);
  const skip = (reason) => ({ rows: [], notes, skipped: reason, ms: Date.now() - started });
  if (!roots.length) return skip('no worktree roots are set (worktree-roots.txt or --worktree-root)');
  const keepEntries = readWorktreeKeep(apply, notes);
  if (!keepEntries) return skip('worktree-keep.txt is missing; --apply never removes worktrees without it');
  const mainCheckouts = [...new Map(roots.flatMap(findMainCheckouts).map((main) => [normalPath(main), main])).values()];
  const sessions = readSessions();
  const repoCache = new Map();
  const gatherers = {
    registered: () => ({}),
    merged: (f) => mergedFacts(f, repoFacts(f.repo, repoCache, notes)),
    clean: cleanFacts,
    quiet: quietFacts,
    unused: (f) => ({ users: usersOf(f, processes, sessions) }),
    'no-pr': (f) => prFacts(f, repoFacts(f.repo, repoCache, notes).githubRepo),
  };
  const rows = [];
  const worktreePaths = [];
  for (const main of mainCheckouts) {
    const list = git(main, ['worktree', 'list', '--porcelain']);
    if (list.code !== 0) { notes.push(`${main}: git worktree list failed (${firstLine(list.stderr)})`); continue; }
    for (const entry of parsePorcelain(list.stdout).filter((e) => !e.isMain)) {
      worktreePaths.push(entry.path);
      const keepEntry = keepEntries.find((mark) => normalPath(entry.path).includes(mark) || normalPath(entry.branch).includes(mark)) ?? null;
      const facts = {
        ...entry, repo: main, headShort: String(entry.head ?? '').slice(0, 7), keepEntry,
        insideRoots: roots.some((root) => isStrictlyInside(entry.path, root)),
      };
      rows.push(decideWorktree(facts, { now, days }, (id, known) => gatherers[id](known)));
    }
  }
  const guard = { roots, mainCheckouts, worktreePaths };
  const finalRows = apply ? applyRemovals(rows, fileIo, guard) : rows;
  return { rows: finalRows, notes, ms: Date.now() - started };
}
