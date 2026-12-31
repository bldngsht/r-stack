import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { stripByteOrderMark } from './read-text-file.mjs';
import { UsageError } from './usage-error.mjs';
import { validateConfig } from './validate-config.mjs';

export const DEFAULT_CONFIG_NAME = 'ship-scrub.config.json';

// Loads --config when given, else ship-scrub.config.json from the working
// folder when it exists, else an empty config. Allow-list paths are relative
// to the folder that holds the config file.
export async function loadConfig({ configPath, cwd }) {
  const shownName = configPath ?? DEFAULT_CONFIG_NAME;
  const file = path.resolve(cwd, shownName);
  const content = await readConfigFile(file, shownName, configPath !== null);
  if (content === null) {
    return { config: validateConfig({}, 'default config'), file: null, baseDir: cwd };
  }
  let raw;
  try {
    raw = JSON.parse(stripByteOrderMark(content));
  } catch (error) {
    throw new UsageError(`${shownName}: not valid JSON (${error.message}).`);
  }
  return { config: validateConfig(raw, shownName), file, baseDir: path.dirname(file) };
}

async function readConfigFile(file, shownName, isExplicit) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' && !isExplicit) return null;
    if (error.code === 'ENOENT') throw new UsageError(`config file not found: ${shownName}`);
    throw new UsageError(`cannot read config file ${shownName}: ${error.message}`);
  }
}
