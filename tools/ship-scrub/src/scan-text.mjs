import { findCommentRanges } from './comment-ranges.mjs';
import { findMarkdownCodeRanges, isMarkdownFile } from './markdown-code-ranges.mjs';
import { dropOverlapping, isInsideRanges } from './ranges.mjs';
import { createPositionLookup } from './text-positions.mjs';

// Runs the selected rules over one file's text and returns its findings with
// line, column and severity. Mode is "source" or "dist".
export function scanText({ text, filePath, mode, rules, config }) {
  const context = createRuleContext(text, filePath, config);
  const matches = rules.flatMap((rule) =>
    dropOverlapping(rule.scan(context)).map((match) => ({ ...match, rule: rule.id })),
  );
  const positionOf = createPositionLookup(text);
  const documentationCode = mode === 'source' && isMarkdownFile(filePath) ? findMarkdownCodeRanges(text) : [];
  return keepFirstAtEachOffset(matches).map((match) => ({
    ...positionOf(match.start),
    rule: match.rule,
    check: match.check,
    severity: severityOf(match, mode, documentationCode),
    text: match.text,
  }));
}

// Comment ranges are computed only if a rule asks for them.
function createRuleContext(text, filePath, config) {
  let commentRanges = null;
  return {
    text,
    filePath,
    config,
    get commentRanges() {
      commentRanges ??= findCommentRanges(text, filePath);
      return commentRanges;
    },
  };
}

function keepFirstAtEachOffset(matches) {
  const seen = new Set();
  return matches.filter((match) => {
    if (seen.has(match.start)) return false;
    seen.add(match.start);
    return true;
  });
}

// In source mode, a private host in a Markdown code block and a match a rule
// marks as soft (a drive path outside any home folder) are warnings.
// Everything else, and everything in --dist mode, is an error.
function severityOf(match, mode, documentationCode) {
  if (mode !== 'source') return 'error';
  const isDocumentedHost = match.rule === 'private-hosts' && isInsideRanges(match.start, documentationCode);
  return isDocumentedHost || match.softInSource ? 'warning' : 'error';
}
