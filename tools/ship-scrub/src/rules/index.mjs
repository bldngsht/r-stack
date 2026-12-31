import { UsageError } from '../usage-error.mjs';
import { aiTracesRule } from './ai-traces.mjs';
import { emailsRule } from './emails.mjs';
import { localPathsRule } from './local-paths.mjs';
import { privateHostsRule } from './private-hosts.mjs';
import { sourcemapPathsRule } from './sourcemap-paths.mjs';
import { termsRule } from './terms.mjs';
import { trackerIdsRule } from './tracker-ids.mjs';

// Order matters when two rules match at the same place: the earlier rule's
// finding is kept, so a source map entry is reported once, as a source map path.
export const RULES = [
  sourcemapPathsRule,
  localPathsRule,
  privateHostsRule,
  aiTracesRule,
  emailsRule,
  trackerIdsRule,
  termsRule,
];

export const RULE_IDS = RULES.map((rule) => rule.id);

export function selectRules(config, disabledIds) {
  for (const id of disabledIds) {
    if (!RULE_IDS.includes(id)) {
      throw new UsageError(`--disable: unknown rule "${id}". Known rules: ${RULE_IDS.join(', ')}.`);
    }
  }
  return RULES.filter((rule) => !disabledIds.includes(rule.id) && isEnabled(rule, config));
}

function isEnabled(rule, config) {
  if (rule.id === 'tracker-ids') return config.trackerPattern !== null;
  if (rule.id === 'terms') return config.terms.length > 0 && config.switches.terms !== false;
  return config.switches[rule.id] ?? rule.enabledByDefault;
}
