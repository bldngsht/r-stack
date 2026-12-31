// Helpers for working with { start, end } character ranges and regex matches.

export function findMatches(regex, text) {
  return Array.from(text.matchAll(regex), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: match[0],
  }));
}

export function isInsideRanges(offset, ranges) {
  return ranges.some((range) => offset >= range.start && offset < range.end);
}

// Keeps the earliest, then longest, of any matches that overlap.
export function dropOverlapping(matches) {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const match of sorted) {
    const previous = kept[kept.length - 1];
    if (previous === undefined || match.start >= previous.end) kept.push(match);
  }
  return kept;
}
