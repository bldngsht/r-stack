import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isIgnored, readGitignoreLayer } from './gitignore.mjs';

const ALWAYS_SKIPPED_DIRS = new Set(['.git', 'node_modules']);

// Lists the files under a path. A path that is a file is returned as is,
// even when .gitignore would exclude it, because it was named on purpose.
// Symbolic links are not followed, so a link loop cannot hang the scan.
export async function collectFiles(root, { useGitignore }) {
  const info = await stat(root);
  if (info.isFile()) return [root];
  const layers = useGitignore ? await ancestorGitignoreLayers(root) : [];
  const files = [];
  await walk(root, layers, useGitignore, files);
  return files;
}

async function walk(dir, parentLayers, useGitignore, files) {
  const ownLayer = useGitignore ? await readGitignoreLayer(dir) : null;
  const layers = ownLayer ? [...parentLayers, ownLayer] : parentLayers;
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (ALWAYS_SKIPPED_DIRS.has(entry.name) || isIgnored(layers, entryPath, true)) continue;
      await walk(entryPath, layers, useGitignore, files);
    } else if (entry.isFile() && !isIgnored(layers, entryPath, false)) {
      files.push(entryPath);
    }
  }
}

// When the scanned folder sits inside a git repository, the .gitignore files
// between the repository root and that folder apply too.
async function ancestorGitignoreLayers(root) {
  if (await isRepositoryRoot(root)) return [];
  const ancestors = [];
  let child = root;
  let dir = path.dirname(root);
  while (dir !== child) {
    ancestors.unshift(dir);
    if (await isRepositoryRoot(dir)) return readLayers(ancestors);
    child = dir;
    dir = path.dirname(dir);
  }
  return [];
}

function isRepositoryRoot(dir) {
  return exists(path.join(dir, '.git'));
}

async function readLayers(dirs) {
  const layers = await Promise.all(dirs.map(readGitignoreLayer));
  return layers.filter((layer) => layer !== null);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}
