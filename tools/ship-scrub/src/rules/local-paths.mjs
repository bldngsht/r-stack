import { findMatches } from '../ranges.mjs';

// Names that stand in for "your user name" in documentation. A home path with
// one of them leaks nothing. The config's "placeholderNames" adds to this list.
export const DEFAULT_PLACEHOLDER_NAMES = ['<name>', 'you', 'user', 'username', 'example', 'alex', 'jane', 'john'];

// Accounts the operating system creates; they name no person.
const SYSTEM_ACCOUNTS = new Set(['public', 'default', 'default user', 'all users', 'shared']);

// A Windows home folder: X:\Users\<name>. The separator must stay the same
// through the path (\, \\ as escaped in JSON or JS, or /).
const WINDOWS_HOME = new RegExp(
  String.raw`(?<![A-Za-z0-9])[A-Za-z]:(\\{1,2}|/)(?:Users|Documents and Settings)\1(?<name>[^\\/\s"'\`|:*?]+)(?:\1[^\\/\s"'\`<>|:*?]*)*`,
  'gi',
);

// A macOS, Linux or WSL home folder followed by something inside it.
// "/Users" and "/home" are matched only at the start of a path, never in the
// middle of a URL such as https://example.com/home/.
const UNIX_HOME = /(?<![\w.~-])(?:\/mnt\/[a-z])?\/(?:Users|home)\/(?<name>[\w.<>-]+)\/[^\s"'`<>)\]]*/g;

// "~name/..." as a shell expands it. Only after whitespace, "=" or the start of
// a line, because bundlers use quoted "~package/..." imports.
const TILDE_HOME = /(?<=^|[\s=])~(?<name>[A-Za-z][\w.-]*)\/[^\s"'`<>)\]]*/gm;

// Any other Windows drive path with at least one folder. Keeping the separator
// the same through the path keeps minified code such as {e:/a\/b/} out.
const PATH_SEGMENT = String.raw`[^\\/\s"'\`<>|:*?]+`;
const DRIVE_PATH = new RegExp(
  String.raw`(?<![A-Za-z0-9])[A-Za-z]:(\\{1,2}|/)(?:${PATH_SEGMENT}\1)+(?:${PATH_SEGMENT})?`,
  'g',
);
const HOME_OR_SYSTEM_PREFIX =
  /^[A-Za-z]:(?:\\{1,2}|\/)(?:users|documents and settings|windows|programdata)(?:\\|\/|$)/i;

export const localPathsRule = {
  id: 'local-paths',
  enabledByDefault: true,
  description:
    'Paths inside a user home folder (Windows, macOS, Linux, WSL, ~name) are errors because they leak a name. Other absolute drive paths are warnings in source mode and errors with --dist.',
  example: 'const assets = "C:\\Users\\dana\\projects\\site\\assets";',
  scan: ({ text, config }) => findLocalPaths(text, config.placeholderNames),
};

export function findLocalPaths(text, placeholderNames) {
  const namesAPerson = (match) => isPersonName(match.groups.name, placeholderNames);
  const homePaths = [WINDOWS_HOME, UNIX_HOME, TILDE_HOME].flatMap((regex) =>
    findNamedMatches(regex, text).filter(namesAPerson).map(({ groups, ...match }) => ({ ...match, check: 'home-folder' })),
  );
  const drivePaths = findMatches(DRIVE_PATH, text)
    .filter((match) => !HOME_OR_SYSTEM_PREFIX.test(match.text))
    .map((match) => ({ ...match, check: 'drive-path', softInSource: true }));
  return [...homePaths, ...drivePaths];
}

// A "name" with no letter or digit, such as "..." in C:\Users\...\, is an ellipsis.
function isPersonName(name, placeholderNames) {
  const lowered = name.toLowerCase();
  const hasLetterOrDigit = /[\p{L}\p{N}]/u.test(name);
  return hasLetterOrDigit && !placeholderNames.has(lowered) && !SYSTEM_ACCOUNTS.has(lowered);
}

function findNamedMatches(regex, text) {
  return Array.from(text.matchAll(regex), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: match[0],
    groups: match.groups,
  }));
}
