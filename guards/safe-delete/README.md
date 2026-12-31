# safe-delete

An AI coding agent with a shell can delete files in one command, and `rm -rf` or `Remove-Item -Recurse -Force` does
not go through the Recycle Bin: a wrong path or a wrong guess about what is "generated" is gone for good.

safe-delete is a Claude Code mod for Windows. When Claude types a delete in its Bash or PowerShell tool, the command
does not run: the files it would have deleted are moved to a holding folder, a receipt is written, and Claude is told
the delete is done. `/undo-delete` puts the last batch back.

Windows only. Plain TypeScript run by Claude Code itself, no dependencies, nothing to build.

## Before and after

Claude decides the `build` folder is stale and runs, in its Bash tool:

```
rm -rf build
```

**Without safe-delete:** `D:\work\build` is deleted. Nothing to restore unless a backup or version control has it.

**With safe-delete:** the command is stopped before it runs and `D:\work\build` is moved, whole, to
`C:\Users\you\.claude\safe-delete\bin\2026-10-08T18-15-25-539Z\build`. Claude reads:

```
safe-delete moved 1 item(s):
  D:\work\build
to the holding folder instead of deleting. Receipt: C:\Users\you\.claude\safe-delete\receipts.jsonl. The user can type /undo-delete to put them back. Treat the delete as done.
```

You type `/undo-delete` and see:

```
Put back 1 item(s) from 2026-10-08T18:15:25.539Z:
  D:\work\build
```

## What it intercepts

| Tool | Commands | What happens instead |
| --- | --- | --- |
| Bash | `rm`, `unlink`, `rmdir`, also with a full path (`/usr/bin/rm`) or behind `sudo`, `command`, `nice`, `env`, `exec`, `time` | The paths are resolved (globs included, dotfiles only when the pattern asks for them) and moved |
| Bash | `find ... -delete` | The same `find` runs with `-print0` in place of `-delete`, in Git Bash's `sh`; what it lists is moved |
| Bash, PowerShell | `git clean` with any flags | `git clean -n` with the same flags lists what would go; that is moved |
| PowerShell | `Remove-Item` and its aliases `ri`, `rm`, `del`, `erase`, `rd`, `rmdir`, with `-Path`, `-LiteralPath` or bare paths | The paths are resolved (wildcards included) and moved |

A folder that moves takes its contents with it. Two items with the same name in one batch become `name` and `name 2`.

Some deletes are refused rather than moved, with nothing deleted and a reason Claude can act on (usually: run the
delete as its own command with plain paths):

- a delete joined to another command (`&&`, `;`, `|`, `$( )`, backticks, a second line);
- a path given through a variable (`rm $DIR/x`);
- `Remove-Item` with `-Filter`, `-Include` or `-Exclude`;
- a Git Bash path with no drive letter (`/tmp/x`), whose Windows location the mod cannot know;
- `find -delete` when Git Bash's `sh.exe` cannot be found.

Text that only mentions a delete is let through: `echo "rm -rf is risky"`, a heredoc body, `grep -r rmdir .`.

If the mod itself fails while handling a delete, the delete is refused. Every other command goes on.

**One exception, deleted for good:** compiler output. When every path of a plain delete is a cargo `target` folder, or
a path inside one, the command runs as typed and nothing is held, because that output runs to tens of gigabytes and
the next build makes it again. The folder must be proved on disk: named `target`, beside a `Cargo.toml`, and carrying
the cache tag cargo writes (or holding nothing but folders that carry it). A link, a mixed list, `find -delete`,
`git clean` or any doubt is held as usual.

## Needs

- Windows 10 or 11 and Windows PowerShell 5.1 (built in).
- Claude Code 2.1.287 or later (`claude --version` prints yours).
- For `find -delete` only: Git for Windows, which Claude Code on Windows uses for its Bash tool anyway.

## Install

At the prompt of a Claude Code session in a terminal:

```
/plugin install safe-delete --marketplace bldngsht/r-stack
```

With Claude Code 2.1.339 or later it installs at once, for all your projects. Earlier versions ask you to confirm the
marketplace and choose a scope. If the reply asks for it, run `/reload-plugins`.

From a shell instead (Claude Code 2.1.292 or later), then start a new session:

```
claude plugin install safe-delete --marketplace bldngsht/r-stack
```

On macOS, Linux or WSL the mod does nothing: every command runs as usual, and each session starts with a notice that
it is off.

## Remove

Put back anything you still want first (see "Restoring"), then run `/plugin uninstall safe-delete`. The holding folder
stays where it is, with whatever it holds; delete it by hand when you no longer need it.

## Configuration

Settings are in `/config` under safe-delete.

| Setting | Default | Meaning |
| --- | --- | --- |
| `holdingFolder` | empty | Where moved files and receipts are kept. Empty means `.claude\safe-delete` in your home folder. `~` is your home folder; a relative path is read from it |
| `retentionDays` | 8 | Once a day, at the first session start after 24 hours, batches older than this are deleted for good |
| `holdingCapMb` | 2048 | After the age rule, the oldest batches are deleted for good until the folder is under this size |
| `receiptDays` | 90 | Receipts older than this are dropped each time the receipts file is written |

Neither rule ever removes the newest batch, which is the one `/undo-delete` puts back next. Purging and
the compiler-output exception are the only ways the mod lets anything be deleted for good.

If Git Bash is not found on its own, set `CLAUDE_CODE_GIT_BASH_PATH` to its `sh.exe` or `bash.exe`.

## Restoring

- `/undo-delete` puts back the most recent batch that is not already back. Run it again to go one batch further back.
  An item whose original path is now taken stays in the holding folder, and the reply says so.
- Anything older, or a single file: the holding folder is plain folders. `bin\<time>\` holds one batch (the time is
  UTC), and `receipts.jsonl` has one JSON line per batch with the command and each item's `from` and `to` paths.
  Move the item back with Explorer or `Move-Item`.

Purging by hand:

```
/undo-delete purge all      # the age rule, then the size rule
/undo-delete purge cap      # the size rule only
/undo-delete purge <batch>  # one batch, by its folder name under bin\
```

## Limits

This is a net on the commands Claude types, not a sandbox. Not caught:

- A delete inside anything Claude runs: a script (`bash cleanup.sh`), a package script (`npm run clean`), a Node or
  Python program, `cmd /c del`, `powershell -Command "Remove-Item ..."`, a .NET call such as `[IO.File]::Delete()`.
- Work lost without a delete command: `git reset --hard`, `git checkout -- .`, `git stash drop`, overwriting a file
  with `>` or `mv`, or Claude's own file-editing tools.
- Deletes by other tools (an MCP server, another agent) and anything you run yourself.
- Files are moved, not copied, so the holding folder fills up with whatever Claude removes, `node_modules` included;
  the size cap is what keeps that in check.
- A folder on a different drive from the holding folder is copied, then removed. A move that takes longer than two
  minutes is stopped and reported as not moved; the original stays, and a partial copy may be left in the holding
  folder.
- Each refused or diverted delete shows in the transcript as a denied tool call, because that is how a mod stops a
  command. Claude is told to treat a moved delete as done.
- Per tool call the mod reads the command text only; PowerShell runs only when a delete is found, and once a day at
  session start to size the holding folder.

## Compared with claude-code-safety-net

[claude-code-safety-net](https://github.com/kenryu42/claude-code-safety-net) is the better-known tool: it blocks
destructive commands before they run, git ones included. safe-delete covers fewer commands and only Windows, but lets
the delete go ahead as a move you can undo, and reads PowerShell as well as Bash.

## Files

| File | What it is |
| --- | --- |
| `hooks/register.ts` | The mod: hooks on Bash and PowerShell tool calls, session start and `/undo-delete` |
| `hooks/core.ts` | Reading a command, mapping paths to Windows form, moving, receipts and purging; every outside effect goes through one function, so tests drive it with fakes |
| `hooks/safe-delete.test.ts` | Tests on fake disks and a fake holding folder: `claude plugin test .` |
| `.claude-plugin/plugin.json` | Name, version and settings |

## Development

```
claude plugin validate .
claude plugin test .
```

The tests touch no real files: every move and listing goes to an in-memory fake.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
