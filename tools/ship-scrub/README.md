# ship-scrub

A check that fails when files about to be shipped to the public carry traces of how they were built: absolute paths from your machine, `localhost` and private-network addresses, notes addressed to an AI assistant, tracker ids, personal emails, source maps that point at your disk, and any names or terms you list as private.

These traces are easy to miss. A comment written during a session with a coding assistant, a source map built on a laptop, a TODO with a colleague's name: each ends up in a deployed bundle or a public repository, and anyone who opens "view source" can read it.

## Example

```text
$ node ~/tools/ship-scrub/bin/ship-scrub.mjs
dist/app.js.map:1:26  error  sourcemap-paths/map-file  D:/work/site/src/app.js
src/api.js:1:25  error  private-hosts/loopback  http://localhost:3000
src/app.js:1:12  error  ai-traces/assistant-talk  as the user asked
src/app.js:2:10  error  tracker-ids/id  PROJ-42
src/contact.js:1:23  error  emails/address  dana@mailbox.dev
src/paths.js:1:24  error  local-paths/home-folder  C:\\Users\\dana\\projects\\site\\assets
src/theme.js:1:23  error  terms/word  bluefinch
7 errors, 0 warnings in 6 files. 6 files scanned.
```

Each line is `file:line:column  severity  rule/check  matched text` (long matches are shortened to 60 characters). The exit code is 1 when there is at least one error, 0 when there are none (warnings alone do not fail), and 2 on a usage error, a bad config, or a file that cannot be read.

## How it compares

Secret scanners such as [gitleaks](https://github.com/gitleaks/gitleaks) and [trufflehog](https://github.com/trufflesecurity/trufflehog) find keys and tokens, and AI-code linters such as [aislop](https://github.com/scanaislop/aislop) and [stopslop](https://github.com/mgiovani/stopslop) judge code quality and leftover chat phrasing. ship-scrub overlaps with the latter on assistant phrasing in comments, and adds what neither covers: local paths, private hosts, source map paths and your own private terms, checked on the files you actually serve. Run it next to a secret scanner, not instead of one.

## Needs

Node.js 20 or later, on Windows, macOS or Linux. No npm packages.

## Install

It is not on npm. Get the repository with `git clone https://github.com/bldngsht/r-stack.git`, then copy its folder `tools/ship-scrub` to one of two places:

- **Outside your projects**, for example `~/tools/ship-scrub`, to run it by hand on any project. In the project folder: `node ~/tools/ship-scrub/bin/ship-scrub.mjs`.
- **Inside a project**, for example `tools/ship-scrub`, so that a hook or a CI job finds it. Its own tests and examples hold planted traces, so add this entry to the project's config (see "Config"): `{ "path": "tools/ship-scrub/**", "reason": "The checker's own tests and examples hold planted traces." }`

## Remove

Delete the folder, the `ship-scrub.config.json` you wrote, and the hook or CI step that runs it. It writes no files of its own.

## Usage

`ship-scrub` below stands for `node <ship-scrub folder>/bin/ship-scrub.mjs`.

```text
ship-scrub [options] [paths...]

  --dist <dir>       Scan a build output folder: every file counts as served
                     and .gitignore is not applied. Can be repeated.
  --config <file>    Config file (default: ship-scrub.config.json, if present).
  --disable <rules>  Comma-separated rule groups to switch off.
  --json             Print findings as JSON.
  --list-rules       Print each rule group with an example.
  --version          Print the version.
  -h, --help         Print this help.
```

Paths default to the current folder. Folders are scanned in **source mode**: `.gitignore` files are respected (including those between the git repository root and the scanned folder), `node_modules` and `.git` are skipped, and so are binary files (known binary extensions, or a NUL byte in the first 8000 bytes, as git decides) and files over 10 MB. A file named on the command line is scanned even if `.gitignore` lists it. Symbolic links are not followed.

`--dist dist` scans a build output folder in **dist mode**: build folders are usually git-ignored, so `.gitignore` is not applied there, and every finding is an error, including those that are warnings in source mode. When `--dist` is given without paths, only the dist folders are scanned.

## What it catches

| Rule group | Default | What it reports |
| --- | --- | --- |
| `local-paths` | on | Error: a path inside a user's home folder, because it leaks a name: `C:\Users\<name>\...` (also escaped as `C:\\Users\\...` and with forward slashes), `/Users/<name>/...`, `/home/<name>/...`, WSL mounts (`/mnt/c/Users/<name>/...`) and shell `~<name>/...` paths, including inside `file://` URLs. Placeholder names are ignored (see below). Any other drive path with at least one folder (`D:\work\app`) is a warning in source mode and an error in `--dist` mode. |
| `private-hosts` | on | `localhost`, `127.x.x.x` and `[::1]` as a URL host or with a port; private and link-local IPv4 ranges (`10/8`, `172.16/12`, `192.168/16`, `169.254/16`) and `100.64/10` (used by Tailscale and carrier-grade NAT); tailnet names (`*.ts.net`); `.local`, `.internal`, `.lan`, `.localdomain` and `.home.arpa` URL hosts. |
| `ai-traces` | on | Attribution lines anywhere (`Co-Authored-By:` naming an AI tool, "Generated with ..."). In comments only: AI tool names, phrases addressed to or written by an assistant ("as the user asked", "here's the updated", "rest of the code unchanged", "ignore previous instructions"), and TODO/FIXME notes that name a person (`TODO(alex)`, `FIXME: @alex`). |
| `emails` | on | Email addresses. |
| `sourcemap-paths` | on | `.map` files and inline base64 source maps whose `sources` or `sourceRoot` hold a local path or a `file:` URL. |
| `tracker-ids` | off | Issue ids matching a pattern you configure, such as `ABC-123`. |
| `terms` | off | Words or regular expressions you list in the config. |

`ship-scrub --list-rules` prints each group with an example.

## Decisions that keep false positives low

Each of these is a trade: it hides some real traces to avoid many false ones. If one does not suit your project, add a term or an allow entry.

- **Markdown code in source mode is a warning.** A `localhost` URL inside a fenced code block or an inline code span of a Markdown file is a warning in source mode, because a README that says "open `http://localhost:5173`" documents a dev server. In `--dist` mode it is an error: a served page should not point at anyone's machine. This applies to `private-hosts` only.
- **Documentation URLs are not private hosts.** A private host in the path or query of another URL (`https://example.com/guides/localhost-setup`) is ignored. Public documentation addresses such as `192.0.2.x` (RFC 5737) are not private and never matched.
- **A bare `localhost` counts only in a comment.** In code, `hostname === 'localhost'` is usually a dev-mode check, not a leaked address. As a URL host or with a port it counts everywhere.
- **`.local` and similar names count only as URL hosts**, so `this.local` in code is not a finding. `*.ts.net` counts anywhere.
- **Reserved email domains are ignored**: `example.com`, `example.org`, `example.net`, and the `.example`, `.test`, `.invalid` and `.localhost` domains. Also ignored: `git@` SSH remotes, and names such as `logo@2x.png` that end in a file extension.
- **AI tool names count only in comments.** Visible text that mentions a product is the writer's choice. Tool names are matched case-sensitively, and "Cursor" only as "Cursor AI", "Cursor agent" or "Cursor Composer", because "cursor" is common in code. Attribution lines count anywhere.
- **Only home folders are errors in source mode.** A home folder path names a person; a path such as `D:\work\app` usually appears in tests and docs as an example, so in source mode it is a warning. In `--dist` mode it is an error: served files should not carry any path from a build machine.
- **Placeholder names in home folders are ignored**: `<name>`, `you`, `user`, `username`, `example`, `alex`, `jane` and `john` (case-insensitive), so documentation can write `C:\Users\you\project`. Add your own with `"placeholderNames"` in the config. The system accounts `Public`, `Default`, `Default User`, `All Users` and `Shared` are ignored too, as are Windows system folders (`C:\Windows\...`, `C:\ProgramData\...`).
- **`/Users/` and `/home/` count only at the start of a path** and only with something after the user folder, so `https://example.com/home/` is not a finding.
- **`~name/` counts only after whitespace, `=` or the start of a line**, as a shell would expand it. Quoted `"~package/..."` imports used by bundlers are not home paths.
- **The config file in use is never scanned**, since it lists your private terms.

## Config

Put `ship-scrub.config.json` in the folder you run from, or pass `--config <file>`. Every key is optional; an unknown key, a bad value or an invalid regular expression stops the run with exit code 2 and a message naming the field.

```json
{
  "rules": {
    "emails": false,
    "tracker-ids": { "pattern": "\\b(?:PROJ|OPS)-\\d+\\b" }
  },
  "terms": [
    "bluefinch",
    { "regex": "project[- ]?falcon" },
    { "word": "Acme Labs", "caseSensitive": true },
    { "regex": "internal-\\w+", "wholeWord": false }
  ],
  "allow": [
    { "path": "docs/**", "rule": "private-hosts", "reason": "Contributor docs explain the local dev server." },
    { "text": "contact@your-company.com", "reason": "The public contact address may appear on any page." }
  ],
  "placeholderNames": ["me", "your-name"]
}
```

- `rules`: switch groups on or off with `true` or `false`. `tracker-ids` takes `{ "pattern": "<regex>" }` (case-sensitive) and stays off without one. `--disable` on the command line switches groups off for one run.
- `terms`: a string is an exact word or phrase. An object has either `word` or `regex`, plus optional `caseSensitive` (default `false`) and `wholeWord` (default `true`; letters, digits, underscore and accented Latin letters count as word characters). A regex that matches empty text is rejected.
- `allow`: each entry needs a `reason` and at least one of `path` or `text`, and may add `rule`. An entry accepts a finding when every field it sets matches: `path` is a gitignore-style glob matched against the path relative to the config file's folder (a glob without a slash matches a name at any depth; a folder matches everything inside it), `text` is the exact matched text as printed in full by `--json`, `rule` is a rule group. Accepted findings are counted in the summary.
- `placeholderNames`: names to ignore in home folder paths, added to the defaults (`<name>`, `you`, `user`, `username`, `example`, `alex`, `jane`, `john`). Compared case-insensitively.

`ship-scrub.config.example.json` in this folder is the config for running ship-scrub on its own folder. Its tests and rule examples hold traces on purpose and are accepted by path; the few findings in this README's examples are accepted one by one, by exact text.

## Use it as a pre-push hook

`.githooks/pre-push`, made executable, with `git config core.hooksPath .githooks` run once:

```sh
#!/bin/sh
# Block the push when the project's files carry build traces.
node tools/ship-scrub/bin/ship-scrub.mjs || {
  echo "ship-scrub found traces; fix them or add an allow entry with a reason." >&2
  exit 1
}
```

## Use it in CI

A GitHub Actions step after the build, checking both the sources and the served output:

```yaml
- name: Check for build traces
  run: node tools/ship-scrub/bin/ship-scrub.mjs . --dist dist
```

`--json` prints `{ "findings": [...], "summary": {...} }`; each finding has `file`, `line`, `column`, `rule`, `check`, `severity` and the full `text`.

## Limits

- It reads files, not a deployed site. Response headers, server error pages and anything a server adds at runtime are out of reach; scan the build output with `--dist`, and check headers separately.
- Comments are found with small per-language scanners (C-style, CSS, HTML/Markdown with embedded scripts and styles, `#` comments), not full parsers. Regex literals and template strings in JavaScript can confuse them, and files of other types have no comment checks.
- Patterns are heuristics. A site route that starts with /home/ and has two more segments looks like a home folder, `TODO(perf)` looks like a named TODO, and a public contact email on your site is reported; accept these with an allow entry. Paths with spaces are reported up to the first space.
- Only UTF-8 text is decoded. Base64 blobs other than inline source maps, minified identifiers and image metadata are not inspected.
- It does not look at git history or commit messages. A trace removed today is still in older commits of a public repository.
- It finds traces; it does not remove them.

## Tests

```
node --test
```

The tests write their sample files to a temporary folder and remove it.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
