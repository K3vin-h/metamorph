# Plugin Runtime

How metamorph is packaged and how it preserves your data across updates.

## Packaging

metamorph is a Claude Code plugin. `.claude-plugin/plugin.json` (with `marketplace.json`) describes it, and `hooks/hooks.json` names its mod module, `hooks/register.tsx`. It registers one command, `/metamorph`, which opens a pane with four views of the running session's facts (`/metamorph demo`: made-up data); its only session hook is on the end of a session: after `/clear` or `/resume`, an open pane looks at the next session a second later. It changes nothing in Claude Code. The pane reads no log itself: it runs `dist/chip/session.js` for one view at a time. The pane needs Claude Code 2.1.337 or newer, which `plugin.json` declares under `engines`. The command line is `dist/index.js`.

`package.json`, `plugin.json` and `marketplace.json` list the **same version number**. `tests/packageValidation.test.js` fails if they drift apart.

### Plugin root and data root

Inside `dist/index.js` the plugin root is decided once, by `resolvePluginRoot` in `dist/runtime.js`: the folder the program runs from. `CLAUDE_PLUGIN_ROOT` only keeps its own spelling of that folder (below). The `paths` subcommand prints the resolved roots as JSON.

The data root is resolved by `resolveDataRoot` (below).

## Data persistence across updates

Every plugin faces the same problem: updating to a new version replaces the program files. If metamorph kept your settings inside those files, an update would wipe them.

metamorph stores your data in a separate, stable folder that updates don't touch. The logic is in `dist/runtime.js`:

- **`resolveDataRoot`** decides where the data folder is. It uses `CLAUDE_PLUGIN_DATA` when set. Otherwise it derives it from the install path, translating the throwaway install location `plugins/cache/{publisher}/{name}/{version}/` into the permanent home `plugins/data/{publisher}-{name}/`. Outside a `cache` layout (for example a local checkout) the plugin folder itself is the data root.
- **Folders named by the environment.** A project's settings can set environment variables, so these folders are not taken on trust.
  - `CLAUDE_PLUGIN_ROOT` counts only when it is the folder the program runs from. Any other value is ignored with one line on stderr.
  - `CLAUDE_PLUGIN_DATA` is refused when it is a relative path (including `~/...`), a loop of links, or inside the current project: `CLAUDE_PROJECT_DIR`, `CLAUDE_CODE_PROJECT_DIR` and the working directory, all checked. Every step of the path as written is checked, with links resolved, so a link in the project is refused wherever it points. Folders are compared as files (device and inode), so another spelling of the same folder does not help. A project that is your home folder (`HOME`, which project settings cannot set) or lies above it does not count. A shell standing in the data folder is accepted when no `.claude` folder there or above it, below home, marks it as a project. From a deleted working folder, a data folder under a folder with a `.claude` is refused too; a shell standing outside the project, with neither variable set, does not see it (a known limit).
  - Always accepted: a path below `~/.claude/plugins/data` or `~/.claude/plugins/cache` (not `marketplaces`, which holds other people's repositories), and the folder metamorph would use anyway.
  - A refused data folder stops the command with exit code 1 and one line: going on with another folder would leave your settings and deny rules out. An empty variable counts as not set.
  - When the named folder holds no `config.jsonc`, the defaults apply, deny rules included. The first `paths`, `rollback-list` or `improve-list` on such a folder warns, then puts the shipped settings in it; later runs say nothing. `trace` writes nothing.
- **`ensurePersistentData`** runs at startup (for every command except `trace`, which writes nothing and also skips the error log). The first time, it copies settings and history from the plugin's own folder into the permanent folder — only files not already present (`copyPathIfMissing`), so it never overwrites newer data; the backup list is merged, not copied — and then writes a `.migrated` marker. With the marker present it does nothing, so a file you delete is not copied back. It never reads a neighbouring folder, so nothing is imported from another version or clone. A damaged backup list is named in a warning, and a copy of it is kept as `backups/manifest.json.corrupt-<time>`. Damaged records are left out, counted, and the valid ones are merged. If a list can't be parsed at all, nothing is merged and `.migrated` is not written, so the merge runs after you repair it; the other files are copied once (marked by `.copied`).

`trace` uses the same data folder to find `config.jsonc`, and falls back to the plugin folder's copy, then to the defaults. It does not pick up settings left in an older version's folder either.

The files in the data folder are listed in [configuration.md](configuration.md#data-files).

### Data left in an older version's folder

Older builds of version 1 could keep settings and backups inside their own version folder, and version 1.2.8 and earlier copied them over from there. This version does not. You are affected only if the data folder has no `.migrated` file (or had none before this version first ran) and an older folder next to the plugin holds `backups/`, `config.jsonc`, `data/` or `suggestions/`. Until you bring them over, `rollback-list` shows nothing from that folder and your settings there do not apply: **defaults are used, so `read.transcripts: "off"`, your `denyGlobs` and your `write.deny` are gone**. Claude Code can delete old version folders, so do not wait.

Set the two folders first (adjust the version numbers):

```sh
OLD=~/.claude/plugins/cache/metamorph/metamorph/<old version>
NEW=~/.claude/plugins/cache/metamorph/metamorph/<new version>
DATA=~/.claude/plugins/data/metamorph-metamorph
```

**Follow these steps in order, settings first.** Any metamorph command pointed at `$OLD` writes into `$OLD`: a `.migrated` marker, and the shipped default `config.jsonc` if `$OLD` has none. Copied later, that default would replace your own settings, deny rules included.

**1. Bring your old settings over, before you run anything.** This copies `$OLD/config.jsonc` only when `$DATA` has no settings of its own: no `config.jsonc`, or one identical to the new shipped default. Otherwise it changes nothing:

```sh
if [ ! -f "$OLD/config.jsonc" ] || cmp -s "$OLD/config.jsonc" "$NEW/config.jsonc" || cmp -s "$OLD/config.jsonc" "$DATA/config.jsonc"; then
  echo "No settings to copy from $OLD: $DATA is left as it is"
elif [ ! -f "$DATA/config.jsonc" ] || cmp -s "$DATA/config.jsonc" "$NEW/config.jsonc"; then
  mkdir -p "$DATA"
  cp "$OLD/config.jsonc" "$DATA/config.jsonc"
else
  echo "Merge by hand what you want to keep from $OLD/config.jsonc into $DATA/config.jsonc"
fi
```

The shipped default changed between versions, so an old default you never edited also differs from the new one. Do not merge it over newer settings.

**2. Copy the backups, history and suggestions.** Backups are listed with their full path, so the list has to be rewritten. The backups are copied only when `$DATA` has none: no list or an empty one, and no `.metamorph-bak` file. Files already in `$DATA` are not overwritten: where both folders have a suggestion or history file of the same name, the one in `$DATA` wins and the old one stays in `$OLD`.

```sh
if { [ -f "$DATA/backups/manifest.json" ] && ! grep -Eq '"entries": *\{\}' "$DATA/backups/manifest.json"; } ||
   [ -n "$(find "$DATA/backups" -name '*.metamorph-bak' 2>/dev/null)" ]; then
  echo "$DATA already holds backups: restore the old ones with the commands in step 3"
elif [ -f "$OLD/backups/manifest.json" ]; then
  mkdir -p "$DATA/backups"
  cp -Rn "$OLD/backups/." "$DATA/backups/"
  cp "$OLD/backups/manifest.json" "$DATA/backups/manifest.json"
  sed -i.orig "s|$OLD/backups/|$DATA/backups/|g" "$DATA/backups/manifest.json"
fi
for name in data suggestions; do
  if [ -d "$OLD/$name" ]; then mkdir -p "$DATA/$name" && cp -Rn "$OLD/$name/." "$DATA/$name/"; fi
done
```

**3. Only if step 2 said `$DATA` already holds backups:** restore from the old folder without copying, from your project folder. These commands use the settings in `$OLD`, not those in `$DATA`:

```sh
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-list
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-file <path>
```
