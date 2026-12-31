# dev-server-sweep

AI coding agents start dev servers (`npm run dev`, `vite`, `next dev`, `python -m http.server`) and often leave them
running after the work is done or the session has closed. On Windows these pile up, hold ports and memory, and
sometimes listen on every network interface.

dev-server-sweep finds the dev servers that a Claude Code session started through a tool call, and stops the ones
whose session has been idle for hours or has exited. Everything else that listens on a port is kept, or at most
reported. An optional second pass removes stale git worktrees, only when six checks all pass.

Plain Node, built-in modules only, no install step. Windows only.

## How it decides a server is orphaned

One run takes one read-only snapshot (`snapshot.ps1`): every process with its parent, command line and start time,
and every listening TCP socket. The rest is pure code.

**What counts as a dev server.** A process outside the Windows services session that owns a listening TCP port and
either is a dev runtime (`node`, `bun`, `deno`, `python`, `pythonw`) or has an `npm`, `npx`, `pnpm`, `yarn`, `next`
or `vite` launcher above it. The server is grouped with its launcher tree (for `npm run dev`: npm, `cmd /c vite`,
vite and vite's children), and a stop takes the whole tree with `taskkill /PID <root> /T /F`. The shells above the
tree and `claude.exe` itself are never part of it. Other listening programs are not looked at.

**Who owns it.** The sweep walks up the process tree from the server to the nearest `claude.exe`.

- The child of `claude.exe` that leads down to the server is a tool-call shell: a `bash.exe` whose command line
  sources `.claude\shell-snapshots\` (the Bash tool) or a `powershell.exe` with `-EncodedCommand` (the PowerShell
  tool). The server was started by a tool call, and its owner is that session. Claude Code keeps
  `%USERPROFILE%\.claude\sessions\<pid>.json` while a session runs; the session's idle time is now minus the last
  change of its transcript, `%USERPROFILE%\.claude\projects\<folder>\<session id>.jsonl`. When `CLAUDE_CONFIG_DIR`
  is set, that folder is used instead of `%USERPROFILE%\.claude`.
- That child is anything else (`bun run ...\mcp-server.ts`, `cmd /c npx some-mcp`): `claude.exe` launched it
  itself, so it is an MCP server or plugin of the session, and it is kept.
- That child is a shell without either mark: the two cannot be told apart, so the server is only reported.
- `claude.exe` runs under a program named with `--runner` (a tool of yours that starts headless `claude -p` runs):
  the run owns the server, and it is kept while the run lives.
- No `claude.exe` above, but a Bash tool shell is: the session exited and left the server behind (an orphan).
- Nothing of Claude Code above: started by hand or by another program; only reported.

**Decisions.**

| Situation | Decision |
| --- | --- |
| On the keep list, run from an installed program folder, or a Windows service | keep |
| MCP or plugin server of a session | keep |
| Under a live headless run of a `--runner` program | keep |
| Session alive, idle less than the limit | keep |
| Session alive, idle the limit or more | **stop** the tree |
| Session exited (orphan of a Bash tool shell), server up the limit or more | **stop** the tree |
| Session exited, server up less than the limit | keep |
| Owner unknown, a shell under `claude.exe` without the tool mark, or a session without a record | report only, never stopped |
| Any server not on the keep list that listens on `0.0.0.0` or `::` | adds the flag "listens on every network interface" |

The idle limit is 4 hours; change it with `--idle-hours N`.

## Needs

- Windows 10 or 11 with Windows PowerShell (built in).
- Node.js 20 or later on `PATH`. No npm packages.
- For the worktree pass only: git, and the GitHub CLI (`gh`) signed in for branches that are on GitHub.

## Install

1. Get the repository: `git clone https://github.com/bldngsht/r-stack.git`.
2. Copy its folder `tools\dev-server-sweep` anywhere, for example to `D:\tools\dev-server-sweep`.
3. In the copy, copy `keep.example.txt` to `keep.txt` and add the servers that must never be stopped (see "The keep list").

## Remove

Run `schtasks /Delete /TN dev-server-sweep /F` if you created the scheduled task, then delete the folder. Nothing else
is installed.

## Dry run first

```
cd D:\tools\dev-server-sweep
node sweep.mjs --dry-run --verbose
```

A dry run is the default: `node sweep.mjs` with no options is the same as `--dry-run`. It prints what it would stop,
what it only reports, what is flagged and, with `--verbose`, what it keeps, each with the reason in plain words. It
stops nothing and writes no log. When both `--dry-run` and `--apply` are given, the dry run wins.

When the dry run looks right, `node sweep.mjs --apply` stops what is due, checks that each port was let go, and
appends one JSON line per stopped, reported or flagged server, plus a summary line per run, to `log\sweep.jsonl`
(30 days kept). Command lines in the log are cut to 300 characters, with long token-like strings masked.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--dry-run` | on | Print decisions; stop nothing, write nothing |
| `--apply` | off | Stop what is due and log the run |
| `--idle-hours N` | 4 | Idle limit for a session, and the minimum age of an orphan |
| `--runner NAME` | none | A program that starts headless `claude.exe` runs, such as `orchestrator.exe`; repeatable |
| `--verbose` | off | Also list what is kept, other listening programs, and worktree notes |
| `--worktree-root DIR` | none | Search DIR for stale worktrees; repeatable (see below) |
| `--worktree-days N` | 7 | Days a worktree must be quiet before it can go |
| `--no-worktrees` | off | Skip the worktree pass |

## The keep list

`keep.txt`, beside `sweep.mjs`, holds one entry per line: a port number, or a piece of a command line. Case does not
matter, and `/` and `\` are the same. A piece is looked for in the listening process and in the launcher processes
above it. Everything after `#` is a comment. `keep.example.txt` shows the format.

`--apply` refuses to run without `keep.txt`, so a missing file never leaves the servers you need unprotected. A dry
run without it goes on with an empty list and says so.

Kept without a line in the file: programs under `C:\Program Files`, `C:\Windows` or `AppData\Local\Programs` (for a
runtime such as `node.exe`, the script's path counts), Windows services, and MCP or plugin servers that a session
launched itself.

## Scheduled task (optional)

Only after a dry run you agree with, and with `keep.txt` in place:

```
install-task.cmd [interval-hours] [idle-hours]
```

It creates one task, `dev-server-sweep`, for the current user without elevation: every `interval-hours` (1 to 23,
default 4) from the moment it is installed, it runs `wscript.exe run-hidden.vbs --idle-hours <idle-hours>`
(default 4), which runs `node sweep.mjs --apply` with no window. Running it again replaces the task. It ends by
printing the task's settings.

The first scheduled run stops whatever is due. Remove the task with `schtasks /Delete /TN dev-server-sweep /F`;
nothing else runs from the folder.

## Stale worktree pass (optional)

Agents also create git worktrees (extra checkouts of a repository for one change) and leave them. This pass does
nothing until you give it roots: lines in `worktree-roots.txt` (format in `worktree-roots.example.txt`) or
`--worktree-root DIR`. Under each root it looks for main checkouts (a folder whose `.git` is a folder) three levels
deep, skipping `node_modules`, `.next` and `.git`, and asks each for its linked worktrees with
`git worktree list --porcelain`. A main checkout is never touched.

A worktree is removed only when every check passes, in this order. The first check that fails keeps it, and its
reason is printed. Every doubt (an error, a timeout, an unreadable folder) keeps it.

| # | Check | Passes when |
| --- | --- | --- |
| 1 | registered | It is a linked worktree inside a root, not the main checkout, not locked, its folder exists, and `worktree-keep.txt` does not name it |
| 2 | merged | Its HEAD is in the default branch (`origin/HEAD`'s target, else `origin/main`, `origin/master`, else local `main` or `master`), after one `git fetch` per repository. A squash-merged branch is kept |
| 3 | clean | No modified, staged or untracked file (ignored files do not count), and no rebase, merge, cherry-pick, revert or bisect under way |
| 4 | quiet | Its last commit and the newest change among its files are both `--worktree-days` old or more. The scan skips `node_modules`, `.next`, `dist`, `build`, `.git`; past 2 seconds or 100,000 entries it cannot tell, and keeps |
| 5 | not in use | No running process has its program path or command line inside the worktree, and no Claude Code session has its working folder there |
| 6 | no open PR | On a branch of a GitHub repository: no open pull request for the branch, asked with `gh pr list`. Without the GitHub CLI signed in, such a branch is kept |

Ignored files (an `.env`, build output) are not checked by check 3 and go with the worktree.

Removing (only with `--apply`): links and junctions inside the worktree are removed first without being followed,
then `git worktree remove <path>` runs without `--force`. When git unregisters the worktree but leaves its folder,
the leftover folder goes with `cmd /c rd /s /q`, then `git worktree prune`. Right before each delete the sweep
refuses any path that is not a worktree it found registered, is not strictly inside a root, holds a main checkout,
or holds a character `cmd.exe` acts on. No branch is ever deleted.

`worktree-keep.txt` (format in `worktree-keep.example.txt`) names worktrees that must stay. With `--apply` the pass
is skipped while that file is missing; a dry run goes on without it and says so.

## Files

| File | What it is |
| --- | --- |
| `sweep.mjs` | The sweep: pure decision helpers and a thin shell that reads the machine, logs and stops |
| `worktrees.mjs` | The stale worktree pass: pure checks and a thin shell that reads git and GitHub |
| `sweep.test.mjs`, `worktrees.test.mjs` | Tests on fake snapshots and fake facts: `node --test` |
| `snapshot.ps1` | The read-only process and socket snapshot, run hidden by `sweep.mjs` |
| `keep.example.txt` | Format of `keep.txt` |
| `worktree-keep.example.txt`, `worktree-roots.example.txt` | Formats of the two worktree lists |
| `run-hidden.vbs` | Runs `node sweep.mjs --apply` with no window; the scheduled task starts this |
| `install-task.cmd` | Creates the `dev-server-sweep` scheduled task |

## Limits

- Windows only: the snapshot uses `Get-CimInstance Win32_Process` and `Get-NetTCPConnection`, stops use `taskkill`,
  and the schedule uses Task Scheduler.
- It recognizes Claude Code sessions only: `claude.exe`, its Bash and PowerShell tool shells, and its session and
  transcript files. A server started by another agent tool (Codex, Cursor, Aider and others) has no Claude Code
  session above it, so it is only reported, never stopped.
- It relies on how Claude Code marks its tool shells and where it keeps its session files. If a Claude Code update
  changes either, servers fall into "report only" rather than being stopped.
- A process's working folder is not read (Windows keeps it in the process's memory), so check 5 of the worktree
  pass sees program paths and command lines only.
- Only TCP listeners are seen; a dev process that holds no listening port is not touched.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
