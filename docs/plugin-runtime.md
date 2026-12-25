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
- **`ensurePersistentData`** runs at startup (for every command except `trace`, which writes nothing and also skips the error log). The first time, it copies existing settings and history from the current and sibling version folders into the permanent folder — only files not already present (`copyPathIfMissing`), so it never overwrites newer data — and then writes a `.migrated` marker. With the marker present it does nothing, so a file you delete is not copied back.

`trace` uses the same data folder to find `config.jsonc`, and falls back to the plugin folder's copy, then to the defaults. Since it skips the migration, it does not pick up settings left in an older version's folder.

The files in the data folder are listed in [configuration.md](configuration.md#data-files).
