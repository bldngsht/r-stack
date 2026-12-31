import { findMatches } from '../ranges.mjs';

export const termsRule = {
  id: 'terms',
  enabledByDefault: false,
  description:
    'Words or regular expressions listed under "terms" in the config: names, codenames, client or tool names the project never ships. Whole-word and case-insensitive by default.',
  example: 'export const theme = "bluefinch-dark"; // with "terms": ["bluefinch"]',
  scan: ({ text, config }) =>
    config.terms.flatMap((term) =>
      findMatches(term.regex, text).map((match) => ({ ...match, check: term.kind })),
    ),
};
