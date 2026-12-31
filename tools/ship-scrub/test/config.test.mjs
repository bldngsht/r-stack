import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../src/usage-error.mjs';
import { validateConfig } from '../src/validate-config.mjs';

function assertRejected(raw, expectedMessage) {
  assert.throws(() => validateConfig(raw, 'ship-scrub.config.json'), (error) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, expectedMessage);
    return true;
  });
}

test('accepts a full config and normalizes it', () => {
  const config = validateConfig(
    {
      rules: { emails: false, 'tracker-ids': { pattern: String.raw`\bOPS-\d+\b` } },
      terms: ['bluefinch', { regex: 'falcon\\d', caseSensitive: true }],
      allow: [{ path: 'docs/**', reason: 'Docs show sample output.' }],
      placeholderNames: ['Me'],
    },
    'test',
  );
  assert.equal(config.switches.emails, false);
  assert.equal(config.trackerPattern.test('see OPS-7'), true);
  assert.deepEqual(config.terms.map((term) => term.kind), ['word', 'regex']);
  assert.equal(config.allow[0].pathRegex.test('docs/a/b.md'), true);
  assert.ok(config.placeholderNames.has('me') && config.placeholderNames.has('username'));
});

test('rejects placeholderNames that are not a list of names', () => {
  assertRejected({ placeholderNames: 'me' }, /"placeholderNames" must be an array of non-empty strings/);
});

test('rejects an allow entry without a reason', () => {
  assertRejected({ allow: [{ path: 'docs/**' }] }, /"allow\[0\]" needs a "reason"/);
});

test('rejects an allow entry with neither path nor text', () => {
  assertRejected({ allow: [{ reason: 'because' }] }, /needs "path" \(a file glob\), "text"/);
});

test('rejects unknown keys and unknown rules', () => {
  assertRejected({ term: ['x'] }, /unknown key "term"/);
  assertRejected({ rules: { secrets: false } }, /unknown rule "secrets"/);
});

test('rejects a tracker-ids switch without a pattern', () => {
  assertRejected({ rules: { 'tracker-ids': true } }, /must be false or an object with a "pattern"/);
});

test('rejects invalid and empty-matching regular expressions', () => {
  assertRejected({ terms: [{ regex: 'a(b' }] }, /"terms\[0\]" is not a valid regular expression/);
  assertRejected({ terms: [{ regex: 'x*', wholeWord: false }] }, /matches empty text/);
});
