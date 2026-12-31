const MAX_SHOWN_LENGTH = 60;

// One line per finding, then a summary line.
export function formatText(report) {
  const lines = report.findings.map(
    (f) => `${f.file}:${f.line}:${f.column}  ${f.severity}  ${f.rule}/${f.check}  ${shorten(f.text)}`,
  );
  lines.push(summaryLine(report));
  return `${lines.join('\n')}\n`;
}

export function formatJson(report) {
  const output = {
    findings: report.findings.map(({ file, line, column, rule, check, severity, text }) => ({
      file, line, column, rule, check, severity, text,
    })),
    summary: {
      errors: report.errorCount,
      warnings: report.warningCount,
      filesWithFindings: report.filesWithFindings,
      filesScanned: report.filesScanned,
      acceptedByAllowList: report.acceptedCount,
      skippedBinary: report.skipped.binary,
      skippedTooLarge: report.skipped.tooLarge,
    },
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}

export function shorten(text) {
  const flat = text.replace(/\s+/g, ' ');
  return flat.length <= MAX_SHOWN_LENGTH ? flat : `${flat.slice(0, MAX_SHOWN_LENGTH - 3)}...`;
}

function summaryLine(report) {
  const headline =
    report.findings.length === 0
      ? 'No findings.'
      : `${count(report.errorCount, 'error')}, ${count(report.warningCount, 'warning')} in ${count(report.filesWithFindings, 'file')}.`;
  const details = [`${count(report.filesScanned, 'file')} scanned`];
  if (report.acceptedCount > 0) details.push(`${report.acceptedCount} accepted by the allow list`);
  if (report.skipped.binary > 0) details.push(`${count(report.skipped.binary, 'binary file')} skipped`);
  if (report.skipped.tooLarge > 0) details.push(`${count(report.skipped.tooLarge, 'file')} over 10 MB skipped`);
  return `${headline} ${details.join(', ')}.`;
}

function count(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
