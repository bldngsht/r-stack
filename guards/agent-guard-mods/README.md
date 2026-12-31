# agent-guard-mods

A folder for small guard mods for Claude Code, the terminal coding agent. It holds one, [secrets-guard](secrets-guard/README.md), which keeps API keys and other secrets out of the conversation.

## What it does

Claude cannot open, write or print `.env` files, private keys and other secret files, and a key that still shows up in a tool's output is masked before Claude reads it. Two tools, `env_list` and `env_set`, let Claude work with `.env` by key name without being shown a stored value.

Example: Claude runs `cat .env`. The command does not run, and Claude reads ``secrets-guard stopped this: `cat` would print .env. Nothing was run.`` Later it runs `gh auth token`; the command runs, and Claude reads `ghp_…[masked]` instead of the token.

## Needs

- Claude Code 2.1.287 or later, which runs mods (plugins with a `hooks/hooks.json` naming a TypeScript module). `claude --version` prints yours.
- Windows, macOS or Linux. secrets-guard understands Bash and PowerShell command lines.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install secrets-guard --marketplace bldngsht/r-stack
```

With Claude Code 2.1.339 or later it installs at once, for all your projects. Earlier versions ask you to confirm the marketplace and choose a scope. If the reply asks for it, run `/reload-plugins`.

From a shell (Claude Code 2.1.292 or later), then start a new session:

```
claude plugin install secrets-guard --marketplace bldngsht/r-stack
```

The marketplace can also be a git URL or the path of a local copy of the repository.

There are no settings.

## Remove

```
/plugin uninstall secrets-guard
```

It leaves nothing behind.

## Limits

secrets-guard is a seat belt, not a guarantee. It lowers the chance that a key ends up in the conversation, in a transcript or in a model provider's logs; it does not make that impossible. In particular:

- Masking only knows the formats in [secrets.ts](secrets-guard/hooks/secrets.ts): private key blocks, keys shaped like Anthropic, OpenAI, AWS access key ids, GitHub, Slack, Google, Stripe live keys, Resend, JWTs and Supabase personal tokens, and upper-case assignments such as `DB_PASSWORD=...`. A key in any other shape passes through unmasked.
- Command checks read the command text. They are a net, not a boundary: a script that reads `.env` itself, `python -c "print(open('.env').read())"`, copying the file under another name and printing the copy, or decoding an encoded key all get past them. Masking then catches only the formats above.
- Output is masked for Bash, PowerShell, Read, Grep and WebFetch. Output of other tools, including MCP servers, is not checked.
- Only file names are checked. A secret kept in a file with an ordinary name (`config.json`, `notes.txt`) is read like any other file, and only masking stands between it and Claude.
- `env_set` takes the value as a tool argument, so a value Claude sets is in the conversation. It is meant for values Claude generates or that you chose to share, not for pasting a key you want kept out.
- Nothing protects a key you paste into the prompt yourself, or a key already in the conversation before the mod was installed.
- It controls what Claude reads, not what programs do. A program Claude runs can still read keys from the environment or from `.env` and send them anywhere.
- Rotate any key you believe the model has seen. Use a real secret manager for production secrets.

## Development

The tests run with Claude Code's mod test runner, from this folder:

```
claude plugin validate secrets-guard
claude plugin test secrets-guard
```

Test fixtures never hold a key-shaped string: fake keys are assembled at run time from repeated characters.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
