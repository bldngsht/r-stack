// Text for --list-rules: each rule group, whether it is on by default, and an example.
export function formatRuleList(rules) {
  const blocks = rules.map((rule) =>
    [
      `${rule.id} (${rule.enabledByDefault ? 'on by default' : 'off until configured'})`,
      `  ${rule.description}`,
      `  example: ${rule.example}`,
    ].join('\n'),
  );
  return `${blocks.join('\n\n')}\n`;
}
