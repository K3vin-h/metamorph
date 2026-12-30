# Privacy Model

What metamorph shows, what it withholds, and how it protects you. metamorph runs entirely on your machine, with no network calls, no telemetry and no model calls.

A **transcript** is the session log your tool keeps, one event per line. A **glob** is a filename pattern: `*` matches anything except a slash, `**` matches anything including slashes, so `**/*.env` matches any `.env` file anywhere.

## Session trace

The trace shows **facts only**: the web page, its data, the `/metamorph` pane, the separate terminal and the command's own messages hold no text from any log. There is no setting that changes this. It opens one session, when you ask.

### What leaves the process

- **Numbers:** counts of steps, requests, calls, failures, tokens and lines added, removed or read; lengths in milliseconds; numbers for agents, files, steps, turns and repeated checks.
- **Times:** when the session started, and times counted from then.
- **The session ID**, when the log's file name is one.
- **Fixed words:** tool names from a fixed list (every other tool is "MCP tools" or "other tools"), the built-in agent types, step types, model names rebuilt from family and version, states and outcomes, `test`, `build`, `lint`, words for what a command did ("Ran the tests", "Ran a command"), and metamorph's own notices.
- **Whether a check passed or failed**, as yes, no or unknown. When the exit status can't say, it is read from the test, lint or build tool's own summary in the command's output; only the answer is kept, and nothing is read this way while file contents are withheld.
- **Program names from a fixed list** (such as `git`, `npm` or `grep`), for a command that is simple enough to recognise. Arguments, other programs, pipes and chains are never shown.
- **Names of your own agents and skills** (`plugin:name` for a plugin's).

Numbers and times are shown as they are, so a log written to hide something in its token counts or times could do so.

### Names, and what "names are not shown" means

A name is shown only when the log's agent type or skill exactly matches a file or folder name on your disk: `agents/*.md` and `skills/*/` in Claude Code's folder, in the session's project `.claude`, and in the installed plugins. The name shown is the one from the disk. No file is opened for it, and folders your rules withhold are skipped. Links count only in Claude Code's own `agents` and `skills` folders. Only lowercase letters, digits, `-` and one `:` are accepted, up to 64 characters, and a short name that fits two entries stays unnamed.

Without a name an agent is "custom agent" and a skill "name not shown". This happens with `trace.names: false`, when there is no matching file, and when file contents are withheld: a settings file or rule can't be read with certainty, the session's folder or its worktree's main checkout is gone or unknown, or the running session's rules are missing; then the notice "Names are not shown, because file contents are withheld." appears. A name can show a client or project: turn names off, or exclude that agent, before you share your screen.

### Hidden agents

An agent is hidden when `trace.exclude` covers it (**excluded**) or your permission rules deny its log (**denied**). Its log is not opened and it has no row, block, name, time or number. Its info file (`agent-<id>.meta.json`), which can hold a task description, is still read, for its type and place only: they decide what else is hidden. A `Read` rule on `agent-<id>.*` stops that too. The journal of a workflow run (`journal.jsonl`), which holds what all its agents answered, hidden ones too, is read as well, only to learn which agents ended; no answer is kept or shown, and a `Read` rule on the journal stops that. While any agent is excluded, agents of an unknown type, agents whose parent can't be found, and agents an excluded agent started are excluded too.

What a hidden agent still tells:

- **how many there are** ("Without 2 hidden agents.");
- in its parent: the step that started it, as "Started an agent that isn't shown", with no time and no link, and the call in the parent's counts;
- in its parent's time: the wait for it, as waiting for agents. A wait is never counted as work, but its length can be seen.

The parent's own reply may also describe the hidden agent's work; the trace shows no reply text.

### What the times mean

A wait for your permission is inside the tool's time, because the log does not mark it. Background work is not counted: a background call ends when it returns.

### Your rules

Claude Code's permission rules, `trace.exclude` and `trace.names` are followed. Since no file name or content is shown, `read.denyGlobs` changes nothing on screen except that names are not read from a folder or file it covers. `read.transcripts: "off"` makes `trace` refuse; `redacted` and `full` show the same facts. A log is not opened when its session ID is excluded, or when your own rules or your organization's deny it. Which project a session belongs to stands only in its log, so for `trace.exclude.projects` and a project's own rules the log is read first for the folders the session ran in, and nothing else of it is kept. That reading stops at the first excluded folder. For a project's own `Read` rule it can't stop early: such a log is read to its end before it is refused. To keep a log from being opened at all, exclude its session ID or put the rule in your own settings. A session is excluded when **any** folder it ran in is excluded, or can't be told.

A log must be allowed, and its ID not excluded, under these names: the path it was given by, its path as named below Claude Code's folder, its real path, and the names that links directly in `projects/`, or directly in a folder there, give it. Not looked for: links deeper than that, links outside `projects/`, hard links, and names below a link to `projects/` itself or to a folder above it. A rule about one of those names, or an exclusion of one, applies only when you open the session by that path. The links are not looked at when every rule could be read, none is about reading and no session ID is excluded; otherwise a log with more than 64 names from links, or a `projects/` with more than 2,000 links to check, is not opened. While a session is read, rules loaded for one agent's files may be used for the next ones for up to 20 ms. The rules are checked again before every answer: when limits or names changed, the held facts are dropped before the session is read again. When the session may no longer be shown (excluded, blocked, settings unusable, `read.transcripts: "off"`, the `config.jsonc` in use removed), the facts go and a fixed sentence says why. When only a log or file can't be read, the last facts stay on show. The terminal gets one line with an error code, never log text or a path.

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

## What is stored and what is sent

The pane also follows the permission rules of the running session, and keeps their deny and ask rules about files, and the added folders, in the data folder (`data/limits/`, mode 0600, see [data files](configuration.md#data-files)), so that New terminal and `trace` follow them too. Files and folders that metamorph makes in the data folder are for your account only (mode 0600 and 0700). If that file is there but damaged, the session is not shown until `/metamorph` in that session saves the rules again.

**Writes nothing else.** `trace` writes nothing to disk. Facts are held in memory and are gone when the command or pane closes.

**Network.** The server listens on `127.0.0.1` only. The Host name must be `localhost` or `127.0.0.1`. Session data needs the per-run token; the page's own files do not. If you open it through an SSH tunnel, the facts travel to your laptop through that tunnel.

**Settings are read strictly.** They come from `config.jsonc` in the data folder, or the plugin's copy if the data folder has none. If neither exists, the defaults apply. `trace` stops and names the file if the file can't be read, is not valid JSON, has a wrong `read.transcripts` value, or has a `read.denyGlobs` that is not a list of up to 100 patterns of 1 to 256 characters.

## The text filter

A filter for screens that show log text (`dist/trace/safeText.js`) has not passed its attack test. It is not used: the trace shows no text. Its state and limits are in [contracts.md](contracts.md#known-limits-of-the-filter).

## Secret patterns

The trace does not scrub text, because it shows none. metamorph scrubs secrets from its error log. `scrubSecrets` (in `dist/security.js`) finds secret-shaped strings and replaces them with `[REDACTED]`. It matches patterns including:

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
- Private-key blocks (`-----BEGIN … PRIVATE KEY-----`), including blocks with no algorithm prefix and truncated blocks with no `END` line

The error log also hides (`dist/hookErrors.js`):

- the user and password in an address (`postgres://user:password@host`)
- `Authorization` and `Cookie` headers to the end of the line, and `Basic` logins
- the value after a name such as `password`, `token`, `x-api-key`, `aws_secret_access_key`, `AccountKey` or `sig` and a `=` or `:`
- more token prefixes, such as those of Google (`ya29.`), PyPI, DigitalOcean, Doppler, Supabase (`sb_secret_`), Groq, xAI, Perplexity, Replicate, Shopify, Sentry, Vault, Notion, Databricks, Atlassian, Docker, Amazon Bedrock and GitLab runners, Slack refresh tokens, Telegram bot tokens and Azure client secrets

It hides more than needed in rare cases, such as the word after `token:`. For a damaged file it records fixed text, never the parser's message, which can quote the file.

Scrubbing is best-effort pattern matching, not a guarantee.

## What leaves your machine

`trace` listens on your machine's loopback address only, and sends facts to the browser that has its token. Your settings and backups are plain files on your machine. Data saved by version 1 stays in the data folder, and you can delete it by hand.
