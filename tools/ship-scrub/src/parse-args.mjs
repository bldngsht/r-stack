import { parseArgs } from 'node:util';
import { UsageError } from './usage-error.mjs';

const OPTIONS = {
  dist: { type: 'string', multiple: true },
  config: { type: 'string' },
  disable: { type: 'string', multiple: true },
  json: { type: 'boolean', default: false },
  'list-rules': { type: 'boolean', default: false },
  version: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
};

export function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  const distDirs = values.dist ?? [];
  const scansOnlyDist = positionals.length === 0 && distDirs.length > 0;
  return {
    paths: positionals.length > 0 || scansOnlyDist ? positionals : ['.'],
    distDirs,
    configPath: values.config ?? null,
    disabledRules: splitList(values.disable ?? []),
    json: values.json,
    listRules: values['list-rules'],
    version: values.version,
    help: values.help,
  };
}

function splitList(values) {
  return values
    .flatMap((value) => value.split(','))
    .map((item) => item.trim())
    .filter((item) => item !== '');
}
