import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAllowList } from '../src/allow-list.mjs';
import { validateConfig } from '../src/validate-config.mjs';

const findings = [
  { rule: 'emails', text: 'hello@shop.dev', allowPath: 'src/footer.html' },
  { rule: 'emails', text: 'alex@mailbox.dev', allowPath: 'src/footer.html' },
  { rule: 'local-paths', text: 'C:\\Users\\alex\\x', allowPath: 'docs/setup.md' },
  { rule: 'private-hosts', text: 'http://localhost:8080', allowPath: 'docs/setup.md' },
];

function allowOf(allow) {
  return validateConfig({ allow }, 'test').allow;
}

test('an exact text entry accepts only that finding', () => {
  const { reported, acceptedCount } = applyAllowList(findings, allowOf([{ text: 'hello@shop.dev', reason: 'Public address.' }]));
  assert.equal(acceptedCount, 1);
  assert.equal(reported.length, 3);
});

test('a path glob accepts every finding in matching files', () => {
  const { reported } = applyAllowList(findings, allowOf([{ path: 'docs', reason: 'Setup guide for contributors.' }]));
  assert.deepEqual(reported.map((f) => f.allowPath), ['src/footer.html', 'src/footer.html']);
});

test('a rule narrows a path entry to one rule group', () => {
  const allow = allowOf([{ path: 'docs/*.md', rule: 'private-hosts', reason: 'Dev server instructions.' }]);
  const { reported } = applyAllowList(findings, allow);
  assert.deepEqual(reported.map((f) => f.rule), ['emails', 'emails', 'local-paths']);
});
