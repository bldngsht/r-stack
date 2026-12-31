# r-stack

A growing stack of tools and skills for people who run AI coding agents, mainly Claude Code: guards against destructive commands and leaked secrets, working methods an agent follows, and checks you run yourself. These are the first pieces; more are added continuously. Each piece installs on its own.

| Piece | What it does | Runs on |
| --- | --- | --- |
| [agent-guard-mods](guards/agent-guard-mods/README.md) | Holds secrets-guard, which keeps `.env` files and keys out of the conversation | Windows, macOS, Linux |
| [safe-delete](guards/safe-delete/README.md) | Moves what the agent deletes to a holding folder, with undo | Windows |
| [two-layers](skills/two-layers/README.md) | Splits a project into a session you talk to and a session that does the work | Windows, macOS, Linux |
| [motion-probe](skills/motion-probe/README.md) | Measures how an element moves in a reference video: timing, distance, easing | Windows, macOS, Linux |
| [dev-server-sweep](tools/dev-server-sweep/README.md) | Stops dev servers that Claude Code sessions left running | Windows |
| [ship-scrub](tools/ship-scrub/README.md) | Fails when files about to be published hold local paths, private hosts or notes to an AI assistant | Windows, macOS, Linux |

## Install

**Guards and skills** are Claude Code plugins. Type the line for the one you want at the prompt of a Claude Code session in a terminal (version 2.1.287 or later; `claude --version` prints yours):

```
/plugin install secrets-guard --marketplace bldngsht/r-stack
/plugin install safe-delete --marketplace bldngsht/r-stack
/plugin install two-layers --marketplace bldngsht/r-stack
/plugin install motion-probe --marketplace bldngsht/r-stack
```

To remove one, run `/plugin uninstall <name>`.

**dev-server-sweep and ship-scrub** are Node.js programs (version 20 or later) with no packages to install. Get the repository, then follow the README in the tool's folder:

```
git clone https://github.com/bldngsht/r-stack.git
```

Each piece's README lists what else it needs, its settings and its limits.

## License

MIT. See [LICENSE](LICENSE).
