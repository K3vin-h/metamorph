// The pane: the running session's facts, or made-up data for /metamorph demo. No model
// call and no hook on tools or prompts. The mod reads no log or settings itself; its program does.
import { atom, read, update } from "claude-code";
import type { EngineInterface, Register, RenderSurface } from "claude-code";

import type { Drawing, Frame, Label, View } from "../types";

const PANE = "metamorph";
const LAYOUTS = ["text on picture", "buttons on picture", "labels beside"];
const BLOCKS = ["goal", "context", "skills", "tools", "files", "errors", "result"];
// Keys the pane draws a button for; digits pick a block.
const KEYS = ["r", "l", "p", "n", "c"];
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

// The program gives up at 20 s (dist/chip/session.js); this is for one that cannot.
const TIMEOUT_MS = 30_000;
const FACTS = "This session: facts only, no text from the log";
const NO_LOG = "This session keeps no log on this machine.";
const FAILED = "The facts program failed.";
// The program's reason codes. Nothing else it says, and no error's words, reach the pane.
const WHY: Record<string, string> = {
  "no-log": "There is no session log that can be read yet.",
  settings: "Reading transcripts is off, or metamorph's settings can't be used.",
  blocked: "Your permission rules do not let metamorph open this session.",
  excluded: "You exclude this session.",
  "too-large": "The session log is too large to read.",
  failed: "The facts of this session could not be worked out.",
  slow: "Working out the facts of this session took too long.",
};
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const view = atom({ plugin: "metamorph", key: "view" } as const, {
  source: "session",
  mode: "chars",
  layout: 1,
  block: "tools",
  drawings: {},
  reads: 0,
  command: "",
  copied: false,
} as View);
const CELL = { plugin: "engine", key: "cellPixels" } as const;
// The permission rules in force now, which can hold ones that are in no settings file.
const RULES = { plugin: "engine", key: "rules" } as const;

// Drawings being made right now. Nothing on screen reads it.
const pending = new Set<string>();

type Size = { columns: number; rows: number; pixels: string; block: string };

// Text from another program: no escape sequences and no control or invisible characters, which Text refuses, and cut.
const ESCAPES = /(\x1b\]|\x9d)[^\x07\x1b\x9c]*(\x07|\x9c|\x1b\\)?|(\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]/g;
// Cut by character: half of a pair is refused too.
const plain = (text: string) =>
  Array.from(text.replace(ESCAPES, "").replace(/(?!\s)\p{C}/gu, "").replace(/\s+/g, " ")).slice(0, 200).join("");

async function script($: EngineInterface, name: "demo" | "session") {
  const env = await $.process.hookEnv();
  return { env, path: `${env.CLAUDE_PLUGIN_ROOT}/dist/chip/${name}.js` };
}

async function demoDrawing($: EngineInterface, size: Size): Promise<Drawing> {
  try {
    const { env, path } = await script($, "demo");
    const out = await $.process.run(
      ["node", path, "--json", "--columns", String(size.columns), "--rows", String(size.rows), "--pixels", size.pixels, "--select", size.block],
      { env },
    );
    if (out.exitCode !== 0 || out.isStdoutTruncated) {
      throw new Error(out.stderr.split("\n")[0] || `exit code ${out.exitCode}`);
    }
    return JSON.parse(out.stdout);
  } catch (err) {
    return { error: plain(String(err instanceof Error ? err.message : err)) };
  }
}

async function sessionDrawing($: EngineInterface, size: Size, log: string): Promise<Drawing> {
  let out;
  try {
    if (!log) return { error: NO_LOG };
    const { env, path } = await script($, "session");
    const { value: rules } = await $.state.get(RULES);
    out = await $.process.run(
      ["node", path, "--json", "--log", log, "--columns", String(size.columns), "--rows", String(size.rows), "--pixels", size.pixels],
      { env, timeoutMs: TIMEOUT_MS, stdin: JSON.stringify(rules ?? null) },
    );
  } catch {
    return { error: "The facts program could not be run, or took too long." };
  }
  if (out.isStdoutTruncated) return { error: "The facts program's output was cut." };
  if (out.exitCode !== 0) return { error: FAILED };
  try {
    const made = JSON.parse(out.stdout);
    if (typeof made.reason === "string") return { error: WHY[made.reason] ?? WHY.failed! };
    return made.frames && made.labels && made.notices ? made : { error: FAILED };
  } catch {
    return { error: FAILED };
  }
}

async function draw($: EngineInterface, key: string, source: View["source"], size: Size, log: string) {
  const drawing = await (source === "session" ? sessionDrawing($, size, log) : demoDrawing($, size));
  // A few sizes are kept, so two screens of different widths don't take turns redrawing.
  const keep = (made: Drawing) =>
    update($, view, v => {
      // Asked for before the last "Read again": too old to keep, or to drop what was read since.
      if (source === "session" && !key.startsWith(`session:${v.reads}:`)) return v;
      // A read that failed may mean the session is now excluded: what was read before goes too.
      const old = Object.entries(v.drawings).filter(([k]) => !(made.error !== undefined && source === "session" && k.startsWith("session:")));
      return { ...v, drawings: Object.fromEntries([...old, [key, made]].slice(-KEPT)) };
    });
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
  const { source } = await read($, view);
  const { env, path } = await script($, source === "session" ? "session" : "demo");
  const { platform, transcriptPath } = await $.session.info();
  // The session goes by ID, so the command never shows the log's path.
  const id = transcriptPath?.split(/[\\/]/).pop()?.replace(/\.jsonl$/, "") ?? "";
  if (source === "session" && !SESSION_ID.test(id)) {
    $.ui.toast("No command to paste: this session keeps no log that can be named by its ID.");
    return;
  }
  // The same settings folders as here: another terminal may not have them, and they hold the exclusions.
  const set = { CLAUDE_CONFIG_DIR: await $.env.get("CLAUDE_CONFIG_DIR"), CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA };
  const folders = source === "session" ? Object.entries(set).filter((pair): pair is [string, string] => Boolean(pair[1])) : [];
  // Pasted, such a path would name another folder or add a line.
  if ([path, ...folders.map(([, value]) => value)].some(text => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))) {
    $.ui.toast("No command to paste: a folder's path holds a line break or an invisible character.");
    return;
  }
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const command = folders.map(([name, value]) => `${name}=${quoted(value)} `).join("")
    + `node ${quoted(path)} --show${source === "session" ? ` --session ${id}` : ""}`;
  const overSsh = Boolean((await $.env.get("SSH_CONNECTION")) || (await $.env.get("SSH_TTY")));
  if (platform === "macos" && !overSsh) {
    const escaped = command.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    try {
      const out = await $.process.run([
        "osascript",
        "-e", `tell application "Terminal" to do script "${escaped}"`,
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
      description: "Show this session's facts (demo: made-up data)",
      immediate: true,
    });
    return next(e);
  });

  on("command.run", { command: "metamorph" }, async ($, e) => {
    const args = e.args.trim();
    if (args !== "" && args !== "trace" && args !== "demo") {
      $.ui.toast("Not built yet.");
      return {};
    }
    const { first, key } = await terminal($);
    const saved = await $.store.get(key);
    const mode = saved === "picture" || saved === "chars" ? saved : first;
    const source = args === "demo" ? "demo" : "session";
    await update($, view, (v): View => ({ ...v, source, mode, drawings: {}, reads: v.reads + 1, command: "" }));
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
    const session = v.source !== "demo";
    // Only session.info: $.session.identity is the account. The log's path goes to the program; the key holds only
    // its file name, the session, so another session's facts are never shown as this one's.
    const log = session ? (await $.session.info().then(info => info.transcriptPath, () => undefined)) ?? "" : "";
    // A session's one read covers every block; the demo draws each selection.
    const of = session ? `session:${v.reads}:${log.slice(log.lastIndexOf("/") + 1)}` : "demo";
    const shape = `${of}:${columns}x${rows}:${pixels}:`;
    const key = session ? shape : shape + v.block;

    if (!v.drawings[key] && !pending.has(key)) {
      pending.add(key);
      // A render hook may not write state, so the program runs from a timer.
      $.clock.after(0, () => draw($, key, session ? "session" : "demo", { columns, rows, pixels, block: v.block }, log));
    }
    // While a new selection is drawn, the last picture of this size stays up.
    const drawing = v.drawings[key] ?? Object.entries(v.drawings).findLast(([k]) => k.startsWith(shape))?.[1];
    const labels: Label[] = drawing && drawing.error === undefined ? drawing.labels : [];
    const frame: Frame | undefined = drawing && drawing.error === undefined ? (drawing.frames ? drawing.frames[v.block] : drawing) : undefined;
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
        <Text dimColor>{session ? FACTS : "Prototype: made-up data"}</Text>
        {v.command !== "" && (
          <Box flexDirection="column">
            <Text>{v.copied ? "Copied. " : ""}Paste this into a terminal on this machine:</Text>
            <Text>{v.command}</Text>
          </Box>
        )}
        {!drawing && <Text>Drawing...</Text>}
        {drawing?.error !== undefined && <Text color="error">{session ? drawing.error : `The chip program failed: ${drawing.error}`}</Text>}
        {compact && <Text dimColor>A larger window shows the chip.</Text>}
        {compact && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {labels.map(blockButton)}
          </Box>
        )}
        {!compact && frame && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            <Box flexDirection="column" width={columns} height={rows} flexShrink={0}>
              {asText && Raster ? (
                <Raster key="chip" columns={columns} rows={rows} cells={frame.cells} />
              ) : (
                <Image source={{ png: frame.png }} columns={columns} rows={rows} alt={`Chip drawing (${session ? "this session, facts only" : "made-up data"})`} />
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
          <Button key="again" hotkey="r" label="Read again" onPress={() => update($, view, now => ({ ...now, drawings: {}, reads: now.reads + 1 }))} />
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
        <Text dimColor>Keys: r read again, l layout, p drawing, n new terminal, c close, 1-7 block</Text>
        {drawing?.status !== undefined && <Text dimColor>Main agent: {drawing.status}</Text>}
        {drawing?.notices?.map(notice => <Text dimColor>{notice}</Text>)}
      </Box>
    );
  });
};
