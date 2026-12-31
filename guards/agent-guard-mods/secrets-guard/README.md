# secrets-guard

## In plain words

Claude cannot open, write or print your `.env` files, private keys and other secret files. If a key still shows up in what a command prints or a file holds, it is masked to its first four characters before Claude reads it, for example `ghp_…[masked]`. When Claude needs to know which keys a project has, or to set one, it uses two tools that work by key name and never show a stored value.

To install it, type the first line at the prompt of a Claude Code session in a terminal; the second removes it:

```
/plugin install secrets-guard --marketplace bldngsht/r-stack
/plugin uninstall secrets-guard
```

Needs Claude Code 2.1.287 or later, on Windows, macOS or Linux. There are no settings.

## What it does

- **Secret files.** `.env` and `.env.<anything>` (except `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `.netrc`, `.npmrc`, `.pypirc`, `credentials`, `credentials.json`, files ending in `.pem`, `.key`, `.p12`, `.pfx`, `.keystore`, `.jks`, `secret(s).json|yaml|yml|toml`, and `service-account*.json` / `service_account*.json`. Matching is by file name, case-insensitive, with either slash.
- **Refused calls.** Read, Grep, Edit, Write, MultiEdit and NotebookEdit on a secret file are refused with a message that points Claude to `env_list` and `env_set`. A Bash or PowerShell command is refused when one of its parts would print a secret file (`cat .env`, `grep KEY .env.local`, `Get-Content .env`, `python app.py < .env`, `echo $(cat .env)`) or every environment variable (`env`, `printenv`, `export`, `set` with no arguments, `Get-ChildItem Env:`). Refused calls never run.
- **Masking.** The output of Bash, PowerShell, Read, Grep and WebFetch is scanned before Claude reads it. Private key blocks become `[private key masked by secrets-guard]`; keys in known formats keep their first four characters (`sk-a…[masked]`); upper-case assignments such as `DB_PASSWORD=...` or `STRIPE_SECRET: "..."` keep the name and lose the value. Source code such as `API_KEY = process.env.API_KEY` is left intact so Claude can still edit it. A toast says how many keys were masked.
- **Fails closed.** If the check itself breaks, the call is refused, or its output is withheld, rather than passed through unchecked.
- **`env_list`** (`mcp__secrets-guard__env_list`): every `.env` file in the working folder, or one file you name, as key names with the length of each value (`OPENAI_API_KEY  hidden · 37 chars`), plus the keys the code reads (`process.env.X`, `import.meta.env.X`, `os.environ`, `os.getenv`, `Deno.env.get`) that no `.env` file sets. Up to 2,000 code files are scanned; `node_modules`, `.git`, `.next`, `dist` and `build` are skipped.
- **`env_set`** (`mcp__secrets-guard__env_set`): sets one key in a `.env` file (default `.env` in the working folder), replacing its line or adding it, quoting the value when it needs it and keeping the file's line endings. The reply gives the value's length, never the value.

## Limitations

See "Limits" in the [README one folder up](../README.md). In short: it is a seat belt, not a guarantee. Command checks read text and can be got around; masking knows a fixed list of formats; output of MCP tools is not checked; a value set through `env_set` passes through the conversation as a tool argument.

It runs on every tool call (a text check, and a scan of the output for the tools listed above) and draws nothing per redraw.

## License

MIT. The text is in [LICENSE](../../../LICENSE); take it along when you copy this folder on its own.
