# Architecture

How metamorph is structured. This is version 2.

## Session trace (zero tokens)

The trace shows facts only, no text from any log (shapes and rules: [contracts.md](contracts.md)). It reads each allowed log of one session once, makes one snapshot, and draws four views from it: Agents, Flame graph, Timeline and Steps. It uses only Node's standard library and calls no model. `node dist/index.js trace` runs before the data migration and without the error log, so it writes nothing.

```text
logs -> facts.js (limits.js, names.js, factsLog.js, time.js) -> snapshot { overview, flame, traces }
snapshot -> cli.js, live.js, server.js -> public/ (web page)
snapshot -> chip/session.js, scene.js -> hooks/register.tsx (pane) or chip/terminal.js
```

| File in `dist/trace/` | Purpose |
|------|---------|
| `cli.js` | Arguments, startup messages, errors |
| `findSession.js` | Resolves a session ID or path inside `~/.claude/projects` |
| `facts.js` | Finds the logs, applies the limits, builds the snapshot; `stillAllowed` |
| `factsLog.js` | Reads one log into steps, requests and calls, keeping no text |
| `time.js` | Who was doing what, when |
| `commands.js` | What a command did, in fixed words |
| `names.js` | Names of your own agents and skills, from file and folder names |
| `factsCheck.js` | The last check on every answer: only fixed strings, names and whole numbers |
| `limits.js`, `limitSources.js`, `rules.js`, `excludeConfig.js` | Claude Code's deny and ask rules, and `trace.exclude` |
| `live.js` | Follows a growing session, and drops the facts when limits or names change |
| `server.js`, `public/` | The loopback server and the web page |
| `privacySettings.js`, `loginFiles.js` | metamorph's own `read` settings, and the secret-file names that are always denied |
| `readSession.js`, `steps.js`, `requests.js`, `shellFiles.js` | Reading rows and shell commands |
| `trace.js`, `findings.js`, `skills.js`, `history.js`, `classify.js`, `privacy.js`, `sensitive.js`, `safeText.js` and the other filter files | Parked: the step details and text filter. No command or page calls them, and `trace` and the pane do not load them (`tests/traceLoaded.test.js`) |

| File in `dist/chip/` | Purpose |
|------|---------|
| `flame.js`, `layout.js`, `pattern.js`, `words.js` | Grouping, sizes, places, art and every sentence. Node and the page run the same files |
| `session.js`, `scene.js` | One view of the snapshot, for the pane or a terminal |
| `terminal.js`, `flameCells.js`, `cells.js`, `picture.js` | Characters, the separate terminal and the PNG |
| `demo.json` | The made-up session of `/metamorph demo` |

## Improve and rollback

No command creates new suggestions at the moment. What is kept is the safe half of the flow, which a later release calls again:

1. **Review** (`improve-review`, `dist/improve/improver.js`) applies a JSON patch in memory, builds the diff itself and stores the base and proposed hashes. See [proposal-contract.md](proposal-contract.md).
2. **Approve or reject** (`improve-approve`, `improve-reject`). Approve refuses a suggestion that was never reviewed, a target whose hash changed, or a patch whose result differs from what was reviewed.
3. **Write with backup** (`dist/rollback/writer.js`) checks permission and content, saves a byte-exact backup, then swaps in the new version. `rollback-file` and `rollback-run` restore it, one step back only: see [undo](configuration.md#undo).

## Data persistence

Settings, pending suggestions and backups survive plugin updates. See [plugin-runtime.md](plugin-runtime.md).

Shared write primitives:

- `dist/atomicWrite.js` (`atomicWrite`) writes to a random sibling temp file opened exclusively (`wx`), fsyncs, then renames over the target, keeping the existing file mode.
- `dist/fileLock.js` (`withLock`) is a cross-process lock file (`wx` create, owner pid and nonce, stale-lock breaking). It serializes every backup-manifest read-modify-write (`backups/.manifest.lock`, 10 s timeout).

## Guarantees

- **Suggest-only.** No file is changed without approval. `"mode": "suggest"` is force-locked in code.
- **Local-first.** No network calls and no model calls. `trace` shows a session's facts in your browser, which may be on your laptop through your own SSH tunnel.
- **Reversible.** Every approved change is backed up first.
