// Throwaway pane prototype: made-up data only. No model call, no hook on tools
// or prompts, no log or settings read.
import { atom, read, update } from "claude-code";
import type { EngineInterface, Register, RenderSurface } from "claude-code";

import type { Drawing, Label, View } from "../types";

const PANE = "metamorph";
const LAYOUTS = ["text on picture", "buttons on picture", "labels beside"];
const BLOCKS = ["goal", "context", "skills", "tools", "files", "errors", "result"];
// Keys the pane draws a button for; digits pick a block.
const KEYS = ["l", "p", "n", "c"];
const PICTURE_TERMS = ["xterm-ghostty", "xterm-kitty", "ghostty", "kitty", "iTerm.app"];
// Columns the labels take beside the picture.
const SIDE = 16;
const KEPT = 4;
// Rows of a full pane that are not the chip.
const AROUND = 9;
// Below this, two names on the chip touch (tests/chipDemo.test.js).
const MIN_COLUMNS = 36;
// The colour of a block, so a white name shows on a light theme too.
const UNDER_NAME = "#15181f";

const view = atom({ plugin: "metamorph", key: "view" } as const, {
  mode: "chars",
  layout: 1,
  block: "tools",
  drawings: {},
  command: "",
  copied: false,
} as View);
const CELL = { plugin: "engine", key: "cellPixels" } as const;

// Sizes being drawn right now. Nothing on screen reads it.
const pending = new Set<string>();

type Size = { columns: number; rows: number; pixels: string; block: string };

// Text from another program: no escape sequences and no control or invisible characters, which Text refuses, and cut.
const ESCAPES = /(\x1b\]|\x9d)[^\x07\x1b\x9c]*(\x07|\x9c|\x1b\\)?|(\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]/g;
// Cut by character: half of a pair is refused too.
const plain = (text: string) =>
  Array.from(text.replace(ESCAPES, "").replace(/(?!\s)\p{C}/gu, "").replace(/\s+/g, " ")).slice(0, 200).join("");

async function script($: EngineInterface) {
  const env = await $.process.hookEnv();
  return { env, path: `${env.CLAUDE_PLUGIN_ROOT}/dist/chip/demo.js` };
}

async function draw($: EngineInterface, key: string, size: Size) {
  let drawing: Drawing;
  try {
    const { env, path } = await script($);
    const out = await $.process.run(
      ["node", path, "--json", "--columns", String(size.columns), "--rows", String(size.rows), "--pixels", size.pixels, "--select", size.block],
      { env },
    );
    if (out.exitCode !== 0 || out.isStdoutTruncated) {
      throw new Error(out.stderr.split("\n")[0] || `exit code ${out.exitCode}`);
    }
    drawing = JSON.parse(out.stdout);
  } catch (err) {
    drawing = { error: plain(String(err instanceof Error ? err.message : err)) };
  }
  // A few sizes are kept, so two screens of different widths don't take turns redrawing.
  const keep = (made: Drawing) =>
    update($, view, v => ({ ...v, drawings: Object.fromEntries([...Object.entries(v.drawings), [key, made]].slice(-KEPT)) }));
  try {
    await keep(drawing);
  } catch {
    await keep({ error: "the drawing could not be kept" });
  } finally {
    pending.delete(key);
  }
}

// The drawing this terminal can show, and where its own choice is stored.
async function terminal($: EngineInterface) {
  const term = (await $.env.get("TERM")) ?? "";
  const program = (await $.env.get("TERM_PROGRAM")) ?? "";
  const tmux = Boolean(await $.env.get("TMUX"));
  const pictures = !tmux && [term, program].some(name => PICTURE_TERMS.includes(name));
  const first: View["mode"] = pictures ? "picture" : "chars";
  return { first, key: `drawing:${term}:${program}:${tmux ? "tmux" : ""}` };
}

async function newTerminal($: EngineInterface, surface: RenderSurface) {
  const { path } = await script($);
  // Pasted, such a path would name another folder or add a line.
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) {
    $.ui.toast("No command to paste: the program folder's path holds a line break or an invisible character.");
    return;
  }
  const command = `node '${path.replaceAll("'", "'\\''")}' --show`;
  const overSsh = Boolean((await $.env.get("SSH_CONNECTION")) || (await $.env.get("SSH_TTY")));
  const { platform } = await $.session.info();
  if (platform === "macos" && !overSsh) {
    const quoted = command.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    try {
      const out = await $.process.run([
        "osascript",
        "-e", `tell application "Terminal" to do script "${quoted}"`,
        "-e", 'tell application "Terminal" to activate',
      ]);
      if (out.exitCode === 0) {
        await $.ui.close({ id: PANE });
        return;
      }
    } catch {
      // Falls through to the command to paste.
    }
  }
  let copied = false;
  try {
    copied = (await $.ui.copy({ text: command, surface })).isCopied;
  } catch {
    // The command is on screen either way.
  }
  await update($, view, v => ({ ...v, command, copied }));
}

export const register: Register = on => {
  on("session.start", async ($, e, next) => {
    await $.command.register({
      name: "metamorph",
      description: "Show the metamorph pane prototype",
      immediate: true,
    });
    return next(e);
  });

  on("command.run", { command: "metamorph" }, async ($, e) => {
    const args = e.args.trim();
    if (args !== "" && args !== "trace") {
      $.ui.toast("Not built yet.");
      return {};
    }
    const { first, key } = await terminal($);
    const saved = await $.store.get(key);
    const mode = saved === "picture" || saved === "chars" ? saved : first;
    await update($, view, v => ({ ...v, mode, drawings: {}, command: "" }));
    await $.ui.open({ id: PANE, title: "metamorph", focus: true, columns: 64, rows: 40 });
    return {};
  });

  // A character the pane has no use for would go to the chat input, and the rest
  // of the typing with it. Named keys, chords, Tab and Esc are left alone.
  on("ui.key", { component: "Pane", requestId: PANE }, ($, e, next) => {
    // Named keys are ASCII words, so anything else is typed, however long.
    const typed = e.key.length === 1 || e.key === "space" || /[^\x00-\x7f]/.test(e.key);
    if (!typed || e.ctrl || e.meta || KEYS.includes(e.key)) return next(e);
    // Layout 2 has no room for digit hotkeys, so the digits are read here.
    const block = BLOCKS[Number(e.key) - 1];
    // Not awaited: an answer later than 50 ms lets the key through.
    if (block) $.clock.after(0, () => update($, view, v => ({ ...v, block })));
    return {};
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Image } = $.ui.resolve(e);
    const Raster = e.surface === "terminal" ? $.ui.resolve(e).Raster : undefined;
    const v = await read($, view);
    const { value: cell } = await $.state.get(CELL);
    const cellWidth = cell?.width || 8;
    const cellHeight = cell?.height || 16;

    // A square die: as wide as the pane allows, and no taller than its body.
    const room = e.props.bodyColumns - (v.layout === 3 ? SIDE : 0);
    const tall = e.props.scroll.bodyRows - AROUND;
    // A short inline pane, under the chat in a small terminal, holds no chip.
    // room, not the whole body: labels beside must not be left to wrap under the chip.
    const compact = room < MIN_COLUMNS || tall < Math.round((MIN_COLUMNS * cellWidth) / cellHeight);
    const columns = Math.max(MIN_COLUMNS, Math.min(72, room, Math.floor((tall * cellHeight) / cellWidth)));
    const rows = Math.max(8, Math.round((columns * cellWidth) / cellHeight));
    const scale = Math.min(1, 768 / Math.max(columns * cellWidth, rows * cellHeight));
    const pixels = `${Math.round(columns * cellWidth * scale)}x${Math.round(rows * cellHeight * scale)}`;
    const shape = `${columns}x${rows}:${pixels}:`;
    const key = shape + v.block;

    if (!v.drawings[key] && !pending.has(key)) {
      pending.add(key);
      // A render hook may not write state, so the program runs from a timer.
      $.clock.after(0, () => draw($, key, { columns, rows, pixels, block: v.block }));
    }
    // While a new selection is drawn, the last picture of this size stays up.
    const drawing = v.drawings[key] ?? Object.entries(v.drawings).findLast(([k]) => k.startsWith(shape))?.[1];
    const labels: Label[] = drawing && drawing.error === undefined ? drawing.labels : [];
    const chosen = labels.find(label => label.id === v.block);
    const asText = Raster !== undefined && v.mode === "chars";
    const spot = (label: Label) => (asText ? label : label.picture);

    // iTerm2 shows pictures only from 3.5 and in fullscreen; elsewhere, only where picture was chosen by hand.
    let hint = "";
    if (e.surface === "terminal" && v.mode === "picture") {
      if ((await $.env.get("TERM_PROGRAM")) === "iTerm.app") hint = "iTerm2 shows one only from 3.5 and in fullscreen.";
      else if ((await terminal($)).first === "chars") hint = "This terminal can't show one.";
    }

    const pick = (block: string) => () => update($, view, now => ({ ...now, block }));
    const blockButton = (label: Label, n: number) => (
      <Button
        key={`block-${label.id}`}
        label={label.name}
        hotkey={String(n + 1)}
        {...(label.id === v.block ? { variant: "primary" as const } : {})}
        onPress={pick(label.id)}
      />
    );

    return (
      <Box flexDirection="column">
        <Text dimColor>Prototype: made-up data</Text>
        {v.command !== "" && (
          <Box flexDirection="column">
            <Text>{v.copied ? "Copied. " : ""}Paste this into a terminal on this machine:</Text>
            <Text>{v.command}</Text>
          </Box>
        )}
        {!drawing && <Text>Drawing...</Text>}
        {drawing?.error !== undefined && <Text color="error">The chip program failed: {drawing.error}</Text>}
        {compact && <Text dimColor>A larger window shows the chip.</Text>}
        {compact && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {labels.map(blockButton)}
          </Box>
        )}
        {!compact && drawing && drawing.error === undefined && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            <Box flexDirection="column" width={columns} height={rows} flexShrink={0}>
              {asText && Raster ? (
                <Raster key="chip" columns={columns} rows={rows} cells={drawing.cells} />
              ) : (
                <Image source={{ png: drawing.png }} columns={columns} rows={rows} alt="Chip drawing (made-up data)" />
              )}
              {v.layout === 1 &&
                labels.map(label => (
                  <Box position="absolute" top={spot(label).row} left={spot(label).col + 1}>
                    <Text bold color="#ffffff" backgroundColor={UNDER_NAME}>{label.name}</Text>
                  </Box>
                ))}
              {v.layout === 2 &&
                labels.map(label => (
                  <Box position="absolute" top={spot(label).row} left={spot(label).col}>
                    <Button
                      key={`block-${label.id}`}
                      label={label.name}
                      {...(columns < 50 ? { plain: true as const } : {})}
                      onPress={pick(label.id)}
                    >
                      <Text color="#ffffff" backgroundColor={UNDER_NAME}>{label.name}</Text>
                    </Button>
                  </Box>
                ))}
            </Box>
            {v.layout === 3 && <Box flexDirection="column">{labels.map(blockButton)}</Box>}
          </Box>
        )}
        {!compact && hint !== "" && <Text>No picture? {hint} Press p to go back.</Text>}
        {chosen && (
          <Text>
            <Text bold>{chosen.name}: {String(chosen.number)}</Text> {chosen.sentence}
          </Text>
        )}
        {!compact && v.layout === 1 && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {labels.map(blockButton)}
          </Box>
        )}
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          <Button
            key="layout"
            hotkey="l"
            label={compact ? `Layout ${v.layout}` : `Layout ${v.layout}: ${LAYOUTS[v.layout - 1]}`}
            onPress={() => update($, view, now => ({ ...now, layout: ((now.layout % 3) + 1) as View["layout"] }))}
          />
          <Button
            key="mode"
            hotkey="p"
            label={v.mode === "picture" ? "Picture" : "Characters"}
            onPress={async () => {
              const next = await update($, view, (now): View => ({ ...now, mode: now.mode === "picture" ? "chars" : "picture" }));
              await $.store.set((await terminal($)).key, next.mode);
            }}
          />
          <Button key="terminal" hotkey="n" label="New terminal" onPress={press => newTerminal($, press.surface)} />
          <Button key="close" hotkey="c" role="dismiss" label="Close" onPress={() => $.ui.close({ id: PANE })} />
        </Box>
        <Text dimColor>Keys: l layout, p drawing, n new terminal, c close, 1-7 block</Text>
      </Box>
    );
  });
};
