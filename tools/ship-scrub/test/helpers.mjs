import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectRules } from '../src/rules/index.mjs';
import { scanText } from '../src/scan-text.mjs';
import { validateConfig } from '../src/validate-config.mjs';

const BIN = fileURLToPath(new URL('../bin/ship-scrub.mjs', import.meta.url));

// One trace of each kind, as they show up in real projects.
export const TRACE_FILES = {
  'src/paths.js': String.raw`export const assets = "C:\\Users\\dana\\projects\\site\\assets";` + '\n',
  'src/api.js': 'export const apiBase = "http://localhost:3000/api";\n',
  'src/app.js': '// Updated as the user asked.\n// Fixes PROJ-42.\nexport const ready = true;\n',
  'src/contact.js': 'export const owner = "dana@mailbox.dev";\nexport const sample = "someone@example.com";\n',
  'src/theme.js': 'export const theme = "bluefinch-dark";\n',
  'dist/app.js.map': '{"version":3,"sources":["D:/work/site/src/app.js"],"mappings":"AAAA"}\n',
};

export const TRACE_CONFIG = {
  rules: { 'tracker-ids': { pattern: String.raw`\bPROJ-\d+\b` } },
  terms: ['bluefinch'],
};

// Accepts every finding in TRACE_FILES, using each kind of allow entry.
export const TRACE_ALLOW_CONFIG = {
  ...TRACE_CONFIG,
  allow: [
    { path: 'src/paths.js', rule: 'local-paths', reason: 'Fixture: planted local path.' },
    { text: 'http://localhost:3000', reason: 'Fixture: planted dev server URL.' },
    { path: 'src/app.js', rule: 'ai-traces', reason: 'Fixture: planted assistant comment.' },
    { text: 'PROJ-42', reason: 'Fixture: planted tracker id.' },
    { text: 'dana@mailbox.dev', rule: 'emails', reason: 'Fixture: planted address.' },
    { path: 'dist/**', reason: 'Fixture: planted source map.' },
    { text: 'bluefinch', rule: 'terms', reason: 'Fixture: planted private term.' },
    { path: '*.config.json', reason: 'The config files name the planted traces.' },
  ],
};

export function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'ship-scrub-test-'));
}

export function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true });
}

export function writeFiles(dir, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(dir, relativePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

export function writeTraceFixture(dir) {
  writeFiles(dir, { ...TRACE_FILES, 'ship-scrub.config.json': JSON.stringify(TRACE_CONFIG, null, 2) });
}

export function writeAllowConfig(dir) {
  writeFiles(dir, { 'allow.config.json': JSON.stringify(TRACE_ALLOW_CONFIG, null, 2) });
}

export function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

// Scans one in-memory file with a raw config object, as the CLI would.
export function scan(text, filePath, rawConfig = {}, mode = 'source') {
  const config = validateConfig(rawConfig, 'test config');
  return scanText({ text, filePath, mode, rules: selectRules(config, []), config });
}
