import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertSafeToDelete, decideWorktree, parsePorcelain, processesInside, removeWorktree, rootsFrom, unlinkLinksInside,
} from './worktrees.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const daysAgo = (d) => NOW - d * 86400000;
const CTX = { now: NOW, days: 7 };
const ROOT = 'D:\\work';
const MAIN = 'D:\\work\\app';
const WORKTREE = 'D:\\work\\app-feature';

// A worktree every check would let go: merged, clean, quiet for a month, unused, no open PR.
const stale = (changes = {}) => ({
  path: WORKTREE, repo: MAIN, head: 'abc1234def', headShort: 'abc1234', branch: 'feat/x',
  isMain: false, bare: false, locked: null, prunable: false, insideRoots: true, keepEntry: null,
  defaultRef: 'origin/main', isAncestor: true,
  changes: [], operation: null,
  headDateMs: daysAgo(40), scanComplete: true, newestChangeMs: daysAgo(30), newestChangeFile: 'src\\a.ts',
  users: [],
  githubRepo: 'owner/app', openPrs: [],
  ...changes,
});
const decide = (changes) => decideWorktree(stale(changes), CTX);

test('a merged, clean, quiet, unused worktree with no open PR would be removed', () => {
  const row = decide();
  assert.equal(row.decision, 'remove');
  assert.match(row.reason, /all six checks pass/);
});

test('worktree roots come from the roots file and --worktree-root, merged without duplicates; there is no default', () => {
  assert.deepEqual(rootsFrom(null, []), []);
  assert.deepEqual(rootsFrom('# my code\nD:\\work\n', ['d:/work/', 'E:\\code']), ['D:\\work', 'E:\\code']);
});

test('check 1: a locked worktree, the main checkout and a keep-file match are kept', () => {
  const [main, linked] = parsePorcelain('worktree D:/work/app\nHEAD 1\nbranch refs/heads/main\n\nworktree D:/work/app-feature\nHEAD 2\ndetached\nlocked agent busy\n');
  assert.deepEqual([main.isMain, linked.path, linked.branch, linked.locked], [true, WORKTREE, null, 'agent busy']);
  assert.deepEqual(decide({ locked: linked.locked }).reason, 'it is locked (agent busy)');
  assert.equal(decide({ isMain: true }).check, '1 registered');
  assert.match(decide({ keepEntry: 'app-feature' }).reason, /worktree-keep\.txt/);
});

test('check 2: a HEAD that is not in the default branch is kept, and so is one git cannot judge', () => {
  assert.equal(decide({ isAncestor: false }).reason, 'its HEAD abc1234 is not in origin/main');
  assert.equal(decide({ isAncestor: null, mergeError: 'bad object' }).check, '2 merged');
});

test('check 3: a modified file or a rebase in progress keeps it', () => {
  assert.equal(decide({ changes: [' M src/theme.css'] }).reason, '1 uncommitted or untracked file (first: " M src/theme.css")');
  assert.equal(decide({ operation: 'a rebase' }).check, '3 clean');
});

test('check 4: a recent commit, a recently changed file or an unfinished scan keeps it', () => {
  assert.match(decide({ headDateMs: daysAgo(2) }).reason, /last commit 2 days ago/);
  assert.equal(decide({ newestChangeMs: daysAgo(1) }).reason, 'file src\\a.ts changed 1 days ago (limit 7)');
  assert.equal(decide({ scanComplete: false, scanNote: 'the file scan ran past 2 s' }).check, '4 quiet');
});

test('check 5: a process naming a path inside the worktree keeps it; a sibling folder with a longer name does not', () => {
  const processes = [
    { pid: 7, name: 'node.exe', exe: '', cmd: 'node "D:\\work\\app-feature\\server.js"' },
    { pid: 8, name: 'node.exe', exe: '', cmd: 'node D:/work/app-feature-two/server.js' },
  ];
  assert.deepEqual(processesInside(processes, WORKTREE).map((p) => p.pid), [7]);
  assert.equal(decide({ users: ['node.exe 7'] }).reason, 'in use by node.exe 7');
});

test('check 6: an open PR or a failed gh call keeps a branch; a detached HEAD skips the check', () => {
  assert.equal(decide({ openPrs: [41] }).reason, 'open pull request #41 for feat/x');
  assert.equal(decide({ openPrs: undefined, prError: 'timed out after 10 s' }).check, '6 no open PR');
  assert.equal(decide({ branch: null, openPrs: [41] }).decision, 'remove');
});

test('nothing is deleted unless it is a registered worktree strictly inside a root that holds no main checkout', () => {
  const guard = { roots: [ROOT], mainCheckouts: [MAIN], worktreePaths: [WORKTREE, ROOT, MAIN, 'D:\\work\\a&b', 'E:\\elsewhere\\wt'] };
  assert.doesNotThrow(() => assertSafeToDelete('d:/work/app-feature', guard));
  for (const target of [ROOT, MAIN, 'D:\\work\\a&b', 'E:\\elsewhere\\wt', 'D:\\work\\unregistered', 'D:\\']) {
    assert.throws(() => assertSafeToDelete(target, guard), /refused to delete/, target);
  }
  assert.throws(() => assertSafeToDelete(ROOT, { ...guard, roots: ['D:\\'] }), /holds a main checkout/);
});

test('when git unregisters the worktree but leaves its folder, the folder goes with rd and git prunes; a refusal deletes nothing', () => {
  const guard = { roots: [ROOT], mainCheckouts: [MAIN], worktreePaths: [WORKTREE] };
  const calls = [];
  const leftover = {
    unlinkLinks: () => calls.push('unlink links'),
    gitRemove: () => { calls.push('git'); return { ok: false, message: `error: failed to delete '${WORKTREE}': Directory not empty` }; },
    exists: () => !calls.includes('rd'),
    isRegistered: () => false,
    deleteFolder: (target) => { assert.equal(target, WORKTREE); calls.push('rd'); },
    prune: () => calls.push('prune'),
  };
  assert.deepEqual(removeWorktree({ path: WORKTREE, repo: MAIN }, leftover, guard), { result: 'removed; git left its folder behind, deleted with rd /s /q' });
  assert.deepEqual(calls, ['unlink links', 'git', 'rd', 'prune']);
  const refused = { ...leftover, exists: () => true, isRegistered: () => true, deleteFolder: () => assert.fail('must not delete') };
  assert.match(removeWorktree({ path: WORKTREE, repo: MAIN }, refused, guard).kept, /^git refused/);
  const stuckLink = { ...leftover, unlinkLinks: () => { throw new Error('EPERM node_modules'); }, gitRemove: () => assert.fail('must not reach git') };
  assert.match(removeWorktree({ path: WORKTREE, repo: MAIN }, stuckLink, guard).kept, /could not remove the links inside it.*EPERM/);
});

test('links inside a worktree are unlinked, never followed: the walk does not enter them and never touches their target', () => {
  const dirent = (name, kind) => ({ name, isSymbolicLink: () => kind === 'link', isDirectory: () => kind === 'dir' });
  const tree = {
    [WORKTREE]: [dirent('node_modules', 'link'), dirent('src', 'dir'), dirent('a.ts', 'file')],
    [`${WORKTREE}\\src`]: [dirent('vendor', 'link'), dirent('b.ts', 'file')],
  };
  const read = [];
  const unlinked = [];
  const fakeFs = {
    lstatSync: () => ({ isSymbolicLink: () => false }),
    readdirSync: (folder) => { read.push(folder); return tree[folder] ?? assert.fail(`entered ${folder}`); },
    unlinkSync: (link) => { if (link.endsWith('vendor')) throw new Error('EPERM'); unlinked.push(link); },
    rmdirSync: (link) => unlinked.push(`rmdir ${link}`),
  };
  assert.deepEqual(unlinkLinksInside(WORKTREE, fakeFs), [`${WORKTREE}\\node_modules`, `${WORKTREE}\\src\\vendor`]);
  assert.deepEqual(unlinked, [`${WORKTREE}\\node_modules`, `rmdir ${WORKTREE}\\src\\vendor`]);
  assert.deepEqual(read, [WORKTREE, `${WORKTREE}\\src`]);
  assert.throws(() => unlinkLinksInside(WORKTREE, { ...fakeFs, lstatSync: () => ({ isSymbolicLink: () => true }) }), /is itself a link/);
});
