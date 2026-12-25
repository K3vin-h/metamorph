# Architecture

How metamorph is structured. Version 2 is in development: the parts below are the ones that exist today.

## Session trace (zero tokens)

In this development version `trace` shows facts only, no text from the log (see [contracts.md](contracts.md)).

`node dist/index.js trace` shows one session on demand. `dist/trace/` reads one Claude Code log, rebuilds what each model request contained from the log's request records, keeps the result in memory, and serves it to a web page on `127.0.0.1`. It uses only Node's standard library. It runs before the data migration and without the error log, so it writes nothing.

| File | Purpose |
|------|---------|
| `cli.js` | Arguments, startup messages, errors |
| `findSession.js` | Resolves a session ID or path inside `~/.claude/projects` |
| `readSession.js` | Streams log rows, counting skipped and unknown ones |
| `requests.js` | Rebuilds the list of entries each request sent |
| `steps.js` | Builds the ordered trace |
| `classify.js`, `shellFiles.js` | Label each entry's source; find file paths in simple shell read commands |
| `skills.js` | Skill marks at a step |
| `sensitive.js`, `privacy.js` | Secret scrubbing, denied paths, privacy settings |
| `limits.js`, `limitSources.js`, `rules.js`, `excludeConfig.js` | Claude Code's own deny and ask rules, and what the user excluded. Not yet used by the page |
| `history.js` | Gives no saved history until run records exist |
| `findings.js` | Pure function that builds the "What to improve" suggestions, worked out on first request |
| `live.js` | Follows a growing log: the page's ping checks its size and time, and a change rebuilds the whole trace. After a failure it tries again with a growing pause; two slow builds in a row end it |
| `trace.js`, `server.js`, `public/` | Combine the above, serve the API (including `GET /api/findings`), draw the page |

## Agent chip

`dist/chip/` draws one agent of a multi-agent overview (the shape in [contracts.md](contracts.md)) as a die of seven blocks. The pane and the web page use it.

| File | Purpose |
|------|---------|
| `scene.js` | One agent as seven blocks, with every log text cleaned. Also runs in the browser |
| `agentTree.js` | Who started whom, for the agent list. Also runs in the browser |
| `cells.js` | The chip as terminal characters, or as a plain list where it does not fit |
| `picture.js` | The chip as a PNG |
| `draw.js`, `demo.js` | Draw from an overview file; the made-up drawing of `/metamorph demo` |
| `session.js` | The running session's facts, drawn for the pane or a terminal |

## Improve and rollback

No command creates new suggestions at the moment. What is kept is the safe half of the flow, which a later release calls again:

1. **Review** (`improve-review`, `dist/improve/improver.js`) applies a JSON patch in memory, builds the diff itself and stores the base and proposed hashes. See [proposal-contract.md](proposal-contract.md).
2. **Approve or reject** (`improve-approve`, `improve-reject`). Approve refuses a suggestion that was never reviewed, a target whose hash changed, or a patch whose result differs from what was reviewed.
3. **Write with backup** (`dist/rollback/writer.js`) checks permission and content, saves a byte-exact backup, then swaps in the new version. `rollback-file` and `rollback-run` restore it.

## Data persistence

Settings, pending suggestions and backups survive plugin updates. See [plugin-runtime.md](plugin-runtime.md).

Shared write primitives:

- `dist/atomicWrite.js` (`atomicWrite`) writes to a random sibling temp file opened exclusively (`wx`), fsyncs, then renames over the target, keeping the existing file mode.
- `dist/fileLock.js` (`withLock`) is a cross-process lock file (`wx` create, owner pid and nonce, stale-lock breaking). It serializes every backup-manifest read-modify-write (`backups/.manifest.lock`, 10 s timeout).

## Guarantees

- **Suggest-only.** No file is changed without approval. `"mode": "suggest"` is force-locked in code.
- **Local-first.** No network calls and no model calls. `trace` shows session content in your browser, which may be on your laptop through your own SSH tunnel.
- **Reversible.** Every approved change is backed up first.
