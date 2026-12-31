import { readFileSync } from 'node:fs';
import { applyAllowList } from './allow-list.mjs';
import { formatJson, formatText } from './format-report.mjs';
import { formatRuleList } from './format-rule-list.mjs';
import { loadConfig } from './load-config.mjs';
import { parseCliArgs } from './parse-args.mjs';
import { RULES, selectRules } from './rules/index.mjs';
import { resolveTargets, scanTargets } from './scan-targets.mjs';
import { UsageError } from './usage-error.mjs';

export const EXIT_CLEAN = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;

const HELP = `Usage: ship-scrub [options] [paths...]

Fails when files about to ship carry traces of how they were built.
Scans the given files or folders (default: the current folder) in source
mode, respecting .gitignore and skipping node_modules and binary files.

Options:
  --dist <dir>       Scan a build output folder: every file counts as served
                     and .gitignore is not applied. Can be repeated.
  --config <file>    Config file (default: ship-scrub.config.json, if present).
  --disable <rules>  Comma-separated rule groups to switch off.
  --json             Print findings as JSON.
  --list-rules       Print each rule group with an example.
  --version          Print the version.
  -h, --help         Print this help.

Exit codes: 0 clean, 1 findings, 2 usage, config or read error.
`;

// Runs the CLI and returns its exit code. Output goes to the given streams so
// that tests can call it without a child process.
export async function run(argv, { cwd, stdout, stderr }) {
  try {
    const options = parseCliArgs(argv);
    if (options.help) return print(stdout, HELP);
    if (options.version) return print(stdout, `${readVersion()}\n`);
    if (options.listRules) return print(stdout, formatRuleList(RULES));
    const report = await buildReport(options, cwd);
    stdout.write(options.json ? formatJson(report) : formatText(report));
    return report.errorCount > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    stderr.write(`ship-scrub: ${error.message}\n`);
    return EXIT_USAGE;
  }
}

async function buildReport(options, cwd) {
  const { config, file: configFile, baseDir } = await loadConfig({ configPath: options.configPath, cwd });
  const rules = selectRules(config, options.disabledRules);
  const targets = await resolveTargets(options, cwd);
  const scan = await scanTargets(targets, {
    rules,
    config,
    cwd,
    allowBaseDir: baseDir,
    // The config lists the project's private terms, so it would always match them.
    excludedFiles: configFile === null ? [] : [configFile],
  });
  const { reported, acceptedCount } = applyAllowList(scan.findings, config.allow);
  const findings = reported.sort(byLocation);
  return {
    findings,
    errorCount: findings.filter((f) => f.severity === 'error').length,
    warningCount: findings.filter((f) => f.severity === 'warning').length,
    filesWithFindings: new Set(findings.map((f) => f.file)).size,
    filesScanned: scan.filesScanned,
    acceptedCount,
    skipped: scan.skipped,
  };
}

function byLocation(a, b) {
  return a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column;
}

function print(stream, text) {
  stream.write(text);
  return EXIT_CLEAN;
}

function readVersion() {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return manifest.version;
}
