import { findMatches } from '../ranges.mjs';

export const trackerIdsRule = {
  id: 'tracker-ids',
  enabledByDefault: false,
  description:
    'Issue-tracker ids such as PROJ-123. Off until the config sets "rules": { "tracker-ids": { "pattern": "..." } }.',
  example: '// Fixes PROJ-123 from the sprint board',
  scan: ({ text, config }) =>
    findMatches(config.trackerPattern, text).map((match) => ({ ...match, check: 'id' })),
};
