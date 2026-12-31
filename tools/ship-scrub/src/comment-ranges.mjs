import path from 'node:path';

// Finds the comments in a file so that checks meant for comments only
// (tool names, notes to an assistant) leave visible text and code alone.
// The scanners are deliberately small: they skip strings so that "//" inside
// a URL is not a comment, but they do not parse regex literals or templates.

const SLASH_COMMENT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.scss', '.less',
  '.java', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.go', '.rs', '.swift', '.kt',
  '.scala', '.dart', '.php', '.jsonc', '.json5',
]);
const BLOCK_COMMENT_ONLY_EXTENSIONS = new Set(['.css']);
const MARKUP_EXTENSIONS = new Set([
  '.html', '.htm', '.xhtml', '.xml', '.svg', '.md', '.markdown', '.mdx', '.vue', '.svelte', '.astro',
]);
const HASH_COMMENT_EXTENSIONS = new Set([
  '.py', '.sh', '.bash', '.zsh', '.rb', '.pl', '.r', '.ps1', '.yml', '.yaml', '.toml',
  '.ini', '.cfg', '.conf', '.env', '.mk', '.gitignore', '.dockerignore',
]);
const HASH_COMMENT_FILE_NAMES = new Set(['dockerfile', 'makefile', '.env', '.gitignore', '.npmignore']);

export function findCommentRanges(text, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath).toLowerCase();
  if (SLASH_COMMENT_EXTENSIONS.has(extension)) return scanCodeComments(text, 0, text.length, true);
  if (BLOCK_COMMENT_ONLY_EXTENSIONS.has(extension)) return scanCodeComments(text, 0, text.length, false);
  if (MARKUP_EXTENSIONS.has(extension)) return scanMarkupComments(text);
  if (HASH_COMMENT_EXTENSIONS.has(extension) || HASH_COMMENT_FILE_NAMES.has(name) || name.startsWith('.env.')) {
    return scanHashComments(text);
  }
  return [];
}

function scanCodeComments(text, from, to, allowLineComments) {
  const ranges = [];
  let i = from;
  while (i < to) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close === -1 || close + 2 > to ? to : close + 2;
      ranges.push({ start: i, end });
      i = end;
    } else if (allowLineComments && char === '/' && next === '/') {
      const end = lineEnd(text, i, to);
      ranges.push({ start: i, end });
      i = end;
    } else if (char === '"' || char === "'" || char === '`') {
      i = skipString(text, i, to);
    } else {
      i += 1;
    }
  }
  return ranges;
}

// An unclosed quote ends at the line break, so one stray apostrophe
// cannot hide the rest of the file.
function skipString(text, start, to) {
  const quote = text[start];
  let i = start + 1;
  while (i < to) {
    const char = text[i];
    if (char === '\\') i += 2;
    else if (char === quote) return i + 1;
    else if (char === '\n' && quote !== '`') return i + 1;
    else i += 1;
  }
  return to;
}

function lineEnd(text, from, to) {
  const newline = text.indexOf('\n', from);
  return newline === -1 || newline > to ? to : newline;
}

function scanMarkupComments(text) {
  const ranges = [];
  for (const match of text.matchAll(/<!--[\s\S]*?(?:-->|$(?![\s\S]))/g)) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  for (const block of embeddedBlocks(text, 'script')) {
    ranges.push(...scanCodeComments(text, block.start, block.end, true));
  }
  for (const block of embeddedBlocks(text, 'style')) {
    ranges.push(...scanCodeComments(text, block.start, block.end, false));
  }
  return ranges;
}

function embeddedBlocks(text, tag) {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'gi');
  return Array.from(text.matchAll(pattern), (match) => {
    const start = match.index + match[0].indexOf('>') + 1;
    return { start, end: start + match[1].length };
  });
}

// A "#" starts a comment at the beginning of a line or after whitespace,
// so colors such as "#fff" and URL fragments are not comments.
function scanHashComments(text) {
  return Array.from(text.matchAll(/(?<=^|\s)#.*$/gm), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}
