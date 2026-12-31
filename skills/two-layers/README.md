# two-layers

In one long Claude Code session, a question the agent asks you scrolls out of sight as soon as the next helper, test run or build finishes, and an unanswered question is easy to lose. two-layers splits a project across two sessions: a **main** session you talk to, which holds only your side (what you want, what you decided, and a short file of what is waiting on you), and an **orchestrator** session that does the noisy work. The orchestrator sends up only what needs you, as numbered items, and main keeps them in front of you until you answer.

It is a skill for Claude Code (a `SKILL.md` the agent follows) plus a small, dependency-free Node script that prints the exact command to start the second session. The two sessions talk through Claude Code's built-in cross-session messaging.

**Does it fit your setup?** You need Claude Code, Node.js and two terminal windows or tabs on one machine; any terminal program will do. You open the second window and paste one line yourself, because the skill does not open windows or tabs. It works with Claude Code only, not with other agents. The full list is under [Needs](#needs).

## What it looks like

The orchestrator is building a checkout page and needs a decision. It appends one line to the list file:

```
- 4 · 2026-01-05 10:40 · decision · Checkout button: a (green, the brand color) or b (black, more contrast)? Preview: /home/you/shop/previews/checkout.html
```

and sends main a two-word message, then carries on with the rest of the work:

```
Item 4
```

Main reads line 4 and shows it to you:

```
Item 4, decision: the checkout button color.
Open /home/you/shop/previews/checkout.html
a: green, the brand color
b: black, more contrast
Answer a or b.
```

You type:

```
b, and give it a 2px border
```

In the same turn, main deletes line 4 from the list file and sends down:

```
Item 4: "b, and give it a 2px border"
```

The orchestrator acts on your words. Everything else the orchestrator did that hour (helper reports, test output, retries) stayed in its own session; main's context holds your request, item 4 and your answer.

## How the pieces fit

```mermaid
flowchart LR
  P([You]) <-- "requests, answers" --> M["main session"]
  M <-- "Item n, answers, Train done" --> O["orchestrator session"]
  O -- "appends one line" --> L[("NEEDS-ME list file")]
  M -- "reads, deletes the line" --> L
  O -- "briefs, verifies" --> H["helpers and long runs"]
  O -- "writes" --> S[("project state file")]
  M -- "writes" --> N[("main notes file")]
```

- **The list file** (`NEEDS-ME-<pair>.md` in the project folder) holds only what is waiting on you now. Both sessions edit it one line at a time and never rewrite it whole, so an append and a delete in the same minute cannot erase each other.
- **Items** are numbered and never reuse a number, and each has a kind: question, decision, check, blocker, result, or go. A `go` is something you keep for yourself (a deploy, a merge, spending money): main runs its commands on your word, because your consent exists only in main's conversation and a message between sessions cannot carry it.
- **Trains.** An orchestrator lives for one batch of work (a train). When the train is done it saves the project's state file and reports `Train done`; a later request goes to the same orchestrator only while its prompt cache is still warm and its context is under the limit (40% of the window by default), otherwise to a fresh one that starts from the state file.
- **Unattended checks.** Each session sets one scheduled check while a train runs (Claude Code's `CronCreate`): the orchestrator looks for dead background work, main looks for a dead orchestrator. Each check removes itself when the train ends.

The full rules are in [`SKILL.md`](SKILL.md), and the less frequent steps (replacing an orchestrator, compaction, restarts, local servers kept up for your check) in [`lifecycle.md`](lifecycle.md).

## Needs

- Claude Code 2.1.224 or later on macOS, Linux and WSL 2; 2.1.234 or later on native Windows. Check with `claude --version`, and check messaging with `/list-agents` in a session: if the command is not recognized, the session has no cross-session messaging.
- Node.js 18 or later, for `partner.mjs`. No npm packages.
- Usage for two sessions; see [What it costs](#what-it-costs).
- No particular terminal program, task board or web server.

It does not open, order or close terminal tabs: you open each session's terminal, and you close a retired one with `/exit`.

## Install

As a plugin, at the prompt of a Claude Code session in a terminal:

```
/plugin install two-layers --marketplace bldngsht/r-stack
```

Or by hand: get the repository with `git clone https://github.com/bldngsht/r-stack.git`, then from its root copy `skills/two-layers` into your personal skills folder (all projects) or into a project's `.claude/skills` folder (that project only).

macOS and Linux:

```
mkdir -p ~/.claude/skills && cp -r skills/two-layers ~/.claude/skills/
```

Windows (PowerShell):

```
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
Copy-Item -Recurse skills\two-layers "$HOME\.claude\skills\"
```

## Remove

Delete the `two-layers` folder from the skills folder, or run `/plugin uninstall two-layers`. Each project that used it keeps its `NEEDS-ME-<pair>.md` and `MAIN-NOTES-<pair>.md`; delete them by hand.

## First run

1. In your project folder, start `claude` and say: `This is the main session for the shop project. Open the orchestrator.`
2. Main answers with a line to type in that session, `/rename shop-main`, and a command. Type the line.
3. Open a second terminal and paste the command. It enters the project folder and starts `claude --name shop-orchestrator` with a first message that tells the new session its role. Answer the trust question there if Claude Code asks one.
4. When main shows `Orchestrator ready`, it sends the orchestrator its brief. From then on, ask for work in main only.

To start without a second terminal window, ask main for a background orchestrator: the command becomes `claude --bg ...`, and you watch it with `claude agents`. Background sessions are a research preview of Claude Code, and in a git repository they edit in their own worktree by default.

`partner.mjs` can also be run by hand:

```
node partner.mjs --pair shop --folder /home/you/shop
```

It creates the list and notes files if they are missing and prints JSON with the new session's name, both file paths, the first message, and a one-line `command` for your shell (`--shell posix` or `--shell powershell`, default by platform). Other options: `--open main` to open a main instead of an orchestrator, `--generation 2` for a replacement (named `shop-orchestrator-2` so it never shares a name with the session it replaces), `--from <name>` when the opening session has a numbered name, `--background`, `--model <model>`. Exit code 0 on success, 2 on bad arguments. It never starts a session itself.

## What it costs

- **Two fixed loads.** Each session pays Claude Code's startup context (system prompt, tool list, your CLAUDE.md files, skill descriptions) once.
- **A turn per message.** Each delivered message starts a turn in the receiving session and counts toward usage like a prompt you type. One item costs two turns a single session would not spend: main is woken to show it to you, and the orchestrator is woken to read your answer. The skill forbids every other message (no acknowledgments, no progress notes) for this reason.
- **Main stays small by design**, because it reads almost nothing: it sends pictures and long files down by path. Its turns are cheap; the orchestrator's are the ones that grow.
- **Fresh orchestrators** cost a cold start and a read of the state file. The skill starts one only when reusing the old one would cost more: after its prompt cache has expired (one hour on a Claude subscription within plan usage, five minutes with an API key or a cloud provider), or when its context is over the limit.

It is not worth it for work you finish in one sitting while watching, for small fixes, or for work that never needs a decision from you. It pays off on multi-hour work with helpers and long runs, several decisions along the way, and you leaving and coming back.

## Limits

What the skill relies on, and where Claude Code's public documentation describes it:

| Feature | Used for | Documentation |
| --- | --- | --- |
| `ListAgents`, `SendMessage` between local sessions; a message wakes an idle session, carries no consent, and a slash command in it arrives as plain text | every message of the pair | https://code.claude.com/docs/en/cross-session-messaging |
| `CronCreate`, `CronList`, `CronDelete`; fire only while the session is open and idle; up to half an interval late; recurring checks expire after 30 days | unattended checks, server hour | https://code.claude.com/docs/en/scheduled-tasks |
| `claude --name`, `claude "<prompt>"`, `claude --resume <name>` | starting and resuming named sessions | https://code.claude.com/docs/en/cli-reference |
| `/rename`, `/context`, `/compact` | naming main, reading context use, compaction | https://code.claude.com/docs/en/commands |
| `claude --bg`, `claude agents`, `attach`, `logs`, `stop`, `respawn`; `Workspace not trusted` in scripts; worktree isolation | background mode | https://code.claude.com/docs/en/agent-view |
| Prompt cache lifetime (one hour or five minutes) | the reuse window | https://code.claude.com/docs/en/prompt-caching |
| `PushNotification` tool | notifying you when you are away | https://code.claude.com/docs/en/tools-reference |

Not available, so the skill falls back to a manual step:

- **A session cannot rename itself.** Main asks you to type `/rename <pair>-main`. The sessions it opens get their names from `--name`.
- **A session cannot open a terminal.** In manual mode you open a terminal and paste one line.
- **A session cannot compact itself**, and a `/compact` sent by another session arrives as plain text. Main gives you the line to type.
- **A session's own context use** is not documented as something the model can read. When a session cannot see the number it reports `unknown`; you run `/context` in that session, and with `unknown` main prefers a fresh orchestrator once the reuse window has passed.

Other limits:

- **Permission modes must match.** By default a session that prompts for permissions holds messages from a session that bypasses them, and the reverse, until you approve each one. Run both sessions in the same kind of mode, or set `crossSessionInbound` as the messaging documentation describes. The Desktop app cannot show the approval dialog, so a held message expires there after five minutes.
- **Same machine only.** Both sessions must run on the same machine (a session in WSL 2 and one on native Windows cannot reach each other, nor can a container and its host).
- **Scheduled checks die with their session**, so nothing notices main itself dying, and nothing runs while the machine is off.
- **The model can slip.** Nothing enforces the rules but the skill text; a session that rewrites the list file or sends chatter costs what the rules exist to save.

## Extending

`SKILL.md` ends with a short "Extending" section: where a task board, your own state-file command, phone notifications or a terminal adapter (tmux, a terminal emulator's tab command) plug in. No terminal adapter ships with this package; any program that opens a tab can run the `command` that `partner.mjs` prints.

## Tests

```
node --test
```

The tests cover argument checks, session naming, the first message, and quoting: they run the generated command in `sh` and in PowerShell with `claude` replaced by a stub and check that it enters a folder named `it's a pair $HOME` and receives every argument intact, and that it starts nothing when the folder is missing. A shell that is not installed is skipped.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
