// Splits findings into those still reported and those an allow entry accepts.
// An entry accepts a finding when every field it sets matches: "rule" the
// rule group, "text" the exact matched text, "path" the file's path relative
// to the config folder.
export function applyAllowList(findings, allow) {
  const reported = [];
  let acceptedCount = 0;
  for (const finding of findings) {
    if (allow.some((entry) => accepts(entry, finding))) acceptedCount += 1;
    else reported.push(finding);
  }
  return { reported, acceptedCount };
}

function accepts(entry, finding) {
  if (entry.rule !== null && entry.rule !== finding.rule) return false;
  if (entry.text !== null && entry.text !== finding.text) return false;
  if (entry.pathRegex !== null && !entry.pathRegex.test(finding.allowPath)) return false;
  return true;
}
