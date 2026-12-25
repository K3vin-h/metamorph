# Plugin Runtime

How metamorph is packaged and how it preserves your data across updates.

## Packaging

metamorph is a Claude Code plugin. `.claude-plugin/plugin.json` (with `marketplace.json`) describes it, and `hooks/hooks.json` names its mod module, `hooks/register.tsx`, a placeholder for now. It registers one command, `/metamorph`, which opens a prototype pane filled with made-up data; it registers no session hook. The command line is `dist/index.js`.

`package.json`, `plugin.json` and `marketplace.json` list the **same version number**. `tests/packageValidation.test.js` fails if they drift apart.

### Plugin root and data root

Inside `dist/index.js` the plugin root is the first non-empty of `CLAUDE_PLUGIN_ROOT`, `PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT`, `CODEX_PLUGIN_ROOT`, falling back to the parent of `dist/`. The `paths` subcommand prints the resolved roots as JSON.

The data root is resolved by `resolveDataRoot` (below).

## Data persistence across updates

Every plugin faces the same problem: updating to a new version replaces the program files. If metamorph kept your settings inside those files, an update would wipe them.

metamorph stores your data in a separate, stable folder that updates don't touch. The logic is in `dist/runtime.js`:

- **`resolveDataRoot`** decides where the data folder is. It uses the first set of `CLAUDE_PLUGIN_DATA`, `PLUGIN_DATA`, `CURSOR_PLUGIN_DATA`, `CODEX_PLUGIN_DATA`; otherwise it derives it from the install path, translating the throwaway install location `plugins/cache/{publisher}/{name}/{version}/` into the permanent home `plugins/data/{publisher}-{name}/`. Outside a `cache` layout (for example a local checkout) the plugin folder itself is the data root.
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

To restore without copying anything, point metamorph at the old folder, from your project folder:

```sh
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-list
CLAUDE_PLUGIN_DATA="$OLD" node "$NEW/dist/index.js" rollback-file <path>
```

To move the data over, copy it. Backups are listed with their full path, so the list has to be rewritten. Do this only if `$DATA/backups/manifest.json` is missing or says `"entries": {}`, because it is replaced; otherwise use the commands above.

```sh
mkdir -p "$DATA/backups"
cp -R "$OLD/backups/." "$DATA/backups/"
sed -i.orig "s|$OLD/backups/|$DATA/backups/|g" "$DATA/backups/manifest.json"
```

Copy `config.jsonc` (it replaces the one in `$DATA`), `data/` and `suggestions/` with `cp` the same way, if `$OLD` has them.
