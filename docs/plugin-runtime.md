# Plugin Runtime

How metamorph is packaged and how it preserves your data across updates.

## Packaging

metamorph is a Claude Code plugin. `.claude-plugin/plugin.json` (with `marketplace.json`) describes it, and `hooks/hooks.json` names its mod module, `hooks/register.tsx`, a placeholder for now. It registers one command, `/metamorph`, which opens a prototype pane filled with made-up data; it registers no session hook. The command line is `dist/index.js`.

`package.json`, `plugin.json` and `marketplace.json` list the **same version number**. `tests/packageValidation.test.js` fails if they drift apart.

### Plugin root and data root

Inside `dist/index.js` the plugin root is `CLAUDE_PLUGIN_ROOT`, or the parent of `dist/` when it is unset or empty. The `paths` subcommand prints the resolved roots as JSON.

The data root is resolved by `resolveDataRoot` (below).

## Data persistence across updates

Every plugin faces the same problem: updating to a new version replaces the program files. If metamorph kept your settings inside those files, an update would wipe them.

metamorph stores your data in a separate, stable folder that updates don't touch. The logic is in `dist/runtime.js`:

- **`resolveDataRoot`** decides where the data folder is. It uses `CLAUDE_PLUGIN_DATA` when set, unless that is a relative path or lies inside the current project (a project's settings can set it): then it is ignored with one line on stderr, and the same holds for a `CLAUDE_PLUGIN_ROOT` there. The program's own folder and `~/.claude/plugins/` are never refused. Otherwise it derives it from the install path, translating the throwaway install location `plugins/cache/{publisher}/{name}/{version}/` into the permanent home `plugins/data/{publisher}-{name}/`. Outside a `cache` layout (for example a local checkout) the plugin folder itself is the data root.
- **`ensurePersistentData`** runs at startup (for every command except `trace`, which writes nothing and also skips the error log). The first time, it copies settings and history from the plugin's own folder into the permanent folder — only files not already present (`copyPathIfMissing`), so it never overwrites newer data — and then writes a `.migrated` marker. With the marker present it does nothing, so a file you delete is not copied back. It never reads a neighbouring folder, so nothing is imported from another version or clone.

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

**1. Bring your old settings over, before you run anything.** This copies `$OLD/config.jsonc` only if it exists and differs from the shipped default, and keeps a backup of the one in `$DATA`:

```sh
if [ -f "$OLD/config.jsonc" ] && ! cmp -s "$OLD/config.jsonc" "$NEW/config.jsonc"; then
  mkdir -p "$DATA"
  [ -f "$DATA/config.jsonc" ] && cp "$DATA/config.jsonc" "$DATA/config.jsonc.$(date +%Y%m%d%H%M%S).bak"
  cp "$OLD/config.jsonc" "$DATA/config.jsonc"
else
  echo "No settings of your own in $OLD: $DATA is left as it is"
fi
```

If `$DATA` already had settings of its own, compare the two files and merge by hand what you want to keep from the backup.

**2. Copy the backups, history and suggestions.** Backups are listed with their full path, so the list has to be rewritten. The list in `$DATA` is replaced only when it is missing or empty; files already in `$DATA` are not overwritten:

```sh
if [ -f "$DATA/backups/manifest.json" ] && ! grep -Eq '"entries": *\{\}' "$DATA/backups/manifest.json"; then
  echo "$DATA already lists backups: restore the old ones with the commands in step 3"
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

**3. Only if step 2 said `$DATA` already lists backups:** restore from the old folder without copying, from your project folder. These commands use the settings in `$OLD`, not those in `$DATA`:

```sh
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-list
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-file <path>
```
