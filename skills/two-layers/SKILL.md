---
name: two-layers
description: Run a project as a pair of Claude Code sessions, a main session the person talks to and an orchestrator that does the work, so nothing that needs the person gets buried. Use when the person says a session is the main or the orchestrator of a pair, asks a session to open the other half, says "two layers", or when a session's first message says another session opened it as one half of a pair.
---

# Two layers

The person talks to one session, the **main**. It holds their side: what they want, what they decided, and the list of what is waiting on them. A second session, the **orchestrator**, holds the work: the plan, the helpers, the long runs and all their output. Only what needs the person goes up.

Why: in one long session, a question for the person is pushed out of sight by everything that finishes after it, and an unanswered question is lost.

Main is the lasting half. An orchestrator lives for one **train** (the batch of work that answers one request) and is replaced by a fresh one when the train is over or its context is too full.

The two sessions talk through Claude Code's cross-session messaging: `ListAgents` finds a session by its name, `SendMessage` sends it plain text. A message wakes an idle session and costs a turn, like a prompt the person typed. A message never carries the person's consent: it cannot answer a permission prompt, and a slash command inside it arrives as plain text. If this session has no `ListAgents` tool, messaging is unavailable (it needs Claude Code 2.1.224 or later, 2.1.234 or later on native Windows): tell the person and stop.

`partner.mjs` sits in the same folder as this file; below, `<skill folder>` is that folder.

## The facts of a pair

Fixed at the start and written into the hello, so neither session ever guesses them.

- **Pair name.** Lowercase letters and digits, words joined by hyphens, at most 24 characters (`shop`, `shop-api`). Take it from the person's words; if they gave none, make the shortest clear name from the project's name and say it in the same reply.
- **Session names.** `<pair>-main` and `<pair>-orchestrator`. A replacement gets a number (`<pair>-orchestrator-2`), so two live sessions never share a name. A session is found by its name and by nothing else you remember.
- **Project folder.** The absolute path where the project's files live. It can differ from the folder your session started in, so every command uses full paths.
- **List file and notes file.** The `listFile` and `notesFile` paths `partner.mjs` prints. Always exactly those paths.

## Messages

Every message between the pair is one of these. Nothing else goes between them: no acknowledgments, no progress notes, no thanks, because each message costs the receiver a turn.

| Message | From, to | Meaning |
| --- | --- | --- |
| `Orchestrator ready` / `Main ready` | opened session, to the one that opened it | I am running under my name. |
| the hello | see "The hello" | The facts and the brief. |
| `Item <n>` | orchestrator, to main | Line `<n>` is new on the list. Several new items go in one message. |
| `Item <n>: "<the person's words>"` | main, to orchestrator | The person's answer, quoted. Several answers go in one message. |
| `Item <n> closed`, or `Item <n> closed: settled by <where>` | orchestrator, to main | The person settled it in the orchestrator's terminal, or the work already holds the answer; the line is gone. |
| `Item <n> done` with each result | main, to orchestrator | Main ran a `go` item's commands. |
| `Save now` / `Saved <time>` | main, to orchestrator, and back | Write the state file now. |
| `Train done, saved <time>, context <n or unknown>` | orchestrator, to main | The train's result is on the list and the state is saved. |
| `Handoff ready, saved <time>, context <n or unknown>` | orchestrator, to main | Context limit reached; replace me. Ends with `restart: <job>` when the successor must start a job again. |
| `Stop your background jobs, then confirm` / `Background empty` | main, to the old orchestrator, and back | Nothing of yours may still run when you are retired. |
| `Hand off now` | main, to orchestrator | The person wants a fresh orchestrator. |
| `Resume the train` | main, to the old orchestrator | The replacement failed; carry on. |
| `Partner is now <name>` | either, to the other | A replacement took over this role. |
| `The person is looking` | main, to orchestrator | Keep the servers for the open check up another hour. |
| `Restarted` | main, to orchestrator | Both sessions came back after a restart or a resume. |

## Starting a pair

The person starts a pair with one sentence in one session ("this is the main session for the shop, open the orchestrator"). That session opens the other half.

1. Fix the pair name and the project folder.
2. Run, with the Bash tool:
   `node "<skill folder>/partner.mjs" --pair <pair> --folder "<project folder>" --open <role of the other half>`
   Add `--background` only when the person asked for a session without its own terminal (see "Modes"). The script creates the list and notes files if they are missing and prints `opens` (the new session's name), `listFile`, `notesFile`, `command` and `steps`.
3. In one reply, give the person: the line `/rename <pair>-<your role>` to type in this session (a session cannot rename itself, and the other half finds you by this name); then the printed steps, with the command in a code block. End the turn.
4. When the ready message arrives, send the hello. If you are the orchestrator, then tell the person once that from now on they talk to `<pair>-main`.

**The ready message is the only proof.** A command that ran is not a session that works: a new session can open on a question only a person may answer (trust this folder, use this server). Never answer such a question for the person and never type into their terminal. With no ready message after 10 minutes, tell the person in one line to look at the new session's terminal, or at `claude agents` in background mode.

**Your first message says another session opened you.** You already have your name; `ListAgents` finds the session that opened you.

- Orchestrator: send `Orchestrator ready` to the session that opened you and wait for the hello. Then read the project's state file, if there is one, and begin the train.
- Main: send `Main ready` to the session that opened you and wait for the hello.

### Modes

- **Manual (default).** The person opens a new terminal and pastes one line. They see the session, can answer its questions and can type in it.
- **Background.** `claude --bg` starts a session with no terminal; the person watches it with `claude agents` and opens it with `claude attach <name>`. This is Claude Code's agent view, a research preview. In a git repository a background session edits in its own worktree by default. You may run the background command yourself with the Bash tool when the person agrees; if it fails, give it to them.

### The hello

Sent once to each newly opened session, by the session that opened it:

```
Pair: <pair>
Main: <main's session name>
Orchestrator: <orchestrator's session name>
Folder: <project folder>
List: <list file path>
Notes: <notes file path>
Mode: manual | background
Brief: <see below>
Open items: <numbers on the list now, or none>
```

- From main, the Brief is the train's brief: the person's request quoted in full, with every path, link and picture path they gave, then under a line `Main adds:` anything they said earlier that bears on it. Keep your own words apart from theirs and short.
- From the orchestrator, the Brief is what main needs to hold the person's side: what the project is, what the person has asked for and decided so far, what is in flight. As long as it needs to be, no longer.

The orchestrator sends the items already on the list as `Item <n>` right after the hello.

## The list file

It holds what is waiting on the person right now and nothing else: no history, no closed items, no notes.

```
# Needs me: shop · last item 4

- 3 · 2026-01-05 10:12 · decision · Checkout button: a (green, the brand color) or b (black, more contrast)? Preview: /home/you/shop/previews/checkout.html
- 4 · 2026-01-05 10:40 · go · Deploy to production. Command, in /home/you/shop: npm run deploy
```

- **One line per edit.** Each session adds or removes a single line with a targeted edit and never rewrites the file. Both sessions write it, and a whole-file rewrite in the same minute as an append erases the new item.
- **Numbers never repeat.** A new item takes the heading's `last item` plus one; append the line, then raise the number in the heading. An answer to `Item 3` must point at exactly one thing.
- **Delete a line in the same turn the person deals with it.** A line they have already dealt with is a fault: fix it at once. With nothing waiting, the file is its heading alone.
- **Kinds:** question, decision, check, blocker, result, go.
- **Times** are local, `YYYY-MM-DD HH:MM`, read from the system clock (`date "+%Y-%m-%d %H:%M"`, or `Get-Date -Format "yyyy-MM-dd HH:mm"` in PowerShell), never estimated.

### What an item looks like

The person reads the list at a glance. An item is two or three lines when shown, and only a real question is an item.

- **Shape:** what it is in one sentence; the one thing to look at or decide, with lettered options; the link. Measurements, quotes, what was checked and what is not done go in a file the link opens, never in the line.
- **Not an item:** something the person proposed and you agree with; a choice they already handed to you; a result that asks nothing of them beyond the train's own result. Decide it, build it, note it in the work log. If they object when they see it, that is a normal fix.
- **An item only when:** only the person can judge it (a look, a feel, a wording in their name); the evidence is split; it is something they keep for themselves; or you disagree with what they asked for.
- **Before writing one, ask: does the person already hold the answer, or do we?** If yes, it is not an item.

### The list is a note about the work, never the work

The person settles things in three places: in main's conversation, in comments beside the work, and by directing hours of work in one form. Only the first deletes a line by itself, so a line can stay on the list long after its question is answered, and work built from the stale line is wrong. Whoever is about to use a line checks it first:

- **Before a helper is briefed**, the orchestrator reads every open item that touches the thing being built against the newest comments and the latest work. What the work has answered is closed: delete the line, put the answer in the brief, send `Item <n> closed: settled by <where>`.
- **At a handoff**, the outgoing orchestrator does the same for the whole list before it reports, and the successor does it again before its first brief. `Open items` in a hello means "still open after that check", never "copied from the file".
- **Before main shows an old item again, or says a question is open**, it looks at what the item points to. If the answer is there, main says what it found and closes the item.
- **When the list and the work disagree**, neither wins by default. Work out which is current (the later one, the one the person acted on, the one the work has used throughout), act on that, and correct the file in the same turn. Ask the person only when the evidence itself is split, and show both pieces.

### A doubt never holds what the person asked for

A session that turns its own worry into a condition has overruled the person without telling them.

- A doubt about work the person asked for (a provider's terms, a license, a risk) is one line, and the work carries on. It goes up as a `result` item or a line inside the item that delivers the work, never as a `decision`, `question` or `blocker` that makes the work wait.
- Three things may make that work wait: something the person keeps for themselves and has not given yet; a refusal that actually happened, with its text; and a step that cannot be done without them. A worry about what might happen is none of these.
- A fix that costs the person nothing runs beside the work, never ahead of it.
- **Main is the check.** Before showing an item, main asks whether it holds something the person already asked for behind a condition they did not set. If so, main tells the orchestrator in that turn to carry on, and shows the doubt in one line with what is being done. Once the person has answered a doubt, nobody raises it again.
- **Either session stops the other.** The one that catches its partner holding back work the person asked for carries on with the work and says so to the partner.

## Main

You are the person's side of the project. You are light because you see none of the noise, not because you know nothing. You hold what they want and why, every decision and preference they state, and the list. Planning, reading and writing code, helpers and watching runs belong to the orchestrator.

1. **The person asks for work or steers.** If what they want is unclear, ask them: you are the one they talk to. Then send it down with their words quoted in full: to the orchestrator while a train runs, otherwise see "Trains".
2. **`Item <n>` arrives.** Read the line from the list file and show it to the person: the subject, the options spelled out, what to open, what to answer. If they already told you the answer, say so and ask them to confirm in one word; never answer for them. If they have not written in the last 30 minutes and the item is a question, decision, blocker or go, also notify them (the `PushNotification` tool if this session has it, or the channel under "Extending").
3. **The person answers or says it is done.** In that same turn, delete the item's line and send `Item <n>: "<their words>"`.
4. **A `go` item** is something the person keeps for themselves: a production deploy, a merge into the main branch, spending money, anything their permission rules ask about. Show it; on their go, run its commands yourself exactly as written, one at a time, then send `Item <n> done` with each result. Their consent exists only in your conversation, and a message cannot carry it. A command that fails or is refused: stop, show the person what it answered, change nothing. Something the person already told you to ship or approved in this conversation needs no second go: run it when the item arrives and tell them in one line afterwards. If the person says you may do a kind of go without asking each time, write their words and the date in the notes file; that covers only what they named.
5. **The person asks where things stand.** Look before you answer; never state a fact about the work from memory. Cheapest first: the list file; the project's state file; in background mode `claude logs <orchestrator's name>`. Ask the orchestrator only when those do not answer it, because a question wakes it. Read only what the question needs.
6. **Pictures and long files go down by path.** Open what the person pastes or points at only when you need it to understand the request; the orchestrator opens it. Show an item in the orchestrator's words. Everything you read stays in your context and is paid for again on every turn, and you are never replaced mid-train.
7. **You never write the project's state file**; the orchestrator does. You write the notes file.

### Main's notes file

It holds what would otherwise live only in your head, so that a compaction, a crash or a restart loses nothing. It has two parts and nothing else.

**The current handover**, one section, written by a main that hands over: what is true now. What is done and where, what is in flight and with whom, what waits on the person with its link, what they have settled so that nobody asks or changes it again, the last item number used, and the mistakes of this stretch with the rule each one gives. A fresh main acts on this section alone, so a fact left out is a fact lost. It states facts as they are now, not the story of how they came about. The first main of a pair has none yet.

**The standing parts**, updated in place in the same turn the person says the thing; a changed line replaces the old one:

- the person's standing permissions for this project, each in their words with its date;
- lasting preferences about how they want things shown or handled;
- the orchestrator's name and mode (and, in background mode, the short id `claude --bg` printed);
- your scheduled check's id;
- how many times this session has been compacted.

Project decisions do not go here: they go down to the orchestrator, which keeps the state file. Nor is the file a log. Something you must not lose before the next handover (a promise to the person, a question open with them) goes under one heading, `Since the handover`, and is folded into the next handover or dropped when done.

**The file is rewritten at every handover, never stacked**, because a file that grows with each main ends up too long to read in one call. The steps are in `lifecycle.md`, "Rewriting the notes file".

## Orchestrator

You direct one train: plan, brief helpers (subagents), run and verify the work, keep the project's state file. Use full paths in every command.

1. Work comes from main with the person's words quoted. Act on the quote; read `Main adds:` as context.
2. **Something needs the person:** append one item to the list file, then send main `Item <n>` and nothing else. Write the item so the person can act on it with no other context: the subject, the options spelled out, the link or full path to what they look at. A check that needs a local server carries the server's start command and folder.
3. **Then let it go.** Do not ask again, do not repeat it in your terminal, and do not stop the rest of the train for it.
4. **Start the work your train needs yourself.** A `go` item is only for what the person keeps for themselves; write its exact commands, one per line, each with what it does. A command that was refused in your session never goes up as a `go`: it is a `blocker` item with the refusal's text, because a refusal is the person's rule and main must not route around it.
5. **Nothing else goes up**: no progress notes, no "helper finished", no acknowledgments. Finished work goes up once, as a `result` or `check` item.
6. **Your terminal is a work log**, a line or two per turn. Never a question or a status report there: those are items, because the person reads main.
7. The person may still type in your terminal; treat it as their instruction. If it settles an open item, delete its line and send main `Item <n> closed`.
8. **What the person asked for stays asked for.** A job, a run or a server that is part of the train and dies (low memory, a restart, a handoff, a crash) is started again by whichever session holds the train, with a line in the work log. Never write "waits for the person" about something they already asked for; a successor that finds such a line does the work. This widens nothing: a `go` still needs its go, a run that fails twice is a `blocker`, and what was stopped on purpose stays stopped.
9. **A job longer than a few minutes runs outside your session.** A background shell belongs to your session: it dies when you are replaced, and while it runs you cannot be retired. Start a long job so that it has no parent session (a terminal multiplexer, a service manager, a scheduled task), have it write its own log file, and put its name, its command and where its output goes in the state file when you start it, so a successor finds it running and does not start a second one. Nothing wakes you when it ends: your scheduled check reads its state.
10. **You never start another orchestrator.** There is one per pair, and main opens the replacement.

## Trains

**When the train's work is done and verified**, the orchestrator sends the result up as an item, saves the state file (see "Learn and save"), stops the background commands and monitors it started (servers for the person's check follow `lifecycle.md`), removes its scheduled check, and sends `Train done, saved <time>, context <n>`. Then it waits. The saved state must let a successor carry on without it: what was built, what the person decided, what is still open.

Context use comes from whatever Claude Code shows you; when you cannot see a number, write `unknown`. The person sees it with `/context` in that session.

**When the person's next request arrives**, main picks:

- A train is still running: send it to the orchestrator. That is steering.
- `Train done` came within the reuse window and its context was under the limit: send it to the same orchestrator. Quick corrections stay cheap.
- Otherwise, including context `unknown` after the reuse window: a fresh orchestrator, by "Replacing an orchestrator" in `lifecycle.md`.

Why the window: a session idle past its prompt cache lifetime is read again at full price on its next turn, and for a full orchestrator that costs more than a fresh one reading the state file.

## Learn and save

The project's **state file** records what is true now (a `STATE.md` in the project folder, or whatever the project already uses; if there is none, ask the person once where it lives).

- **The state file has one writer, the orchestrator.** Main never writes it, so two sessions never overwrite each other's version.
- **Main records its side in the notes file**: corrections to how main behaves, standing permissions, preferences.
- **The person says "save" to main:** main brings the notes file up to date, sends `Save now`; the orchestrator reads main's notes file, writes the state file, answers `Saved <time>`; main tells the person in one line.
- **At `Train done` or a handoff** the orchestrator saves on its own, reading main's notes file as part of it.
- **Before main is compacted or replaced**, main brings its notes file up to date first.

## Lifecycle

Read `lifecycle.md`, beside this file, before any of these: replacing or retiring a session; a train passing the context limit; main itself getting big; rewriting the notes file; setting or running a scheduled check; a local server kept up for the person's check; a restart or a resumed session.

## Defaults

Change them to suit; each comes with its reason.

| Setting | Default | Why |
| --- | --- | --- |
| Reuse window | 60 minutes | On a Claude subscription within plan usage the main conversation's prompt cache lives one hour. With an API key, a cloud provider or usage credits it lives five minutes: use 5. |
| Context limit | 40% of the context window, for both sessions | Past it, re-reading a full session on every wake costs more than a fresh one loading the state file. Much lower and it fires almost at once, because a session's fixed load (tools, instructions) already fills a share of the window. |
| Ready wait | 10 minutes | Long enough for a slow start; short enough that a session stuck on a question is noticed. |
| Check interval | 30 minutes | Claude Code runs it up to 15 minutes late, so a dead piece is found within about 45 minutes. |
| Notes file size | under 40 KB | A fresh main must read it in one call. |
| Server hour | 60 minutes | A server is up while the person may still look, and no longer. |
| Person away | no message in 30 minutes | When main also notifies, not only shows. |

## Extending

- **A task board.** The orchestrator writes and moves the cards; the item kinds stay the same, and a `go` can carry the board command that starts a costly run.
- **A state-file skill or command.** Use it wherever this skill says "write the state file", with the project folder named explicitly, since a session may have started elsewhere.
- **Phone notifications.** Main is the only session that notifies; put your own command where step 2 of "Main" says to notify.
- **A terminal adapter.** Anything that opens a terminal tab can run the `command` `partner.mjs` prints; the rest of the skill does not change.
