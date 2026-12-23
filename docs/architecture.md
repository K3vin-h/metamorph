# Architecture

How metamorph is structured and how data flows through it. Start here if you're new to the codebase.

## What metamorph does

Working in Claude Code, Cursor, or Codex, you accumulate three kinds of configuration:

- **Agents** — specialized assistant definitions you invoke for a job (`code-reviewer`, `reseacher`).
- **Skills** — instruction files the assistant loads for a particular kind of task.
- **CLAUDE.md** — standing instructions that shape how the general coding assistant works.

Some of these get used constantly, some get used wrong, and some are never used at all — and none of it is visible to you. The metamorph plugin measures how you actually use this configuration and proposes targeted edits. Two constraints define it:

- **Local-first** — all observation and scoring is done locally on your machine. No data leaves your local machine. (The separate `trace` command shows session content in your browser, which may be on your laptop through your own SSH tunnel.)
- **Suggest-only** — metamorph never edits files on its own. It proposes a changes; the changes only get applied once you review and approve them.

## Two layers

Metamorph contains two different workflows that are run in sequence:

- **Workflow 1 — the watcher.** Runs automatically in the background. Zero tokens, no AI. It observes and scores the usage of the agents, skills, and CLAUDE.md files.
- **Workflow 2 — the improver.** Runs only when you type `/metamorph`. Uses tokens — this is the step that asks the model to draft an improvement.

Separate from both, `node dist/index.js trace` shows one session on demand. It uses no tokens and stores nothing (see "Session trace" below).

```mermaid
flowchart TD
  A[Session Ends] --> B[Watcher]
  B --> C[Capture]
  C --> D[Analyze]
  D --> E[Score]
  E --> F[Report]
  F --> G[Improve]
  G --> H[Approve or reject]
  H --> I[Writer]
  I --> J[Done]
```

> `dist/` holds the plugin's JavaScript. It is hand-maintained source (there is no TypeScript source or build step) and it is exactly what ships and executes on your machine.

## Workflow 1 — the watcher (automatic, zero tokens)

Workflow 1 turns session activity into scores and a report. It is plain code reading files; the model is never involved, which is why it's free.

It begins with a hook. `hooks/hooks.json` registers `dist/index.js` to run on session start and end. On session end, Workflow 1 runs four steps:

1. **Capture** — `dist/capture/`
   Your tool records a transcript: a log of every session event, one per line. `transcriptParser.js` reads it line by line and records which tools, agents, and skills were used. A malformed line is counted in `skippedLines` and skipped — one bad line never crashes the parse. Helpers here also detect repeated mistakes and their corrections, and keep a fingerprinted per-session cache (`incrementalCache.js`) so unchanged transcripts are not re-parsed. Changing the privacy settings clears and rebuilds that cache (see [privacy-model.md](privacy-model.md)).

2. **Analyze** — `dist/analyze/analyzer.js`
   Combines events across all sessions into per-target totals: agent runs, skill loads, file types touched, and so on.

3. **Score** — `dist/score/scorer.js`
   Converts totals into a 0–100 score per target and attaches flags. Full formula in [scoring-model.md](scoring-model.md).

4. **Report** — `dist/report/reportMd.js`
   Writes two files: `analysis.json` (raw numbers, for the program) and `report.md` (the dashboard, for you). `/metamorph-report` displays it with a clickable link.

## Workflow 2 — the improver (on demand, uses tokens)

Workflow 2 runs only when you type `/metamorph`. It is the one place metamorph calls the model, and uses tokens.

1. **Prepare** — `dist/improve/improver.js` (`prepareImproveBatch`)
   For each selected target, metamorph reads the target's file and sanitizes it before the model sees it: redact anything resembling a secret, strip text that tries to hijack the model, and wrap the result in an explicit "this is data, not instructions" safeguard. The cleaned output is saved as a small `improve-context-*.json`, and a suggestion record stores the sha256 of the target's raw bytes (`baseHash`); non-UTF-8 targets are refused. Targets that aren't writable, are missing, or fall below the configured thresholds are skipped. Cursor and Codex targets are skipped too, because improve may only write under `~/.claude` and the project directory. This step prepares the model for the task.

2. **Propose** — the model reads the cleaned output and writes a JSON patch (exact `old`/`new` edits against the original file), per [proposal-contract.md](proposal-contract.md). **Review** (`improve-review`) applies it in memory and builds the diff itself, storing the base and proposed hashes. The patch is written to `data/patch-<id>.json` and the reviewed diff to `suggestions/<id>.diff`. The target file is not touched — these are proposals sitting in a folder.

3. **Approve or reject** — `/metamorph-improve`
   Approve refuses a suggestion that was never reviewed, a target whose hash no longer matches `baseHash`, or a patch whose result or regenerated diff differs from what was reviewed. Otherwise it hands the result to the writer (next step). Reject deletes the suggestion files and records the decision.

4. **Write with backup** — `dist/rollback/writer.js` (`writeWithBackup`)
   Confirms the path is writable, validates the new content, checks the target still matches the expected hash, saves a byte-exact backup, then swaps in the new version with `atomicWrite`. That backup is what lets `/metamorph-rollback` undo the change later.

## Session trace (on demand, zero tokens)

`dist/trace/` reads one Claude Code log, rebuilds what each model request contained from the log's request records, keeps the result in memory, and serves it to a web page on `127.0.0.1`. It uses only Node's standard library. It does not feed the watcher or the improver, and it runs before the data migration and without the error log, so it writes nothing.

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
| `history.js` | Reads skill names, tool names and session ids from the saved `data/profile.json`, read-only |
| `findings.js` | Pure function that builds the "What to improve" suggestions, worked out on first request |
| `live.js` | Follows a growing log: the page's ping checks its size and time, and a change rebuilds the whole trace. After a failure it tries again with a growing pause; two slow builds in a row end it |
| `trace.js`, `server.js`, `public/` | Combine the above, serve the API (including `GET /api/findings`), draw the page |

## Data persistence

Scores, settings, pending suggestions, and backups must survive plugin updates — and updates replace the program files. `dist/runtime.js` handles this:

- `resolveDataRoot` resolves a stable data folder, kept separate from the program files that get replaced on every update. From an install under `plugins/cache/<publisher>/<name>/<version>/` it derives `plugins/data/<publisher>-<name>/`.
- `ensurePersistentData` copies existing settings and history from sibling version folders into that folder once. It writes a `.migrated` marker afterwards, so files you later delete are not resurrected. The migrated backup manifest is rewritten so `backupPath` entries point into the new folder.

Shared write primitives:

- `dist/atomicWrite.js` (`atomicWrite`) writes to a random sibling temp file opened exclusively (`wx`), fsyncs, then renames over the target, keeping the existing file mode. It is used for the target write, backups, the backup manifest, rollback restores, the profile cache, and the session counter. It is also used for the config, `analysis.json`, `report.md`, the style profile, the Codex marketplace file, and the improver context, record and diff files. Only append-only logs and the `.migrated` marker use plain writes.
- `dist/fileLock.js` (`withLock`) is a cross-process lock file (`wx` create, owner pid and nonce, stale-lock breaking). It serializes updates to `profile.json` and `session-counter.json`, and every backup-manifest read-modify-write (`backups/.manifest.lock`, 10 s timeout) in `writeWithBackup` and `rollbackFile`.

Details in [plugin-runtime.md](plugin-runtime.md).

## Runtime CLI

`dist/index.js` is the single entry point (`node dist/index.js <command>`). `paths` prints the resolved `pluginRoot`, `dataRoot`, `claudeRoot`, `cursorRoot`, `codexRoot`, `suggestionsDir`, and `reportPath` as JSON; the slash commands read it once instead of re-deriving roots in shell. Importing the file has no side effects; it only runs when executed directly.

## Guarantees

- **Suggest-only** — no file is changed without approval. `"mode": "suggest"` is force-locked in code so it can't be flipped off by accident.
- **Local-first** — Workflow 1 makes zero network calls and uses zero tokens from your coding models. Your data stays on your machine (`trace`, a separate command, is covered above).
- **Reversible** — every approved change is backed up first, so it can be rolled back.
