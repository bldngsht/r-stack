import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { makeTempDir, removeDir, runCli, writeAllowConfig, writeFiles, writeTraceFixture } from './helpers.mjs';

const ALL_RULE_GROUPS = ['ai-traces', 'emails', 'local-paths', 'private-hosts', 'sourcemap-paths', 'terms', 'tracker-ids'];

describe('a folder with one trace of each kind', () => {
  let dir;
  before(() => {
    dir = makeTempDir();
    writeTraceFixture(dir);
    writeAllowConfig(dir);
  });
  after(() => removeDir(dir));

  test('reports every rule group and exits 1', () => {
    const result = runCli(['--json', 'src', 'dist'], dir);
    assert.equal(result.code, 1, result.stderr);
    const rules = new Set(JSON.parse(result.stdout).findings.map((f) => f.rule));
    assert.deepEqual([...rules].sort(), ALL_RULE_GROUPS);
  });

  test('prints file:line:column, rule and text, then a summary', () => {
    const result = runCli(['src/api.js'], dir);
    assert.equal(result.stdout, [
      'src/api.js:1:25  error  private-hosts/loopback  http://localhost:3000',
      '1 error, 0 warnings in 1 file. 1 file scanned.',
      '',
    ].join('\n'));
  });

  test('exits 0 when the allow list accepts every finding', () => {
    const result = runCli(['--config', 'allow.config.json'], dir);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /^No findings\. 7 files scanned, \d+ accepted by the allow list\.\n$/);
  });

  test('--disable switches a rule group off', () => {
    const result = runCli(['--json', '--disable', 'emails,terms', 'src/contact.js', 'src/theme.js'], dir);
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout).findings, []);
  });
});

describe('file selection', () => {
  let dir;
  before(() => {
    dir = makeTempDir();
    writeFiles(dir, {
      '.gitignore': 'dist/\n*.log\n',
      'dist/app.js': 'const api = "http://10.0.0.5/api";\n',
      'debug.log': 'GET http://localhost:3000\n',
      'node_modules/pkg/index.js': 'const p = "/home/alex/pkg/";\n',
      'image.dat': Buffer.from([0x00, 0x01, 0x6c, 0x6f]),
      'index.js': 'export const clean = true;\n',
    });
  });
  after(() => removeDir(dir));

  test('respects .gitignore and skips node_modules and binary files', () => {
    const result = runCli([], dir);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.stdout, 'No findings. 2 files scanned, 1 binary file skipped.\n');
  });

  test('--dist scans a build folder even when .gitignore lists it', () => {
    const result = runCli(['--dist', 'dist'], dir);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^dist\/app\.js:1:21 {2}error {2}private-hosts\/private-ip {2}10\.0\.0\.5$/m);
  });
});

describe('exit code 2', () => {
  let dir;
  before(() => {
    dir = makeTempDir();
    writeFiles(dir, {
      'bad.json': '{ "allow": [ { "path": "docs/**" } ] }',
      'broken.json': '{ "terms": [',
    });
  });
  after(() => removeDir(dir));

  test('on a config that fails validation', () => {
    const result = runCli(['--config', 'bad.json'], dir);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /^ship-scrub: bad\.json: "allow\[0\]" needs a "reason"/);
  });

  test('on a config that is not JSON', () => {
    const result = runCli(['--config', 'broken.json'], dir);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /broken\.json: not valid JSON/);
  });

  test('on an unknown option, a missing path or a missing config', () => {
    assert.equal(runCli(['--fast'], dir).code, 2);
    assert.match(runCli(['no-such-folder'], dir).stderr, /path not found: no-such-folder/);
    assert.match(runCli(['--config', 'none.json'], dir).stderr, /config file not found: none\.json/);
  });
});

test('--list-rules prints every rule group with an example', () => {
  const result = runCli(['--list-rules'], process.cwd());
  assert.equal(result.code, 0);
  for (const id of ALL_RULE_GROUPS) assert.match(result.stdout, new RegExp(`^${id} \\(`, 'm'));
  assert.equal(result.stdout.match(/^ {2}example: /gm).length, ALL_RULE_GROUPS.length);
});
