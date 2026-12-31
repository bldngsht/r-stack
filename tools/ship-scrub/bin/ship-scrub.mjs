#!/usr/bin/env node
import { EXIT_USAGE, run } from '../src/run.mjs';

try {
  process.exitCode = await run(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
  });
} catch (error) {
  // A file that cannot be read means the check did not complete; never report clean.
  process.stderr.write(`ship-scrub: unexpected error: ${error.message}\n`);
  process.exitCode = EXIT_USAGE;
}
