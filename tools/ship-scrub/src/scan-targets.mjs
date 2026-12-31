import { stat } from 'node:fs/promises';
import path from 'node:path';
import { collectFiles } from './collect-files.mjs';
import { toPosix } from './gitignore.mjs';
import { readTextFile } from './read-text-file.mjs';
import { scanText } from './scan-text.mjs';
import { UsageError } from './usage-error.mjs';

// Builds the list of things to scan. --dist folders come first so that a
// file reached both ways is scanned once, as served output.
export async function resolveTargets({ paths, distDirs }, cwd) {
  const targets = [
    ...distDirs.map((given) => ({ given, mode: 'dist', path: path.resolve(cwd, given) })),
    ...paths.map((given) => ({ given, mode: 'source', path: path.resolve(cwd, given) })),
  ];
  for (const target of targets) await assertExists(target);
  return targets;
}

async function assertExists(target) {
  try {
    await stat(target.path);
  } catch (error) {
    if (error.code === 'ENOENT') throw new UsageError(`path not found: ${target.given}`);
    throw new UsageError(`cannot read ${target.given}: ${error.message}`);
  }
}

// Scans every file under the targets. Findings carry two paths: "file" for
// display, relative to the working folder, and "allowPath" for the allow
// list, relative to the config folder.
export async function scanTargets(targets, { rules, config, cwd, allowBaseDir, excludedFiles }) {
  const seen = new Set(excludedFiles.map((file) => path.resolve(file)));
  const findings = [];
  const skipped = { binary: 0, tooLarge: 0 };
  let filesScanned = 0;
  for (const target of targets) {
    const files = await collectFiles(target.path, { useGitignore: target.mode === 'source' });
    for (const filePath of files) {
      if (seen.has(filePath)) continue;
      seen.add(filePath);
      const content = await readTextFile(filePath);
      if (content.kind === 'binary') skipped.binary += 1;
      if (content.kind === 'too-large') skipped.tooLarge += 1;
      if (content.kind !== 'text') continue;
      filesScanned += 1;
      const fileFindings = scanText({ text: content.text, filePath, mode: target.mode, rules, config });
      const file = toPosix(path.relative(cwd, filePath)) || path.basename(filePath);
      const allowPath = toPosix(path.relative(allowBaseDir, filePath));
      findings.push(...fileFindings.map((finding) => ({ file, allowPath, ...finding })));
    }
  }
  return { findings, filesScanned, skipped };
}
