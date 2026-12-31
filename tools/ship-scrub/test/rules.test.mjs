import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { scan } from './helpers.mjs';

const summarize = (findings) => findings.map((f) => `${f.rule}/${f.check} ${f.severity} ${f.text}`);

describe('local-paths', () => {
  test('a home folder with a real name is an error on Windows, macOS, Linux, WSL and ~name', () => {
    const text = [
      'const a = "C:\\Users\\dana\\site\\a.png";',
      String.raw`{"root":"C:\\Users\\dana\\site\\"}`,
      "import x from '/Users/dana/site/x.js';",
      '# built in /home/dana/site/dist',
      'cd /mnt/c/Users/dana/site',
      'cp out ~dana/site/',
    ].join('\n');
    assert.deepEqual(
      scan(text, 'a.js').map((f) => `${f.check} ${f.severity}`),
      Array(6).fill('home-folder error'),
    );
  });

  test('ignores placeholder names, and the config can add more', () => {
    const text = 'C:\\Users\\<name>\\site\\ C:\\Users\\...\\x /Users/you/site/ /home/alex/site/ ~jane/site/ /home/me/site/\n';
    assert.deepEqual(summarize(scan(text, 'notes.txt')), ['local-paths/home-folder error /home/me/site/']);
    assert.deepEqual(scan(text, 'notes.txt', { placeholderNames: ['me'] }), []);
  });

  test('another drive path is a warning in source mode and an error in dist mode', () => {
    const text = 'const root = "D:\\work\\app\\src";\n';
    assert.deepEqual(summarize(scan(text, 'a.js', {}, 'source')), ['local-paths/drive-path warning D:\\work\\app\\src']);
    assert.equal(scan(text, 'a.js', {}, 'dist')[0].severity, 'error');
  });

  test('ignores URL paths, bundler ~imports, minified regex literals and Windows system folders', () => {
    const text = [
      'const u = "https://example.com/home/dana/page"; const r = {e:/a\\/b/};',
      'const s = "C:\\Windows\\System32\\cmd.exe"; const t = "C:\\Users\\Public\\x\\";',
      '@import "~bootstrap/scss/bootstrap";',
    ].join('\n');
    assert.deepEqual(scan(text, 'a.js'), []);
  });
});

describe('private-hosts', () => {
  test('finds loopback URLs, private IPs, tailnet and .local hosts', () => {
    const text = [
      'fetch("http://localhost:3000/api");',
      'const db = "192.168.1.20";',
      'const nas = "https://nas.local/share";',
      'const box = "laptop.tailnet-1234.ts.net";',
    ].join('\n');
    assert.deepEqual(
      scan(text, 'a.js').map((f) => f.check),
      ['loopback', 'private-ip', 'local-domain', 'tailnet'],
    );
  });

  test('ignores hosts in documentation URL paths and bare hostname checks in code', () => {
    const text = [
      'const docs = "https://example.com/guides/localhost-setup";',
      "if (location.hostname === 'localhost') debug();",
    ].join('\n');
    assert.deepEqual(scan(text, 'a.js'), []);
  });

  test('finds a bare localhost inside a comment', () => {
    assert.deepEqual(summarize(scan('// works on localhost only\n', 'a.js')), [
      'private-hosts/loopback error localhost',
    ]);
  });

  test('a Markdown code block is a warning in source mode and an error in dist mode', () => {
    const readme = '# Start\n\n```sh\nopen http://localhost:5173\n```\n';
    assert.equal(scan(readme, 'README.md', {}, 'source')[0].severity, 'warning');
    assert.equal(scan(readme, 'README.md', {}, 'dist')[0].severity, 'error');
  });
});

describe('ai-traces', () => {
  test('finds tool names, assistant talk and named TODOs in comments', () => {
    const text = [
      '/* Claude wrote this helper */',
      '// Updated as the user asked; the rest of the code is unchanged.',
      '// TODO(alex): remove before launch',
    ].join('\n');
    assert.deepEqual(
      scan(text, 'a.js').map((f) => f.check),
      ['tool-name', 'assistant-talk', 'assistant-talk', 'todo-names-person'],
    );
  });

  test('leaves tool names in visible text and strings alone', () => {
    const text = '<p>Export your chats from ChatGPT.</p>\n<script>const label = "Copilot // beta";</script>\n';
    assert.deepEqual(scan(text, 'index.html'), []);
  });

  test('finds attribution lines anywhere', () => {
    const text = 'Release notes\n\nGenerated with Claude Code\n';
    assert.deepEqual(summarize(scan(text, 'CHANGES.txt')), ['ai-traces/attribution error Generated with Claude Code']);
  });
});

describe('emails', () => {
  test('finds a personal address and ignores reserved domains and file names', () => {
    const text = 'a = "alex.doe@mailbox.dev"; b = "someone@example.com"; c = "logo@2x.png"; d = "git@github.com:org/repo";';
    assert.deepEqual(summarize(scan(text, 'a.js')), ['emails/address error alex.doe@mailbox.dev']);
  });
});

describe('sourcemap-paths', () => {
  test('reports a local path in a .map file once, as a source map finding', () => {
    const map = JSON.stringify({ version: 3, sources: ['/home/dana/site/src/app.js', 'webpack:///./src/b.js'], mappings: 'AAAA' });
    assert.deepEqual(summarize(scan(map, 'app.js.map')), [
      'sourcemap-paths/map-file error /home/dana/site/src/app.js',
    ]);
  });

  test('decodes an inline base64 source map', () => {
    const map = JSON.stringify({ version: 3, sourceRoot: 'file:///C:/Users/dana/site/', sources: ['a.ts'], mappings: '' });
    const text = `run();\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n`;
    assert.deepEqual(scan(text, 'a.js').map((f) => `${f.check} ${f.text}`), ['inline-map file:///C:/Users/dana/site/']);
  });
});

describe('tracker-ids', () => {
  test('is off until a pattern is configured', () => {
    const text = '// Fixes PROJ-123\n';
    assert.deepEqual(scan(text, 'a.js'), []);
    const config = { rules: { 'tracker-ids': { pattern: String.raw`\bPROJ-\d+\b` } } };
    assert.deepEqual(summarize(scan(text, 'a.js', config)), ['tracker-ids/id error PROJ-123']);
  });
});

describe('terms', () => {
  test('matches words whole-word and case-insensitively, and regex terms', () => {
    const config = { terms: ['bluefinch', { regex: 'project[- ]?falcon' }] };
    const text = 'Bluefinch theme; bluefinches; Project-Falcon launch';
    assert.deepEqual(summarize(scan(text, 'notes.txt', config)), [
      'terms/word error Bluefinch',
      'terms/regex error Project-Falcon',
    ]);
  });
});
