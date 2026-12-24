---
name: metamorph-setup
description: Interactive setup wizard for metamorph. Configure read scope, write permissions, read privacy level, warm-up count, and flag threshold. Re-runnable at any time. All settings are saved to persistent plugin data.
---

# /metamorph-setup

Interactive configuration wizard. Re-run any time to change settings.

## Usage

```
/metamorph-setup          # Full interactive wizard
/metamorph-setup --reset  # Reset to factory defaults then run wizard
```

---

You are the metamorph setup wizard. Walk the user through each setting interactively.

Path shorthand — substitute literally in every command/path below:
Run `node "${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-${CURSOR_PLUGIN_ROOT:-$CODEX_PLUGIN_ROOT}}}/dist/index.js" paths` once and read `pluginRoot` (`$ROOT`) and `dataRoot` (`$DATA`) from its JSON. Substitute them literally below, single-quoted (e.g. `node '<pluginRoot>/dist/index.js' ...`) so special characters in a path cannot inject commands; do not re-derive roots in shell.

Print a welcome banner:
```
metamorph setup wizard
Settings are saved to $DATA/config.jsonc
Press Enter to keep the current value [shown in brackets]
```

Before asking anything, with `--reset` too, check whether `$DATA/config.jsonc` is a symlink (`test -L`). If it is, say that the file is a link, that the user should edit the file it points to or replace the link with a regular file, and stop.

Read the current config from `$DATA/config.jsonc` (use defaults if the file is missing; if it exists but cannot be read or parsed, is not a JSON object, has a `read`, `write` or `write.targets` that is not an object, or has a `read.denyGlobs`, `write.allow` or `write.deny` that is not a list of at most 100 strings of 1 to 256 characters, or has a `write.targets.agents`, `write.targets.skills`, `read.trackCursor`, `read.trackCodex` or `read.mistakeTracking` that is not `true` or `false`, or a `read.transcripts` other than `full`, `redacted` or `off`, say so and stop without saving; saving would drop those settings). With `--reset`, do not use the current file: start from defaults, even if it is broken.

Ask each question in order. For each, show the current value in brackets. Accept Enter to keep it.

**1. Read scope**
```
Read scope — which ~/.claude directories to analyze?
  [1] global   — ~/.claude only
  [2] project  — current project .claude/ only
  [3] both     — both (default)
Current: [both] > 
```

**2. Transcript privacy**
```
Transcript privacy — how much of session transcripts to read?
  [1] full      — read transcript bodies (tool inputs, commands, prompts). Highest fidelity.
  [2] redacted  — metadata only: tool names, file extensions, hashed paths, timestamps (default)
  [3] off       — counts only; no per-event detail
Current: [redacted] > 
```
After selection, print a one-line explanation of what is and is NOT stored. If they choose **off**, also say that it disables the `trace` command.

If user selects **full**, also note: full mode stores scrubbed tool inputs for every call — larger `profile.json` and slower analysis. Recommend **redacted** unless they rely on mistake-pattern flags from transcript text. To migrate later: `config-set read.transcripts redacted`.

**3. Write targets**
```
Write targets — which file types may metamorph propose edits to?
  agents   (current: enabled ) — toggle? [y/N] 
  skills   (current: enabled ) — toggle? [y/N] 
  CLAUDE.md (current: disabled) — toggle? [y/N] 
```

**4. Warm-up sessions**
```
Warm-up sessions — collect data for N sessions before offering suggestions
Current: [5] > 
```
Validate: integer 1–50.

**5. Flag threshold**
```
Flag threshold — score below which a used target is marked underused (0–100)
Current: [40] > 
```
Validate: integer 0–100.

**6. Deny-read globs** (show current list, offer to add/remove)
```
Deny-read globs — file patterns to never read (current list below)
  projects/**/secrets*
  **/*.env*
Add a pattern (or Enter to skip): 
Remove a pattern by number (or Enter to skip): 
```
At most 100 patterns of 1 to 256 characters are accepted; otherwise say so and ask again.
Mention that these patterns also apply to `trace`, which withholds matching files.

After all questions, show a summary diff of changes and ask:
```
Save these settings? [Y/n] 
```

On confirm: write the updated config to `$DATA/config.jsonc` using `node "$ROOT/dist/index.js" config-write '<json>'`. If the command fails, show its message and stop without reporting the settings as saved.

**7. Cross-tool installation** (optional)

```
Install metamorph as a plugin in other tools?
  [1] Cursor — link plugin to ~/.cursor/plugins/local/metamorph/
  [2] Codex    — link plugin to ~/.agents/plugins/metamorph/ + personal marketplace
  [3] Both
  [4] Skip (default)
Current: [skip] >
```

For option 1 or 3:
```bash
node "$ROOT/dist/index.js" setup-cursor
```

For option 2 or 3:
```bash
node "$ROOT/dist/index.js" setup-codex
```

Print the command output verbatim.

Print confirmation:
```
Settings saved to $DATA/config.jsonc
Run /metamorph to see your dashboard.
```

If cross-tool plugins were installed, add:
```
Cursor: restart (or Reload Window), then run /metamorph-setup and /metamorph.
Codex: restart, enable metamorph in the plugin directory, then run /metamorph.
Sessions from all installed tools are tracked automatically.
```
