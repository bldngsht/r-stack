import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  UsageError, parseArgs, validate, firstMessage, quotePowerShell, claudeWords,
  startCommand, ensureFiles, pairFiles, listHeading, prepare,
} from '../partner.mjs';

const MISSING_FOLDER = path.resolve(os.tmpdir(), 'two-layers-missing-folder');

// A project folder whose name needs quoting in every shell.
function awkwardFolder() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'two-layers-test-'));
  const folder = path.join(root, "it's a pair $HOME");
  mkdirSync(folder);
  return { root, folder };
}

function shellAvailable(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8' });
  return !result.error && result.status === 0;
}

const hasSh = shellAvailable('sh', ['-c', 'exit 0']);
const powershell = ['pwsh', 'powershell.exe'].find((program) => shellAvailable(program, ['-NoProfile', '-Command', 'exit 0']));

// Runs the generated line with claude replaced by a stub that prints the name of
// the folder it runs in and then each argument it received, one per line.
function runPosix(command) {
  const script = `claude() { basename "$(pwd)"; printf '%s\\n' "$@"; }; ${command}`;
  return spawnSync('sh', ['-c', script], { encoding: 'utf8' });
}

function runPowerShell(command) {
  const script = `function claude { Split-Path -Leaf (Get-Location).Path; $args }; ${command}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8' });
}

function lines(output) {
  return output.split(/\r?\n/).filter((line) => line !== '');
}

test('parseArgs reads every option and rejects unknown or empty ones', () => {
  assert.deepEqual(
    parseArgs(['--pair', 'shop', '--open', 'main', '--folder', '/work/shop', '--generation', '2', '--from', 'shop-main', '--shell', 'posix', '--model', 'opus', '--background']),
    { background: true, pair: 'shop', open: 'main', folder: '/work/shop', generation: '2', from: 'shop-main', shell: 'posix', model: 'opus' },
  );
  assert.throws(() => parseArgs(['--project', 'shop']), UsageError);
  assert.throws(() => parseArgs(['--pair']), UsageError);
  assert.throws(() => parseArgs(['--pair', '--folder']), UsageError);
});

test('validate applies defaults and refuses names, folders and models that could break the command', () => {
  const folder = path.resolve('project');
  const settings = validate({ pair: 'shop-api', folder }, 'linux');
  assert.equal(settings.open, 'orchestrator');
  assert.equal(settings.name, 'shop-api-orchestrator');
  assert.equal(settings.from, 'shop-api-main');
  assert.equal(settings.shell, 'posix');
  assert.equal(validate({ pair: 'shop', folder }, 'win32').shell, 'powershell');
  for (const pair of ['Shop', 'shop api', 'shop--api', '-shop', 'a'.repeat(25), "shop'"]) {
    assert.throws(() => validate({ pair, folder }), UsageError, pair);
  }
  assert.throws(() => validate({ pair: 'shop', folder: 'relative/folder' }), UsageError);
  assert.throws(() => validate({ pair: 'shop', folder, open: 'helper' }), UsageError);
  assert.throws(() => validate({ pair: 'shop', folder, shell: 'cmd' }), UsageError);
  assert.throws(() => validate({ pair: 'shop', folder, model: "opus'; rm" }), UsageError);
  assert.throws(() => validate({ pair: 'shop', folder, from: 'Shop Main' }), UsageError);
  for (const generation of ['0', '1.5', 'two', '1000']) {
    assert.throws(() => validate({ pair: 'shop', folder, generation }), UsageError, generation);
  }
  assert.equal(validate({ pair: 'shop', folder, model: 'claude-opus-4-6[1m]' }).model, 'claude-opus-4-6[1m]');
});

test('a replacement gets a numbered name so it never shares one with the session it replaces', () => {
  const folder = path.resolve('project');
  assert.equal(validate({ pair: 'shop', folder, generation: '1' }).name, 'shop-orchestrator');
  const replacement = validate({ pair: 'shop', folder, open: 'main', generation: '2', from: 'shop-main' });
  assert.equal(replacement.name, 'shop-main-2');
  assert.match(firstMessage(replacement), /named shop-main-2\. The session shop-main opened you/);
});

test('the first message names both sessions and holds nothing a shell or Claude Code would rewrite', () => {
  const message = firstMessage(validate({ pair: 'shop', folder: path.resolve('project') }));
  assert.match(message, /named shop-orchestrator/);
  assert.match(message, /The session shop-main opened you/);
  assert.doesNotMatch(message, /['"`$%!\\]/);
  assert.ok(message.split(' ').every((word) => !word.startsWith('/')));
});

test('quotePowerShell doubles straight and typographic single quotes', () => {
  assert.equal(quotePowerShell("it's"), "'it''s'");
  const typographic = `it${String.fromCharCode(0x2019)}s`;
  assert.equal(quotePowerShell(typographic), `'it${String.fromCharCode(0x2019, 0x2019)}s'`);
});

test('claudeWords puts --bg straight after claude and adds the model when given', () => {
  assert.deepEqual(claudeWords({ name: 'shop-main' }), ['claude', '--name', 'shop-main']);
  assert.deepEqual(
    claudeWords({ name: 'shop-orchestrator', background: true, model: 'sonnet' }),
    ['claude', '--bg', '--name', 'shop-orchestrator', '--model', 'sonnet'],
  );
});

test('the posix command enters the folder and passes every argument intact', { skip: !hasSh && 'sh not found' }, () => {
  const { root, folder } = awkwardFolder();
  try {
    const settings = validate({ pair: 'shop', folder, shell: 'posix', model: 'claude-opus-4-6[1m]' });
    const message = firstMessage(settings);
    const result = runPosix(startCommand(settings, message));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(lines(result.stdout), [path.basename(folder), '--name', 'shop-orchestrator', '--model', 'claude-opus-4-6[1m]', message]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the posix command does not start Claude Code when the folder is missing', { skip: !hasSh && 'sh not found' }, () => {
  const settings = validate({ pair: 'shop', folder: MISSING_FOLDER, shell: 'posix' });
  const result = runPosix(startCommand(settings, 'hello'));
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
});

test('the PowerShell command enters the folder and passes every argument intact', { skip: !powershell && 'PowerShell not found' }, () => {
  const { root, folder } = awkwardFolder();
  try {
    const settings = validate({ pair: 'shop', folder, open: 'main', shell: 'powershell', background: true, model: 'claude-opus-4-6[1m]' });
    const message = firstMessage(settings);
    const result = runPowerShell(startCommand(settings, message));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(lines(result.stdout), [path.basename(folder), '--bg', '--name', 'shop-main', '--model', 'claude-opus-4-6[1m]', message]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the PowerShell command does not start Claude Code when the folder is missing', { skip: !powershell && 'PowerShell not found' }, () => {
  const settings = validate({ pair: 'shop', folder: MISSING_FOLDER, shell: 'powershell' });
  const result = runPowerShell(startCommand(settings, 'hello'));
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
});

test('ensureFiles creates the list and notes files once and never overwrites them', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'two-layers-test-'));
  try {
    const files = pairFiles(root, 'shop');
    assert.deepEqual(ensureFiles(files, 'shop'), [files.listFile, files.notesFile]);
    assert.equal(readFileSync(files.listFile, 'utf8'), `${listHeading('shop')}\n`);
    writeFileSync(files.listFile, `${listHeading('shop', 3)}\n\n- 3 · 2026-01-05 10:12 · go · Deploy\n`, 'utf8');
    assert.deepEqual(ensureFiles(files, 'shop'), []);
    assert.match(readFileSync(files.listFile, 'utf8'), /- 3 · /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepare refuses a folder that does not exist', () => {
  const settings = validate({ pair: 'shop', folder: MISSING_FOLDER });
  assert.throws(() => prepare(settings), UsageError);
});
