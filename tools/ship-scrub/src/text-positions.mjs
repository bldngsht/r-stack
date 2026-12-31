// Converts character offsets into 1-based line and column numbers.
export function createPositionLookup(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  return (offset) => {
    const lineIndex = lastStartAtOrBefore(lineStarts, offset);
    return { line: lineIndex + 1, column: offset - lineStarts[lineIndex] + 1 };
  };
}

function lastStartAtOrBefore(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}
