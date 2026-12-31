// Finds fenced code blocks and inline code spans in a Markdown file.
// In source mode, a private host inside one of them is a warning: a README
// that tells readers to open a local dev server is documentation, not a leak.

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const INLINE_CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;

export function findMarkdownCodeRanges(text) {
  const ranges = [];
  let offset = 0;
  let openFence = null;
  for (const line of text.split('\n')) {
    if (openFence) {
      const closing = CLOSING_FENCE.exec(line);
      if (closing && closesFence(closing[1], openFence)) {
        ranges.push({ start: openFence.start, end: offset + line.length });
        openFence = null;
      }
    } else {
      const opening = OPENING_FENCE.exec(line);
      if (opening) openFence = { marker: opening[1], start: offset };
      else ranges.push(...inlineCodeRanges(line, offset));
    }
    offset += line.length + 1;
  }
  if (openFence) ranges.push({ start: openFence.start, end: text.length });
  return ranges;
}

function closesFence(marker, openFence) {
  return marker[0] === openFence.marker[0] && marker.length >= openFence.marker.length;
}

function inlineCodeRanges(line, lineOffset) {
  return Array.from(line.matchAll(INLINE_CODE), (match) => ({
    start: lineOffset + match.index,
    end: lineOffset + match.index + match[0].length,
  }));
}

export function isMarkdownFile(filePath) {
  return /\.(?:md|markdown|mdx)$/i.test(filePath);
}
