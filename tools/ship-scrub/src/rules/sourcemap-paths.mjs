import { findLocalPaths } from './local-paths.mjs';

const INLINE_SOURCE_MAP = /sourceMappingURL=data:application\/json;(?:charset=[\w-]+;)?base64,([A-Za-z0-9+/=]+)/g;

export const sourcemapPathsRule = {
  id: 'sourcemap-paths',
  enabledByDefault: true,
  description:
    'Source maps (.map files and inline base64 maps) whose "sources" or "sourceRoot" point at a local machine.',
  example: '{"version":3,"sources":["/home/dana/site/src/app.js"],"mappings":"AAAA"}',
  scan({ text, filePath, config }) {
    const { placeholderNames } = config;
    const findings = filePath.toLowerCase().endsWith('.map') ? findingsInMapFile(text, placeholderNames) : [];
    for (const match of text.matchAll(INLINE_SOURCE_MAP)) {
      findings.push(...findingsInInlineMap(match, placeholderNames));
    }
    return findings;
  },
};

function findingsInMapFile(text, placeholderNames) {
  const map = parseJson(text);
  if (map === null) return [];
  return localSources(map, placeholderNames).map((source) => {
    const quoted = text.indexOf(JSON.stringify(source));
    const start = quoted === -1 ? 0 : quoted + 1;
    return { start, end: start + source.length, text: source, check: 'map-file' };
  });
}

function findingsInInlineMap(match, placeholderNames) {
  const map = parseJson(Buffer.from(match[1], 'base64').toString('utf8'));
  if (map === null) return [];
  return localSources(map, placeholderNames).map((source) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: source,
    check: 'inline-map',
  }));
}

function localSources(map, placeholderNames) {
  const entries = [];
  if (typeof map.sourceRoot === 'string') entries.push(map.sourceRoot);
  if (Array.isArray(map.sources)) entries.push(...map.sources.filter((source) => typeof source === 'string'));
  return entries.filter((entry) => entry.startsWith('file:') || findLocalPaths(entry, placeholderNames).length > 0);
}

// A file that only looks like a source map is not one; it gets no findings here.
function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
