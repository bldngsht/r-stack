# Lifecycle of a pair

The steps `SKILL.md` points here for. The names, messages, files and defaults are the ones defined there.

## Replacing an orchestrator

The old orchestrator is the only thing known to work, so it stays until the new one has proved itself. A newly opened session may sit on a question nobody is there to answer; if the old one is already gone, the train stalls until the person comes back.

1. **Look first.** In manual mode the person pastes the command, so they must be there: with the person away, do not replace; send the old orchestrator `Resume the train`. In background mode, a folder that was never trusted makes `claude --bg` stop with `Workspace not trusted`; then send the old orchestrator `Resume the train` and add a `blocker` item saying the folder needs the person's trust answer once.
2. **Open the new one** with `partner.mjs --open orchestrator --generation <n> --from <main's name>`, where `<n>` is one more than the current orchestrator's number (a name without a number counts as 1). Do not stop, close or message away the old one at this point.
3. **No `Orchestrator ready` within the ready wait, or the command failed:** the replacement failed. Send the old orchestrator `Resume the train: the successor did not start`, tell the person what the new session is waiting on, notify them if they are away, and leave the stuck session for them.
4. **`Orchestrator ready` arrives:** send the hello (for a running train the Brief is `Take over the running train from the state file.`). Retire the old one only now, and only once it has saved: its `Train done` or `Handoff ready` carries `saved <time>`, and the state file shows that time or later. If either is missing, send it `Save now` and wait for `Saved <time>`, because a retired session can no longer write anything down. Check it against "Never retire a session the person is using" below. To retire it: in background mode run `claude stop <its id or name>`; in manual mode ask the person to type `/exit` in its terminal. Write the new name in the notes file and tell the person in one line.

An orchestrator told `Resume the train` sets its scheduled check again and carries on, whatever its context use.

### Never retire a session the person is using

Ending a session clears whatever is typed in its input box, and the person may be writing a long answer there. Before you stop one, check all four; if one fails, leave it open (idle, it costs nothing), write `not retired: <name>, <why>` in the notes file, and tell the person in one line that it is theirs to close.

1. **No unsent text.** If the person has that session open in a terminal, you cannot see what they typed, so ask them to close it instead of stopping it.
2. **Nothing is open with the person from that session**: no question it asked, no item it showed, still unanswered. A session with a question on the person's screen is a session they are writing in.
3. **It is not in the middle of a turn the person started.**
4. **It is not a main.** Main's terminal is the one the person types in. No session stops a main; the person closes it.

## A train that runs long

At the context limit, the orchestrator does the train-done steps at its next quiet point (none of its own helpers running), sends `Handoff ready, saved <time>, context <n>`, and waits. It starts nothing new, but it stays the train's director until main tells it otherwise. Main then replaces it as above. The person can ask main for a fresh orchestrator at any time; main sends `Hand off now`, and the orchestrator does the same steps.

When the orchestrator cannot read its own context use, the person decides: they run `/context` in its session and tell main.

**A handoff leaves nothing in the background.** A background command dies with its session, and its ending wakes the retired session at full context. So before `Handoff ready` the orchestrator stops every background command it started, servers for the person's checks included (their items carry the start command), and checks that none is left.

- A long job that runs outside the session keeps running; the successor finds it in the state file.
- A job the orchestrator did start as its own shell is stopped if it can be resumed. Its restart command and how far it got go in the state file and in the message: `Handoff ready, saved <time>, context <n>, restart: <job>`. The successor starts it again without asking anyone.
- A job that cannot be resumed holds the handoff: the orchestrator stays the director, past the limit, until the job ends.

Main sends `Stop your background jobs, then confirm` when it finds something still running; the orchestrator stops it and answers `Background empty`, with the restart command of any job the successor must start again.

## When main gets big

At the context limit (main reads it the same way, or asks the person to run `/context` there when a train ends), at a moment when the person is there and nothing waits on them, tell them in one line and do the first of these that applies. Never mid-train on your own, and never while they are away. Nothing may be open with the person from this session: with a question unanswered or an item just shown, wait for the answer, or say in one line that the handover comes after it.

1. **Not yet compacted: compact.** Bring the notes file up to date, then give the person this line to type in your session, with the paths filled in: `/compact keep the two-layers role, the pair name, both session names, the project folder, the list file path and the notes file path; the first action after this summary is to read the notes file, the list file and the two-layers skill`. Only the person can run it: a session cannot compact itself, and a `/compact` that another session sends arrives as plain text. Afterwards, read the notes file, the list file and this skill again, and raise the count in the notes file.
2. **Already compacted once: a fresh main.** A summary of a summary drops the person's own words that main exists to keep. Rewrite the notes file by the steps below and open the new main with `partner.mjs --open main --generation <n> --from <your name>`. When `Main ready` arrives, send it the hello with the Brief `Read the notes file and the list file; you hold the person's side from here.`, then send the orchestrator `Partner is now <new main's name>`. Tell the person to continue in the new session, and ask them to `/exit` this one.

After either one, the person's standing permissions are a note, not their words in this conversation, and a permission check may refuse a command on that basis. So the first thing a compacted or fresh main does is show the person the permissions from the notes file and ask them to confirm in one word.

### Rewriting the notes file

At every handover from one main to the next, the retiring main, in this order:

1. **Archives the file as it stands**: a copy named `MAIN-NOTES-<pair>-<YYYY-MM-DD-HHMM>.md` in an `archive` folder beside it. An existing copy is never overwritten and nothing is deleted from the archive.
2. **Rewrites the file** to its two parts: a new handover in place of the old one, each fact checked at that moment against the list file, the state file and the orchestrator, not copied from the old handover; the standing parts carried over and corrected; the `Since the handover` lines folded in or dropped.
3. **Names the archive** in the handover's first lines, with what it holds, so a successor asked about an older moment knows where to look.
4. **Checks the size** against the limit under "Defaults" in `SKILL.md`. A main that finds the file over it at any time archives and rewrites it at once, and tells the person in one line.

## Unattended checks

A train that runs while the person is away needs something that notices a dead piece. Each session sets one recurring scheduled check with `CronCreate` when its train starts and removes it with `CronDelete` when the train ends. Run `CronList` before adding one: one recurring check per session, never more.

What Claude Code does with them: a check fires only while its session is open and idle; it runs up to half its interval late; a recurring check expires after 30 days; it dies with its session.

A check never outlives its train, or it burns usage all night with nobody there. So the first thing every run of a check does is ask whether the train is still running; if not, it removes itself with `CronDelete` in that same turn and does nothing else. For the orchestrator the train is over when nothing the train started is still running and none of its helpers runs. For main it is over when `Train done` has arrived, or when the orchestrator is gone and the state file shows nothing in flight. Removing the check is also a step of sending `Train done`, of handing off, and of main receiving `Train done`: three chances, so one missed step does not leave it running. Remove what `CronList` shows, never what you remember.

- **Orchestrator, every 30 minutes:** is everything my train started still running (background commands, monitors, long runs)? Start a dead monitor again, and a job of the train that you can see died (a crash, low memory, a restart). Anything else found stopped stays stopped, with one line in the work log, because it may have been stopped on purpose. A run that failed is dealt with as the project's rules say. If nothing is wrong, write one word.
- **Main, every 30 minutes:** is the orchestrator alive? Run `ListAgents`: the orchestrator's name in the list means alive. In background mode, `claude agents --json` also gives its `state`: `blocked` means it waits on a question (tell the person, and notify them if away); `failed` or `stopped` means dead. When it is dead: in background mode, and if the person allowed background sessions, open a fresh orchestrator by "Replacing an orchestrator" with the Brief `Take over the running train from the state file.`; otherwise add a `blocker` item and notify the person. If nothing is wrong, write one word.

The checks cover a dead helper and a dead orchestrator. They do not cover main itself dying, because a session's checks die with it, and they do not cover the machine shutting down.

## Local servers for the person's check

A local server is there for the person to look at, so it stays up while they may still look and no longer.

- A check item that needs a server names it and carries its start command and folder from the first time it is written, so the server can come back without the session that started it.
- At `Train done` the orchestrator sets one one-time check, one server hour ahead: stop every server it left up. This is the only check a session may hold beside its recurring one. If main sends `The person is looking` before then, the hour starts again.
- After that, a server starts on demand: the person says they want to look, main runs the item's start command in the background, gives them the address, and stops it when they are done or after a server hour without a word from them about it (one one-time check of main's own).
- A server, or anything else, that was stopped is never started again on a session's own initiative: it may have been stopped on purpose. Only the person asking brings it back.

## After a restart or a resumed session

A session is its name. Everything else you remember about where it runs can be stale after a restart, and judging the partner dead from stale facts opens a second orchestrator beside a live one.

When the machine restarts, the sessions end; the person brings them back with `claude --resume <name>` in the project folder (background sessions: `claude respawn <id>`). A resumed session gets its scheduled checks back, still set for the situation before the restart. Then, main first:

1. Main runs `ListAgents`. With the orchestrator listed, main sends it `Restarted`.
2. Each session removes every check `CronList` shows, and sets one fresh check if the train still runs.
3. The orchestrator starts its monitors again and carries on; work lost to the restart is dealt with as any dead run.

With the orchestrator not listed, tell the person it needs resuming, with the command and the folder.
