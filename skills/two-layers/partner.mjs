#!/usr/bin/env node
// Prepares the other half of a two-layers pair: the new session's name, the
// paths of the list file and the notes file, the first message the new session
// gets, and the one command that starts it. It creates the list and notes files
// when they are missing, so both sessions always use the same paths. It starts
// no session itself: the command is pasted by the person, or run in the background.
//
//   node partner.mjs --pair <name> --folder <project folder>
//        [--open orchestrator|main] [--generation <n>] [--from <this session's name>]
//        [--shell posix|powershell] [--background] [--model <model>]
//
// --generation numbers a replacement, so it never shares a name with the session
// it replaces while both still run: generation 1 is <pair>-<role>, 2 is
// <pair>-<role>-2. --from is the name of the session that runs this script; the
// new session sends its ready message there.
//
// Prints one JSON object on stdout. Exit code 0 on success, 2 on bad arguments.

import { existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROLES = ['orchestrator', 'main'];
export const SHELLS = ['posix', 'powershell'];
const VALUE_OPTIONS = ['--pair', '--open', '--folder', '--generation', '--from', '--shell', '--model'];
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_PAIR_LENGTH = 24;
const MAX_SESSION_NAME_LENGTH = 48;
const MODEL_NAME = /^[A-Za-z0-9._[\]-]+$/;
// Words every shell passes through unchanged, so they need no quotes.
const PLAIN_WORD = /^[A-Za-z0-9._-]+$/;
// PowerShell treats the typographic single quotes as quote marks too.
const TYPOGRAPHIC_QUOTES = [0x2018, 0x2019, 0x201a, 0x201b].map((code) => String.fromCharCode(code)).join('');
const POWERSHELL_QUOTES = new RegExp(`['${TYPOGRAPHIC_QUOTES}]`, 'g');

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { background: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--background') {
      options.background = true;
      continue;
    }
    if (!VALUE_OPTIONS.includes(arg)) throw new UsageError(`unknown argument: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
    options[arg.slice(2)] = value;
    i += 1;
  }
  return options;
}

export function partnerOf(role) {
  return role === 'main' ? 'orchestrator' : 'main';
}

export function sessionName(pair, role, generation = 1) {
  return generation > 1 ? `${pair}-${role}-${generation}` : `${pair}-${role}`;
}

export function validate(options, platform = process.platform) {
  const { pair, folder, model } = options;
  const open = options.open ?? 'orchestrator';
  const shell = options.shell ?? (platform === 'win32' ? 'powershell' : 'posix');
  const generation = options.generation === undefined ? 1 : Number(options.generation);
  if (!pair || !NAME.test(pair) || pair.length > MAX_PAIR_LENGTH) {
    throw new UsageError(`--pair must be lowercase letters and digits, words joined by hyphens, at most ${MAX_PAIR_LENGTH} characters, for example "shop" or "shop-api"`);
  }
  if (!ROLES.includes(open)) throw new UsageError('--open must be orchestrator or main');
  if (!Number.isInteger(generation) || generation < 1 || generation > 999) throw new UsageError('--generation must be a whole number from 1 to 999');
  const from = options.from ?? sessionName(pair, partnerOf(open));
  if (!NAME.test(from) || from.length > MAX_SESSION_NAME_LENGTH) {
    throw new UsageError(`--from must be a session name of lowercase letters, digits and hyphens, at most ${MAX_SESSION_NAME_LENGTH} characters`);
  }
  if (!SHELLS.includes(shell)) throw new UsageError('--shell must be posix or powershell');
  if (!folder || !path.isAbsolute(folder)) throw new UsageError('--folder must be an absolute path');
  if (model !== undefined && !MODEL_NAME.test(model)) throw new UsageError('--model holds a character a model name never has');
  return {
    pair,
    open,
    name: sessionName(pair, open, generation),
    from,
    folder: path.resolve(folder),
    shell,
    model,
    background: Boolean(options.background),
  };
}

export function pairFiles(folder, pair) {
  return {
    listFile: path.join(folder, `NEEDS-ME-${pair}.md`),
    notesFile: path.join(folder, `MAIN-NOTES-${pair}.md`),
  };
}

// The message passes through a shell on its way to Claude Code, so it holds no
// quote marks, no shell sigils and no word that starts with a slash (a leading
// slash would be read as a command).
export function firstMessage({ pair, open, name, from }) {
  return [
    `Load the two-layers skill. You are the ${open} session of the pair ${pair}, named ${name}.`,
    `The session ${from} opened you and is waiting for your ready message.`,
    'Follow the steps for a session that was opened, in that skill.',
  ].join(' ');
}

export function quotePosix(text) {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export function quotePowerShell(text) {
  return `'${text.replace(POWERSHELL_QUOTES, (quote) => quote + quote)}'`;
}

// --bg goes first: Claude Code reads it as the flag only in that position.
export function claudeWords({ name, model, background }) {
  const words = ['claude'];
  if (background) words.push('--bg');
  words.push('--name', name);
  if (model) words.push('--model', model);
  return words;
}

// One line that moves into the project folder and starts the partner there. It
// stops before starting Claude Code when the folder cannot be entered.
export function startCommand(settings, message) {
  const quote = settings.shell === 'powershell' ? quotePowerShell : quotePosix;
  const quoteIfNeeded = (word) => (PLAIN_WORD.test(word) ? word : quote(word));
  const claude = [...claudeWords(settings), message].map(quoteIfNeeded).join(' ');
  if (settings.shell === 'powershell') {
    return `Set-Location -LiteralPath ${quote(settings.folder)} -ErrorAction Stop; ${claude}`;
  }
  return `cd ${quote(settings.folder)} && ${claude}`;
}

export function steps(settings, command) {
  if (settings.background) {
    return [
      `Run this line in a terminal on this machine: ${command}`,
      'If it stops with "Workspace not trusted", run claude once in the project folder, accept the trust question, exit, and run the line again.',
      `Watch the session with: claude agents. Open it with: claude attach ${settings.name}`,
    ];
  }
  return [
    'Open a new terminal window or tab on this machine.',
    `Paste this line and press Enter: ${command}`,
    'If Claude Code asks whether you trust the folder, or whether to use a server, answer it in that terminal.',
  ];
}

export function listHeading(pair, lastItem = 0) {
  return `# Needs me: ${pair} · last item ${lastItem}`;
}

export function notesTemplate(pair) {
  return [
    `# Main notes: ${pair}`,
    '',
    '## Standing permissions',
    '',
    '## Preferences',
    '',
    '## Partner',
    '',
    '## Scheduled check',
    '',
    '## Compactions: 0',
    '',
  ].join('\n');
}

// A pair keeps files it already has: their paths must never change under it.
export function ensureFiles({ listFile, notesFile }, pair) {
  const created = [];
  if (!existsSync(listFile)) {
    writeFileSync(listFile, `${listHeading(pair)}\n`, 'utf8');
    created.push(listFile);
  }
  if (!existsSync(notesFile)) {
    writeFileSync(notesFile, notesTemplate(pair), 'utf8');
    created.push(notesFile);
  }
  return created;
}

export function prepare(settings) {
  if (!existsSync(settings.folder) || !statSync(settings.folder).isDirectory()) {
    throw new UsageError(`--folder does not exist or is not a folder: ${settings.folder}`);
  }
  const files = pairFiles(settings.folder, settings.pair);
  const message = firstMessage(settings);
  const command = startCommand(settings, message);
  return {
    ok: true,
    opens: settings.name,
    from: settings.from,
    folder: settings.folder,
    listFile: files.listFile,
    notesFile: files.notesFile,
    created: ensureFiles(files, settings.pair),
    mode: settings.background ? 'background' : 'manual',
    shell: settings.shell,
    firstMessage: message,
    command,
    steps: steps(settings, command),
  };
}

function main() {
  try {
    const settings = validate(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(prepare(settings), null, 2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.log(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
