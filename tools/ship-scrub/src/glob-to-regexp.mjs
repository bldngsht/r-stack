// Turns a gitignore-style glob into a RegExp tested against a relative path
// that uses forward slashes. A glob without a slash (other than a trailing one)
// matches a name at any depth; a glob with one is anchored to the base folder.
export function compilePathPattern(glob, { matchDescendants = false } = {}) {
  const trimmed = glob.endsWith('/') ? glob.slice(0, -1) : glob;
  const anchored = trimmed.includes('/');
  const body = globBodyToSource(trimmed.startsWith('/') ? trimmed.slice(1) : trimmed);
  const prefix = anchored ? '^' : '^(?:.*/)?';
  const suffix = matchDescendants ? '(?:/.*)?$' : '$';
  return new RegExp(prefix + body + suffix);
}

function globBodyToSource(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*' && isWholeSegment(glob, i)) {
      const followedBySlash = glob[i + 2] === '/';
      source += followedBySlash ? '(?:.*/)?' : '.*';
      i += followedBySlash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[' && glob.indexOf(']', i + 2) !== -1) {
      const close = glob.indexOf(']', i + 2);
      source += characterClass(glob.slice(i + 1, close));
      i = close;
    } else if (char === '\\' && i + 1 < glob.length) {
      source += escapeRegExp(glob[i + 1]);
      i += 1;
    } else {
      source += escapeRegExp(char);
    }
  }
  return source;
}

function isWholeSegment(glob, index) {
  const startsSegment = index === 0 || glob[index - 1] === '/';
  const endsSegment = index + 2 === glob.length || glob[index + 2] === '/';
  return startsSegment && endsSegment;
}

function characterClass(body) {
  const negated = body.startsWith('!');
  const members = (negated ? body.slice(1) : body).replace(/[\\\]]/g, '\\$&');
  return `[${negated ? '^' : ''}${members}]`;
}

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
