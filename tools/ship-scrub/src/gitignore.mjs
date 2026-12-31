import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { compilePathPattern } from './glob-to-regexp.mjs';

// Reads the .gitignore in a folder. Returns null when there is none.
export async function readGitignoreLayer(dir) {
  let content;
  try {
    content = await readFile(path.join(dir, '.gitignore'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return null;
    throw error;
  }
  return { baseDir: dir, rules: parseGitignore(content) };
}

export function parseGitignore(content) {
  return content.split(/\r?\n/).map(parseGitignoreLine).filter((rule) => rule !== null);
}

function parseGitignoreLine(line) {
  let pattern = line.replace(/(?<!\\)\s+$/, '');
  if (pattern === '' || pattern.startsWith('#')) return null;
  const negate = pattern.startsWith('!');
  if (negate) pattern = pattern.slice(1);
  else if (pattern.startsWith('\\!') || pattern.startsWith('\\#')) pattern = pattern.slice(1);
  const dirOnly = pattern.endsWith('/');
  if (pattern.replace(/\/+$/, '') === '') return null;
  return { negate, dirOnly, regex: compilePathPattern(pattern) };
}

// Layers run from the outermost folder inward; the last matching rule wins, as in git.
export function isIgnored(layers, absPath, isDir) {
  let ignored = false;
  for (const { baseDir, rules } of layers) {
    const relative = toPosix(path.relative(baseDir, absPath));
    if (!isInside(relative)) continue;
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.regex.test(relative)) ignored = !rule.negate;
    }
  }
  return ignored;
}

function isInside(relative) {
  return relative !== '' && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative);
}

export function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}
