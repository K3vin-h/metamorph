# Privacy Model

What metamorph shows, what it withholds, and how it protects you. metamorph runs entirely on your machine, with no network calls, no telemetry and no model calls.

A **transcript** is the session log your tool keeps, one event per line. A **glob** is a filename pattern: `*` matches anything except a slash, `**` matches anything including slashes, so `**/*.env` matches any `.env` file anywhere.

## Session trace

In this development version `trace` shows **facts only**. No text from the log leaves the process: not on the page, not in its data, not in the terminal. What is shown is counts, times, model versions, tool and agent type names from fixed lists, and numbers in place of agent IDs and file paths. A number or time in its own field is shown as it is, so a log written to hide something in its token counts or times could do so. Claude Code's permission rules and `trace.exclude` are followed, and an excluded or denied log is not opened. When a refresh fails, the last facts stay on show, except when the session is now excluded or blocked or the settings can't be used: then they are taken away. The `/metamorph` pane shows the running session's facts under the same rules; a read that fails there removes what it showed before. It also follows the permission rules of the running session, and keeps their deny and ask rules about files in the data folder (mode 0600), so that New terminal and `trace` follow them too. The rest of this section says how the full page (the `main` branch) works.

`node dist/index.js trace <session-id | path>` is a command you run yourself. It reads one Claude Code session log and shows its **full content** in a web page: prompts, replies, tool inputs and results, and the context sent to the model.

While the page is open, `trace` reads the log again whenever it changes, and the privacy settings with it, so a deny rule you add applies from the next change on. A change to the log, a subagent file, `config.jsonc` or the `settings.json` in Claude Code's folder counts; after a rule added elsewhere to a finished session, run the command again. Changes are looked for only while a page is open, so a page opened or reloaded after a change shows the earlier facts until the first refresh. Each time, the log must still be inside `projects` in Claude Code's folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`). If the session is now excluded or blocked, the settings can't be used, you set `read.transcripts` to `off`, or the `config.jsonc` in use is removed (its deny rules are not replaced by the plugin's copy or the defaults), `trace` drops what it showed and says why. If the log or a file can't be read for another reason, it keeps showing the last good version; while the log itself is gone, the settings are not read again, so no change to them (an exclusion, reading turned off, a removed `config.jsonc`) reaches what is shown. In both cases it tries again, at most once a minute once the failures go on. The terminal gets one line with an error code, never log text or a path. A log that takes over 4 seconds to read twice in a row is no longer followed; from then on a new deny rule applies only after you run the command again.

| `read.transcripts` | What `trace` does |
|--------------------|-------------------|
| `redacted`, `full` | Shows full content, scrubbed |
| `off` | Refuses to run |

- **Writes nothing.** Everything stays in memory and is gone when the command stops.
- **Settings are read strictly.** They come from `config.jsonc` in the data folder, or the plugin's copy if the data folder has none. If neither exists, the defaults apply. The command stops and names the file if the file can't be read (including a broken link), is not valid JSON, has a wrong `read.transcripts` value, or has a `read.denyGlobs` that is not a list of up to 100 patterns of 1 to 256 characters. The privacy settings check nothing else.
- **Network.** The server listens on `127.0.0.1` only. The Host name must be `localhost` or `127.0.0.1`. Session data needs the per-run token; the page's own files do not. If you open it through an SSH tunnel, the content travels to your laptop through that tunnel.

## What is withheld

Your `read.denyGlobs` apply (read as in [Deny-read globs](#deny-read-globs); `trace` also reads `~`, `$HOME` and `${HOME}` in a log as your home folder), plus a built-in list that cannot be turned off. Case is ignored. The built-in list:

- any name containing `.env`, and everything in a `.env...` folder
- files and folders ending in `credentials`, folders with `credentials` in the name, and `secrets` files and folders
- data files (such as `.json`, `.yml`, `.txt`, `.db`) with `credentials` in the name, or named `secrets`, `secrets-*` or `secrets_*`
- the `.ssh`, `.aws`, `.gnupg` and `.kube` folders
- `.docker/config.json`, `.config/gh/hosts.yml`, `.netrc`, `.npmrc`, `.pgpass`
- `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `service-account*.json`
- `/proc/<number>/environ` and hidden `_history` files such as `.bash_history`

Login files of container tools, package registries and clusters are withheld like `.env`: Docker and Podman logins, `.npmrc` and the Yarn, pnpm and Bun equivalents, `.pypirc`, Poetry, Maven and Composer logins, kubeconfig files and cluster tokens, Secret manifests, and Helm registry and repository settings. The same holds for commands that print a login without naming a file, such as `kubectl get secret -o yaml`, `kubectl config view --raw`, `docker-credential-* get`, `npm config list` and `helm get values`, and for any text that looks like such a file, whatever its name. The call and its result are withheld as a whole. A password printed alone, with nothing around it that marks it as a login, is not recognised.

Commands that print a secret are withheld with their output, also when no file is named: password managers (`op read`, `pass show`), cloud and cluster logins (`gcloud auth print-access-token`, `vault kv get`), `gh auth token`, and app settings (`heroku config`, `docker compose config`). The Yarn and Bun settings files are withheld by name only in your home folder. In a project they are shown, unless their content holds a login.

This also hides harmless calls: an `echo` that quotes such a command, and a command that only uses a token, such as `GH_TOKEN=$(gh auth token) gh pr list`. A commit message or a search pattern that quotes one is not withheld for that.

Source files such as `secrets.ts` are not on the built-in list, but your own patterns can add them: the default `**/credentials*` also withholds `credentials.ts`. Start your own patterns with `**/` to match anywhere; one starting with `/` never matches.

What gets withheld:

- A tool call that names a denied file: input and result, everywhere they appear. This includes wildcards such as `~/.ssh/*`, shell text passed to any tool as `command`, `cmd`, `code` or `script`, and your own `!` shell commands with their output.
- A call whose output shows lines from a denied file (search results, diffs).
- A file attached to the context whose path matches, and prompts, notices, summaries or injected text that contain its lines.
- A result whose call is not in the log.

The text is replaced by `[withheld: ...]` with the reason. A title keeps at most the tool name, the kind of a denial and a file tool's path. Past 16 different kinds of denial on one call, which no real session has, further titles keep only the kind and tool. The path line under a withheld step keeps a file tool's own path, not paths read out of a shell command.

### Deny-read globs

How a `read.denyGlobs` pattern is read:

| Pattern starts with | Means |
|---------------------|-------|
| `/` (or `//`) | an absolute path, such as `/srv/keys/**` |
| `~/` | a path below your home folder, such as `~/private/**` |
| anything else | a path relative to Claude Code's folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`); for a file outside it, the absolute path without its leading `/` |

A linked home folder or a linked Claude Code folder does not get round a rule: both the link and the real spelling are tried. Not covered:

- links anywhere else, such as a folder inside `~/.claude` that points elsewhere, or a rule or log path that passes through another link: they are not followed
- `~` on its own, `~user/...`, `$HOME` or `${HOME}`, a drive letter (`C:/...`), and `.` or `..` parts in a `/` or `~/` pattern: these match no file, so write `~/...` or `/...`. A backslash in a pattern is not a separator: use `/`
- a folder named without `/**` (`~/private`): that names the folder, not the files in it. In a `/` or `~/` pattern a trailing `/` covers them; in any other pattern a trailing `/` matches no file
- `[abc]` and `{a,b}`: read as written. Apart from `*` and `**`, only `?` is special: it is any one character except `/`, or itself (in a pattern not starting `/` or `~/` it can also make the character before it optional, which only denies more)
- spaces at the start or end of a pattern are not trimmed: they are part of it
- a quoted path with parentheses in a shell command, such as `cat 'app/(auth)/page.tsx'`, is cut at the parentheses: it can miss a rule that names the file, and `app/**` too. A rule that names the folder above them itself (`**/app`) covers it

## Scrubbing

Secrets are scrubbed with `scrubSecrets` plus stricter rules for `trace`. Scrubbed text is marked "redacted". Text that cannot be checked, including a piece holding part of a secret split across two pieces, is withheld. It is best effort.

A stricter filter for screens with text (`dist/trace/safeText.js`) has not passed its attack test and is not used on real logs; its state and limits are in [contracts.md](contracts.md#known-limits-of-the-filter).

**What can get through:**

- a password in a sentence that names it in a way or a language the rules do not know
- a password on a line of its own after `<password>` or `password:`, unless it looks random
- an unquoted value that looks like code (`password = abc.def`, `token: newToken`)
- some tool-specific options, such as `redis-cli -a` or `zip -P`
- a secret with no name next to it and no known token shape
- `cat .*`
- `-C` with a folder given as a wildcard or variable, or named with one to three digits
- a file name built from a variable, an escape such as `\x20`, or a wildcard in the middle (`cat private*notes.txt`), when only your own rule covers it
- `rg --heading` output without line numbers, and headings or `rg --json` output for a name with a space, such as `my prod.env`
- a renamed or linked copy of a denied file, or a script that prints secrets without naming a file
- when only your own rule covers the file: a path over 1,024 characters (only its end is checked), your home folder written `~yourname` or reached by a bare `cd`, a folder reached by `cd` with an option other than `--` (`cd -P folder`), and on Windows Git Bash (`/c/Users/...`) or `\\?\` paths
- a secret split by `__` or `:` inside a tool or skill name, where the name is part of longer text such as a prompt or the `skill` input of a tool other than Skill; names shown as names (also hook names, `<command-name>` tags, types, and denial kinds and API error values that hold `__` or `:`) are checked piece by piece, and joined runs of pieces for recognisable token shapes, and withheld. After 1,000,000 characters of names in one session, which no real session has, names not seen before are withheld unchecked
- the body text of an unknown block, which still shows its type
- a fixed-length `AIza` key that holds `__` itself and is also split by another `__` inside a tool or skill name
- a secret that is known only by the word before it (such as `token`), when `__` or `:` separates the two or falls inside the secret, in a tool or skill name
- text repeating a denied file elsewhere, such as replies and subagent results: it is only scrubbed

**Harmless things that get hidden:**

- most `UPPERCASE=value` settings of 8 or more characters, and words after `token:` or `password:`
- any command that names `.env`, `secrets` or `credentials` as a word, even in a commit message, search pattern or exclude: `git commit -m "rotate secrets"` is withheld
- output with a line like `Fixed in .env:3: text`, because it looks like a search result
- names with `_sk-` and 16 or more characters after it, such as `data_sk-toggleable__content-label`; tool or skill names with a long piece starting with `token`, `secret` or `auth`
- a name with a piece starting `sk_`, `sk-`, `pk_` or `pk-` and 16 or more characters after `sk` or `pk`, counting pieces joined to it, such as `mcp__db__sk_core_search_all_documents`; also `sk__` or `pk__` at the start or after `:`, such as `kit:sk__rotate_all_old_records`
- if you deny an ordinary source file, other attached code that shares lines with it

## Secret patterns

Even when reading is allowed, metamorph scrubs secrets from the trace page and from its error log. It does **not** scrub the diff that `improve-review` prints and saves in `suggestions/<id>.diff`: that shows your file's text as it is. `scrubSecrets` (in `dist/security.js`) finds secret-shaped strings and replaces them with `[REDACTED]`. It matches patterns including:

- API keys and tokens (`sk`, `api_key`, `token`, `secret`, `bearer`, etc.)
- `.env`-style `NAME=value` lines (also when prefixed by a diff `+` or `-`)
- Bearer tokens in headers
- AWS keys (`AKIA…`, `ASIA…`, `AROA…`)
- GitHub tokens (`ghp_…`, `gho_…`, …)
- Slack tokens (`xox…`)
- npm login tokens
- Google API keys (`AIza…`)
- JWTs (always start with `eyJ`)
- Vendor tokens (GitHub fine-grained, GitLab, Slack app and webhook, Stripe, npm, Hugging Face, Google OAuth, SendGrid, Linear, Supabase)

Scrubbing is best-effort pattern matching, not a guarantee.
- Private-key blocks (`-----BEGIN … PRIVATE KEY-----`), including blocks with no algorithm prefix and truncated blocks with no `END` line

## What leaves your machine

`trace` listens on your machine's loopback address only, and sends content to the browser that has its token. Your settings, backups and suggestions are plain files on your machine. Data saved by version 1 stays in the data folder, and you can delete it by hand.
