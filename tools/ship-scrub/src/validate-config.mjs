import { compilePathPattern, escapeRegExp } from './glob-to-regexp.mjs';
import { RULE_IDS } from './rules/index.mjs';
import { DEFAULT_PLACEHOLDER_NAMES } from './rules/local-paths.mjs';
import { UsageError } from './usage-error.mjs';

const TOP_LEVEL_KEYS = ['rules', 'terms', 'allow', 'placeholderNames'];
const TERM_KEYS = ['word', 'regex', 'caseSensitive', 'wholeWord'];
const ALLOW_KEYS = ['path', 'text', 'rule', 'reason'];

// Letters, digits, underscore and accented Latin letters (U+00C0 to U+024F)
// count as part of a word.
const WORD_CHAR = '[\\w\\xC0-\\u024F]';

// Checks a parsed config object and returns it in the shape the scanner uses.
// Every problem throws a UsageError that names the config and the field.
export function validateConfig(raw, source) {
  const fail = (message) => {
    throw new UsageError(`${source}: ${message}`);
  };
  if (!isPlainObject(raw)) fail('the config must be a JSON object.');
  rejectUnknownKeys(raw, TOP_LEVEL_KEYS, 'the config', fail);
  const { switches, trackerPattern } = validateRuleSwitches(raw.rules ?? {}, fail);
  return {
    switches,
    trackerPattern,
    terms: validateTerms(raw.terms ?? [], fail),
    allow: validateAllow(raw.allow ?? [], fail),
    placeholderNames: validatePlaceholderNames(raw.placeholderNames ?? [], fail),
  };
}

// The config's names are added to the defaults, never replace them.
function validatePlaceholderNames(names, fail) {
  if (!Array.isArray(names) || !names.every(isNonEmptyString)) {
    fail('"placeholderNames" must be an array of non-empty strings, such as ["me", "your-name"].');
  }
  return new Set([...DEFAULT_PLACEHOLDER_NAMES, ...names].map((name) => name.trim().toLowerCase()));
}

function validateRuleSwitches(rules, fail) {
  if (!isPlainObject(rules)) fail('"rules" must be an object such as { "emails": false }.');
  const switches = {};
  let trackerPattern = null;
  for (const [id, value] of Object.entries(rules)) {
    if (!RULE_IDS.includes(id)) fail(`"rules" names an unknown rule "${id}". Known rules: ${RULE_IDS.join(', ')}.`);
    if (id === 'tracker-ids') {
      trackerPattern = validateTrackerSwitch(value, fail);
      switches[id] = trackerPattern !== null;
    } else if (typeof value === 'boolean') {
      switches[id] = value;
    } else {
      fail(`"rules.${id}" must be true or false.`);
    }
  }
  return { switches, trackerPattern };
}

function validateTrackerSwitch(value, fail) {
  if (value === false) return null;
  const hint = 'Example: "tracker-ids": { "pattern": "\\\\bPROJ-\\\\d+\\\\b" }.';
  if (!isPlainObject(value)) fail(`"rules.tracker-ids" must be false or an object with a "pattern". ${hint}`);
  rejectUnknownKeys(value, ['pattern'], '"rules.tracker-ids"', fail);
  if (!isNonEmptyString(value.pattern)) fail(`"rules.tracker-ids.pattern" must be a non-empty string. ${hint}`);
  return compileUserRegex(value.pattern, 'g', '"rules.tracker-ids.pattern"', fail);
}

function validateTerms(terms, fail) {
  if (!Array.isArray(terms)) fail('"terms" must be an array of words or { "regex": "..." } objects.');
  return terms.map((term, index) => validateTerm(term, `"terms[${index}]"`, fail));
}

function validateTerm(term, label, fail) {
  if (isNonEmptyString(term)) return buildTerm({ word: term }, label, fail);
  if (!isPlainObject(term)) fail(`${label} must be a non-empty string or an object with "word" or "regex".`);
  rejectUnknownKeys(term, TERM_KEYS, label, fail);
  const hasWord = term.word !== undefined;
  const hasRegex = term.regex !== undefined;
  if (hasWord === hasRegex) fail(`${label} needs exactly one of "word" or "regex".`);
  if (!isNonEmptyString(hasWord ? term.word : term.regex)) fail(`${label}: "${hasWord ? 'word' : 'regex'}" must be a non-empty string.`);
  for (const flag of ['caseSensitive', 'wholeWord']) {
    if (term[flag] !== undefined && typeof term[flag] !== 'boolean') fail(`${label}: "${flag}" must be true or false.`);
  }
  return buildTerm(term, label, fail);
}

function buildTerm({ word, regex, caseSensitive = false, wholeWord = true }, label, fail) {
  const body = word !== undefined ? escapeRegExp(word) : regex;
  const source = wholeWord ? `(?<!${WORD_CHAR})(?:${body})(?!${WORD_CHAR})` : body;
  const flags = caseSensitive ? 'g' : 'gi';
  const kind = word !== undefined ? 'word' : 'regex';
  return { kind, regex: compileUserRegex(source, flags, label, fail) };
}

function validateAllow(allow, fail) {
  if (!Array.isArray(allow)) fail('"allow" must be an array of { "path" or "text", "reason" } objects.');
  return allow.map((entry, index) => validateAllowEntry(entry, `"allow[${index}]"`, fail));
}

function validateAllowEntry(entry, label, fail) {
  if (!isPlainObject(entry)) fail(`${label} must be an object with "path" or "text" and a "reason".`);
  rejectUnknownKeys(entry, ALLOW_KEYS, label, fail);
  if (!isNonEmptyString(entry.reason)) {
    fail(`${label} needs a "reason": one sentence saying why this finding is acceptable.`);
  }
  if (entry.path === undefined && entry.text === undefined) {
    fail(`${label} needs "path" (a file glob), "text" (an exact finding), or both.`);
  }
  for (const key of ['path', 'text', 'rule']) {
    if (entry[key] !== undefined && !isNonEmptyString(entry[key])) fail(`${label}: "${key}" must be a non-empty string.`);
  }
  if (entry.rule !== undefined && !RULE_IDS.includes(entry.rule)) {
    fail(`${label}: unknown rule "${entry.rule}". Known rules: ${RULE_IDS.join(', ')}.`);
  }
  return {
    pathRegex: entry.path === undefined ? null : compilePathPattern(entry.path, { matchDescendants: true }),
    text: entry.text ?? null,
    rule: entry.rule ?? null,
    reason: entry.reason.trim(),
  };
}

function compileUserRegex(source, flags, label, fail) {
  let regex;
  try {
    regex = new RegExp(source, flags);
  } catch (error) {
    fail(`${label} is not a valid regular expression: ${error.message}`);
  }
  if (new RegExp(source, flags.replace('g', '')).test('')) {
    fail(`${label} matches empty text, so it would match everywhere.`);
  }
  return regex;
}

function rejectUnknownKeys(object, allowedKeys, label, fail) {
  for (const key of Object.keys(object)) {
    if (!allowedKeys.includes(key)) fail(`${label} has an unknown key "${key}". Allowed keys: ${allowedKeys.join(', ')}.`);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}
