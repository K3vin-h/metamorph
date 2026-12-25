import { expect, mock, test } from "claude-code/testing";

import { register } from "./register";

const PANE = {
  plugin: "metamorph",
  component: "Pane",
  requestId: "metamorph",
  surface: "terminal",
  props: {
    title: "metamorph",
    isFocused: false,
    bodyColumns: 80,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const;

// A folder name that breaks careless quoting.
const ROOT = `/tmp/a b's "c"`;
const SHELL = `node '/tmp/a b'\\''s "c"/dist/chip/demo.js' --show`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const NAMES = ["GOAL", "CONTEXT", "SKILLS", "TOOLS", "FILES", "ERRORS", "RESULT"];
const PROGRAM = `${ROOT}/dist/chip/session.js`;
const ID = "0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d";
const TRANSCRIPT = `/home/nobody/.claude/projects/-made-up/${ID}.jsonl`;
const FACTS = "This session: facts only, no text from the log";

// What the session program answers; a test changes it to make a read fail.
type Facts = { reason?: string; stdout?: string; exitCode?: number; truncated?: boolean; rejects?: boolean; notice?: string; transcript?: string; gate?: Promise<void> };

type Seen = { inits: unknown[]; runs: string[][]; opened: number; closed: number; toasts: string[]; copies: string[] };

// Stands for the engine and the fixed program beneath the mod.
function world(on: any, { env = {} as Record<string, string>, platform = "linux", child = 0, osascript = 0, store = {} as Record<string, unknown> | null, copied = true, stderr = "it broke\n", root = ROOT, transcript = TRANSCRIPT, facts = {} as Facts, hookEnv = {} as Record<string, string> } = {}) {
  const seen: Seen = { inits: [], runs: [], opened: 0, closed: 0, toasts: [], copies: [] };
  const clock = mock.clock(on);
  // Read at each call, so a test can move the session to another terminal.
  on("env.get", (_: unknown, e: { name: string }) => ({ value: env[e.name] }));
  on("ui.copy", (_: unknown, e: { text: string }) => {
    seen.copies.push(e.text);
    return { value: copied ? { isCopied: true } : { isCopied: false, reason: "no-clipboard" } };
  });
  if (store) mock.store(on, store);
  on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: root, ...hookEnv } }));
  on("session.info", () => ({ value: { platform, transcriptPath: facts.transcript ?? transcript } }));
  on("ui.open", () => {
    seen.opened++;
    return { value: { isPlaced: true } };
  });
  on("ui.close", () => {
    seen.closed++;
    return { value: undefined };
  });
  on("ui.toast", (_: unknown, e: { text: string }) => {
    seen.toasts.push(e.text);
    return { value: undefined };
  });
  on("process.run", (_: unknown, e: { argv: string[] }) => {
    const argv = [...e.argv];
    seen.runs.push(argv);
    seen.inits = [...seen.inits, e];
    const columns = Number(argv[argv.indexOf("--columns") + 1]);
    const rows = Number(argv[argv.indexOf("--rows") + 1]);
    if (argv[1]?.endsWith("/dist/chip/session.js")) {
      if (facts.rejects) throw new Error("SECRET spawn");
      const frame = { png: PNG, cells: btoa("\x20\0\0\0\0\0\0\x01\0\0\0\x01".repeat(columns * rows)) };
      const made = {
        frames: Object.fromEntries(NAMES.map(name => [name.toLowerCase(), frame])),
        labels: NAMES.map((name, i) => ({ id: name.toLowerCase(), name, number: String(i + 1), sentence: "not shown", col: i * 3, row: i * 2, picture: { col: i * 3 + 1, row: i * 2 + 1 } })),
        status: "running",
        notices: [facts.notice ?? "A made-up notice."],
      };
      const stdout = facts.stdout ?? JSON.stringify(facts.reason ? { reason: facts.reason } : made);
      const answer = { value: { exitCode: facts.exitCode ?? 0, stdout, stderr: facts.exitCode ? "SECRET stderr" : "", isStdoutTruncated: facts.truncated ?? false, isStderrTruncated: false } };
      // A gate makes this read slow: its answer is already made, and comes when the gate opens.
      return facts.gate ? facts.gate.then(() => answer) : answer;
    }
    const isDemo = argv[0] === "node";
    const exitCode = isDemo ? child : osascript;
    const stdout = isDemo && !exitCode
      ? JSON.stringify({
          png: PNG,
          cells: btoa("\x20\0\0\0\0\0\0\x01\0\0\0\x01".repeat(columns * rows)),
          labels: NAMES.map((name, i) => ({ id: name.toLowerCase(), name, number: i + 1, sentence: "things.", col: i * 3, row: i * 2, picture: { col: i * 3 + 1, row: i * 2 + 1 } })),
        })
      : "";
    return { value: { exitCode, stdout, stderr: exitCode ? stderr : "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  return { seen, clock };
}

const run = ($: any, args = "demo") => $.command.run({ command: "metamorph", args });

async function mounted($: any, clock: any, surface: "terminal" | "desktop" = "terminal") {
  const ui = await $.ui.mount({ ...PANE, surface });
  await clock.advance(1);
  return ui;
}

test("session.start registers an immediate command", async ($, on) => {
  const specs: any[] = [];
  on("command.register", (_, e) => {
    specs.push(e);
    return { value: { command: e.name } };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));

  await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });

  expect(specs.map(s => [s.name, s.argumentHint, s.immediate])).toEqual([["metamorph", undefined, true]]);
});

test("the command opens the pane and returns no text", async ($, on) => {
  const { seen } = world(on);

  expect(await run($, "")).toEqual({});
  expect(await run($, "trace")).toEqual({});
  expect(await run($)).toEqual({});
  expect(seen.opened).toBe(3);
  expect(seen.toasts).toEqual([]);

  expect(await run($, "setup")).toEqual({});
  expect(seen.opened).toBe(3);
  expect(seen.toasts).toEqual(["Not built yet."]);
});

test("three layouts and both drawings mount on the terminal", async ($, on) => {
  const { seen, clock } = world(on, { env: { TERM: "xterm-kitty" } });
  await run($);
  const ui = await mounted($, clock);

  expect(await ui.find({ type: "Text", text: /made-up data/ })).toBeDefined();
  expect(seen.runs[0]?.slice(0, 3)).toEqual(["node", `${ROOT}/dist/chip/demo.js`, "--json"]);
  for (const drawing of ["Image", "Raster"]) {
    for (let layout = 1; layout <= 3; layout++) {
      await clock.advance(1);
      await ui.drawn();
      expect(await ui.find({ type: drawing })).toBeDefined();
      expect((await ui.find({ key: "layout" }))?.props.label).toMatch(`Layout ${layout}`);
      // Every layout can select every block.
      expect((await ui.findAll({ type: "Button" })).filter((b: any) => b.key?.startsWith("block-"))).toHaveLength(7);
      await ui.press({ key: "layout" });
    }
    await ui.press({ key: "mode" });
  }
  await ui.unmount();
});

test("a block shows its number and sentence, and only a change runs the program", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);
  expect(seen.runs).toHaveLength(1);

  await ui.press({ key: "block-errors" });
  await clock.advance(1);

  expect((await ui.find({ type: "Text", text: /ERRORS: 6/ }))?.text).toBe("ERRORS: 6 things.");
  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]?.slice(-2)).toEqual(["--select", "errors"]);
  await ui.unmount();
});

test("the first drawing follows the terminal, and the choice is kept", async ($, on) => {
  const { clock } = world(on, { env: { TERM: "xterm-kitty", TMUX: "/tmp/tmux" } });
  await run($);
  const ui = await mounted($, clock);
  expect(await ui.find({ type: "Raster" })).toBeDefined();

  await ui.press({ key: "mode" });
  await run($);
  await clock.advance(1);

  expect(await ui.find({ type: "Image" })).toBeDefined();
  await ui.unmount();
});

test("a choice made in one terminal does not follow to another", async ($, on) => {
  const env: Record<string, string> = { TERM: "xterm-ghostty" };
  // What the first version kept for every terminal at once.
  const { clock } = world(on, { env, store: { drawing: "picture" } });
  const drawn = async (type: string) => {
    await run($);
    const ui = await mounted($, clock);
    const found = await ui.find({ type });
    await ui.unmount();
    return found !== undefined;
  };

  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "mode" });
  await ui.press({ key: "mode" });
  await ui.unmount();
  Object.assign(env, { TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal" });
  expect(await drawn("Raster")).toBe(true);

  Object.assign(env, { TERM: "xterm-ghostty", TERM_PROGRAM: "" });
  expect(await drawn("Image")).toBe(true);
  env.TMUX = "/tmp/tmux";
  expect(await drawn("Raster")).toBe(true);
});

test("a stored value that is not a drawing falls back to the first choice", async ($, on) => {
  const { clock } = world(on, { store: null });
  on("store.get", () => ({ value: "sixel" }));
  await run($);
  const ui = await mounted($, clock);

  expect(await ui.find({ type: "Raster" })).toBeDefined();
  await ui.unmount();
});

test("names take the picture's cells under a picture, the characters' under characters", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const ui = await mounted($, clock);
  const goal = async () => (await ui.findAll({ type: "Box" })).find((b: any) => b.props.position === "absolute")?.props;

  expect(await goal()).toMatchObject({ top: 0, left: 1 });
  await ui.press({ key: "mode" });
  expect(await goal()).toMatchObject({ top: 1, left: 2 });
  await ui.unmount();
});

test("names on the picture are white on the block colour", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const ui = await mounted($, clock);

  for (let layout = 1; layout <= 2; layout++) {
    const name = (await ui.findAll({ type: "Text", text: /^GOAL$/ }))[0];
    expect(name?.props).toMatchObject({ color: "#ffffff", backgroundColor: "#15181f" });
    await ui.press({ key: "layout" });
  }
  await ui.unmount();
});

test("the keys are listed in every layout", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const ui = await mounted($, clock);

  for (let layout = 1; layout <= 3; layout++) {
    expect((await ui.find({ type: "Text", text: /^Keys:/ }))?.text).toBe(
      "Keys: r read again, l layout, p drawing, n new terminal, c close, 1-7 block",
    );
    await ui.press({ key: "layout" });
  }
  await ui.unmount();
});

test("a narrow pane asks for the narrowest drawing whose names fit", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 20 } });
  await clock.advance(1);

  expect(Number(seen.runs[0]?.[seen.runs[0].indexOf("--columns") + 1])).toBeGreaterThan(35);
  await ui.unmount();
});

test("New terminal copies the command and shows it above the chip", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(seen.copies).toEqual([SHELL]);
  const texts = (await ui.findAll({ type: "Text" })).map((t: any) => t.text);
  expect(texts.slice(0, 3)).toEqual(["Prototype: made-up data", "Copied. Paste this into a terminal on this machine:", SHELL]);
  await ui.unmount();
});

test("New terminal gives no command for a program folder that cannot be pasted", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos", root: "/tmp/a\nb" });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(seen.copies).toEqual([]);
  expect(seen.runs.filter(argv => argv[0] !== "node")).toEqual([]);
  expect(seen.toasts.join()).toContain("No command to paste");
  await ui.unmount();
});

test("it does not say Copied when the clipboard did not take the command", async ($, on) => {
  const { clock } = world(on, { copied: false });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(await ui.find({ type: "Text", text: SHELL })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Copied/ })).toBeUndefined();
  await ui.unmount();
});

test("desktop mounts a picture and no Raster", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const ui = await mounted($, clock, "desktop");

  await ui.drawn();
  expect(await ui.find({ type: "Image" })).toBeDefined();
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  await ui.unmount();
});

test("a failing program shows its error and is not run again", async ($, on) => {
  const { seen, clock } = world(on, { child: 1 });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);

  expect((await ui.find({ type: "Text", text: /failed/ }))?.text).toBe("The chip program failed: it broke");
  expect(seen.runs).toHaveLength(1);
  await ui.unmount();
});

test("the program's error line reaches the pane without control characters, and cut", async ($, on) => {
  // A colour, a window title, a C1 sequence, a carriage return, a backspace and a right-to-left override.
  const stderr = "\x1b[31mit\x1b[0m \x1b]0;made-up title\x07broke\x9b2J\r\b\u202e " + "x".repeat(500) + "\n";
  const { clock } = world(on, { child: 1, stderr });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);

  const shown = (await ui.find({ type: "Text", text: /failed/ }))?.text;
  expect(shown).toBe("The chip program failed: " + ("it broke " + "x".repeat(500)).slice(0, 200));
  await ui.unmount();
});

test("white space in the error line becomes one space", async ($, on) => {
  const { clock } = world(on, { child: 1, stderr: "one\ttwo\rthree\u2028four\n" });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);

  expect((await ui.find({ type: "Text", text: /failed/ }))?.text).toBe("The chip program failed: one two three four");
  await ui.unmount();
});

test("the cut of a long error line does not split a character", async ($, on) => {
  const { clock } = world(on, { child: 1, stderr: "x".repeat(199) + "\u{1F600}tail\n" });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);

  expect((await ui.find({ type: "Text", text: /failed/ }))?.text).toBe("The chip program failed: " + "x".repeat(199) + "\u{1F600}");
  await ui.unmount();
});

test("New terminal over SSH shows the command and stays open", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos", env: { SSH_TTY: "/dev/ttys0" } });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(await ui.find({ type: "Text", text: SHELL })).toBeDefined();
  expect(seen.runs.filter(argv => argv[0] !== "node")).toEqual([]);
  expect(seen.closed).toBe(0);
  await ui.unmount();
});

test("New terminal on macOS opens Terminal, then closes the pane", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos" });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  const script = SHELL.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  expect(seen.runs.at(-1)).toEqual([
    "osascript",
    "-e", `tell application "Terminal" to do script "${script}"`,
    "-e", 'tell application "Terminal" to activate',
  ]);
  expect(seen.closed).toBe(1);
  await ui.unmount();
});

test("New terminal shows the command when Terminal does not open", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos", osascript: 1 });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(await ui.find({ type: "Text", text: SHELL })).toBeDefined();
  expect(seen.closed).toBe(0);
  await ui.unmount();
});

test("Close closes the pane", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "close" });

  expect(seen.closed).toBe(1);
  await ui.unmount();
});

const texts = async (ui: any) => (await ui.findAll({ type: "Text" })).map((t: any) => t.text) as string[];

test("/metamorph shows the running session's facts and never asks who the account is", async ($, on) => {
  const { seen, clock } = world(on);
  let asked = 0;
  on("session.identity", () => {
    asked++;
    return { value: {} as any };
  });
  await run($, "");
  const ui = await mounted($, clock);

  expect((await texts(ui))[0]).toBe(FACTS);
  expect(seen.runs[0]?.slice(0, 5)).toEqual(["node", PROGRAM, "--json", "--log", TRANSCRIPT]);
  expect(seen.runs[0]).not.toContain("--select");
  expect(await ui.find({ type: "Raster" })).toBeDefined();
  expect(await texts(ui)).toContain("Main agent: running");
  expect(await texts(ui)).toContain("A made-up notice.");
  expect((await texts(ui)).join("\n")).not.toMatch(/made-up data|\.jsonl|nobody/);
  await ui.press({ key: "mode" });
  expect((await ui.find({ type: "Image" }))?.props.alt).toBe("Chip drawing (this session, facts only)");

  // Every block comes with the one read, so picking one does not read the log again.
  await ui.press({ key: "block-goal" });
  await clock.advance(1);
  expect((await ui.find({ type: "Text", text: /^GOAL:/ }))?.text).toBe("GOAL: 1 not shown");
  expect(seen.runs).toHaveLength(1);
  expect(asked).toBe(0);
  await ui.unmount();
});

test("the rules of the running session go to the program, not into its arguments", async ($, on) => {
  const { seen, clock } = world(on);
  const rules = { rules: [{ behavior: "deny", rule: "Read(//made-up)", source: "session" }], directories: [] };
  on("state.get", { plugin: "engine", key: "rules" }, () => ({ value: { value: rules, version: 1 } }));
  await run($, "");
  const ui = await mounted($, clock);

  expect(JSON.stringify(seen.inits[0])).toContain(JSON.stringify(JSON.stringify(rules)).slice(1, -1));
  expect(seen.runs[0]?.join()).not.toContain("made-up)");
  await ui.unmount();
});

test("r reads the session again", async ($, on) => {
  const { seen, clock } = world(on);
  await run($, "");
  const ui = await mounted($, clock);
  expect((await ui.find({ key: "again" }))?.props.hotkey).toBe("r");

  await ui.press({ key: "again" });
  await clock.advance(1);

  expect(seen.runs).toHaveLength(2);
  await ui.unmount();
});

const WHY: Array<[string, Facts, string]> = [
  ["no log", { reason: "no-log" }, "There is no session log that can be read yet."],
  ["settings", { reason: "settings" }, "Reading transcripts is off, or metamorph's settings can't be used."],
  ["denied", { reason: "blocked" }, "Your permission rules do not let metamorph open this session."],
  ["excluded", { reason: "excluded" }, "You exclude this session."],
  ["too large", { reason: "too-large" }, "The session log is too large to read."],
  ["failed", { reason: "failed" }, "The facts of this session could not be worked out."],
  ["too slow", { reason: "slow" }, "Working out the facts of this session took too long."],
  ["a reason it does not know", { reason: "SECRET" }, "The facts of this session could not be worked out."],
  ["cut output", { truncated: true }, "The facts program's output was cut."],
  ["a crash", { exitCode: 1 }, "The facts program failed."],
  ["output that is not JSON", { stdout: "SECRET{" }, "The facts program failed."],
  ["output of another shape", { stdout: '{"x":"SECRET"}' }, "The facts program failed."],
  ["no program or no answer", { rejects: true }, "The facts program could not be run, or took too long."],
];
for (const [name, facts, words] of WHY) {
  test(`when the session can't be shown it says why: ${name}`, async ($, on) => {
    const { seen, clock } = world(on, { facts });
    await run($, "");
    const ui = await mounted($, clock);
    await clock.advance(1);

    expect((await texts(ui)).slice(0, 2)).toEqual([FACTS, words]);
    expect((await texts(ui)).join("\n")).not.toMatch(/SECRET|made-up data/);
    expect(await ui.find({ type: "Raster" })).toBeUndefined();
    expect(await ui.find({ type: "Image" })).toBeUndefined();
    expect(seen.runs).toHaveLength(1);
    await ui.unmount();
  });
}

test("a session that keeps no log says so and runs nothing", async ($, on) => {
  const { seen, clock } = world(on, { transcript: "" });
  await run($, "");
  const ui = await mounted($, clock);

  expect((await texts(ui)).slice(0, 2)).toEqual([FACTS, "This session keeps no log on this machine."]);
  await ui.press({ key: "terminal" });
  expect(seen.runs).toEqual([]);
  expect(seen.copies).toEqual([]);
  expect(seen.toasts.join()).toContain("No command to paste");
  await ui.unmount();
});

test("a failed read drops the facts read before it", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($, "");
  const wide = await mounted($, clock);
  await wide.unmount();
  facts.reason = "excluded";
  const narrow = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 50 } });
  await clock.advance(1);
  await narrow.unmount();

  const again = await mounted($, clock);

  expect(seen.runs).toHaveLength(3);
  expect(await texts(again)).toContain("You exclude this session.");
  await again.unmount();
});

test("made-up data is never shown for the session, nor the session for the demo", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const demo = await mounted($, clock);
  expect((await texts(demo))[0]).toBe("Prototype: made-up data");
  await demo.unmount();

  await run($, "");
  const ui = await $.ui.mount({ ...PANE });
  expect((await texts(ui)).join("\n")).not.toContain("made-up data");
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  await ui.unmount();
});

test("New terminal shows the same session's facts, by ID and in the same folders", async ($, on) => {
  const { seen, clock } = world(on, { hookEnv: { CLAUDE_PLUGIN_DATA: "/tmp/d d" }, env: { CLAUDE_CONFIG_DIR: "/tmp/c's" } });
  await run($, "");
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(seen.copies).toEqual([
    `CLAUDE_CONFIG_DIR='/tmp/c'\\''s' CLAUDE_PLUGIN_DATA='/tmp/d d' node '/tmp/a b'\\''s "c"/dist/chip/session.js' --show --session ${ID}`,
  ]);
  await ui.unmount();
});

test("New terminal gives no command for a log that has no session ID", async ($, on) => {
  const { seen, clock } = world(on, { transcript: "/home/nobody/.claude/projects/-made-up/notes.jsonl" });
  await run($, "");
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(seen.copies).toEqual([]);
  expect(seen.toasts.join()).toContain("No command to paste");
  await ui.unmount();
});

// The test kit cannot raise ui.key, so these call the hook register() gives it.
function keyHook() {
  let hook: any;
  let matcher: any;
  register(((event: string, second: any, third: any) => {
    if (event === "ui.key") [matcher, hook] = [second, third];
  }) as any, {} as any);
  let state: any = { block: "tools" };
  const later: Array<() => unknown> = [];
  const $ = {
    clock: { after: (_: number, run: () => unknown) => void later.push(run) },
    state: {
      get: async () => ({ value: state, version: 1 }),
      set: async (_: unknown, value: unknown) => {
        state = value;
        return { isSet: true, version: 2 };
      },
    },
  };
  // True when the key went on to Claude Code.
  const press = async (key: string, more = {}) => {
    let passed = false;
    await hook($, { component: "Pane", requestId: "metamorph", key, ...more }, async () => {
      passed = true;
      return {};
    });
    for (const run of later.splice(0)) await run();
    return passed;
  };
  return { matcher, press, block: () => state.block };
}

test("digits select a block and are taken, whatever the layout draws", async () => {
  const { matcher, press, block } = keyHook();

  expect(matcher).toEqual({ component: "Pane", requestId: "metamorph" });
  for (const [digit, id] of [["6", "errors"], ["1", "goal"], ["7", "result"]]) {
    expect(await press(digit!)).toBe(false);
    expect(block()).toBe(id);
  }
});

test("keys that mean nothing here stay out of the chat, the others go on", async () => {
  const { press, block } = keyHook();

  // Typed, though longer than one unit: an emoji, and a letter with a combining accent.
  for (const key of ["a", "Z", "8", "0", "/", "?", " ", "space", "\u{1F600}", "e\u0301"]) expect([key, await press(key)]).toEqual([key, false]);
  for (const key of ["l", "p", "n", "c", "tab", "escape", "return", "up", "down", "backspace"]) {
    expect([key, await press(key)]).toEqual([key, true]);
  }
  expect(await press("o", { ctrl: true })).toBe(true);
  expect(await press("3", { meta: true })).toBe(true);
  expect(block()).toBe("tools");
});

const sizedPane = async ($: any, clock: any, props: object) => {
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, ...props } });
  await clock.advance(1);
  return ui;
};

test("a pane too low or too narrow for the chip draws the buttons and the sentence", async ($, on) => {
  const { clock } = world(on);
  await run($);
  for (const props of [{ placement: "inline", scroll: { offset: 0, bodyRows: 8 } }, { placement: "inline", scroll: { offset: 0, bodyRows: 6 } }, { bodyColumns: 30 }]) {
    const ui = await sizedPane($, clock, props);

    expect(await ui.find({ type: "Raster" })).toBeUndefined();
    expect(await ui.find({ type: "Image" })).toBeUndefined();
    const keys = (await ui.findAll({ type: "Button" })).map((b: any) => b.key);
    expect(keys).toEqual([...NAMES.map(n => `block-${n.toLowerCase()}`), "again", "layout", "mode", "terminal", "close"]);
    expect(await ui.find({ type: "Text", text: /made-up data/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /^TOOLS: / })).toBeDefined();
    expect(await ui.find({ type: "Text", text: "A larger window shows the chip." })).toBeDefined();
    await ui.unmount();
  }
});

test("labels beside a chip with no room left for it are drawn without the chip", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const first = await mounted($, clock);
  await first.press({ key: "layout" });
  await first.press({ key: "layout" });
  await first.unmount();
  for (const [bodyColumns, chip] of [[36, false], [51, false], [52, true]] as const) {
    const ui = await sizedPane($, clock, { bodyColumns });
    expect([bodyColumns, (await ui.find({ type: "Raster" })) !== undefined]).toEqual([bodyColumns, chip]);
    expect(await ui.find({ type: "Text", text: /^TOOLS: / })).toBeDefined();
    await ui.unmount();
  }
});

test("the chip is drawn from the first height it fits", async ($, on) => {
  const { clock } = world(on);
  await run($);

  const low = await sizedPane($, clock, { scroll: { offset: 0, bodyRows: 26 } });
  expect(await low.find({ type: "Raster" })).toBeUndefined();
  await low.unmount();
  const tall = await sizedPane($, clock, { scroll: { offset: 0, bodyRows: 27 } });
  expect(await tall.find({ type: "Raster" })).toBeDefined();
  expect(await tall.find({ type: "Text", text: "A larger window shows the chip." })).toBeUndefined();
  await tall.unmount();
});

test("a picture where none can be shown says how to go back", async ($, on) => {
  const env: Record<string, string> = { TERM: "xterm-256color" };
  const { clock } = world(on, { env });
  const HINT = "No picture? This terminal can't show one. Press p to go back.";
  await run($);
  const ui = await mounted($, clock);

  expect(await ui.find({ type: "Text", text: HINT })).toBeUndefined();
  await ui.press({ key: "mode" });
  expect(await ui.find({ type: "Text", text: HINT })).toBeDefined();
  await ui.unmount();

  env.TERM = "xterm-kitty";
  await run($);
  const kitty = await mounted($, clock);
  expect(await kitty.find({ type: "Image" })).toBeDefined();
  expect(await kitty.find({ type: "Text", text: HINT })).toBeUndefined();
  await kitty.unmount();
});

test("iTerm2 shows pictures only in some setups, so its pane says how to go back", async ($, on) => {
  const { clock } = world(on, { env: { TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" } });
  const HINT = "No picture? iTerm2 shows one only from 3.5 and in fullscreen. Press p to go back.";
  await run($);
  const ui = await mounted($, clock);

  expect(await ui.find({ type: "Image" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: HINT })).toBeDefined();
  await ui.press({ key: "mode" });
  expect(await ui.find({ type: "Text", text: HINT })).toBeUndefined();
  await ui.unmount();
});

for (const [name, again] of [
  ["r", (_$: any, ui: any) => ui.press({ key: "again" })],
  ["/metamorph", ($: any) => run($, "")],
] as const) {
  test(`${name} reads again during a slow read, and the older answer is never shown`, async ($, on) => {
    let open = () => {};
    const facts: Facts = { notice: "OLD READ", gate: new Promise<void>(resolve => { open = resolve; }) };
    const { seen, clock } = world(on, { facts });
    await run($, "");
    const ui = await mounted($, clock);

    facts.gate = undefined;
    facts.notice = "NEW READ";
    await again($, ui);
    await clock.advance(1);
    expect(seen.runs).toHaveLength(2);
    open();
    await clock.advance(1);

    expect(await ui.find({ text: "NEW READ" })).toBeDefined();
    expect(await ui.find({ text: "OLD READ" })).toBeUndefined();
    await ui.unmount();
  });
}

test("another session's facts are never shown under this one", async ($, on) => {
  const facts: Facts = { notice: "FIRST SESSION" };
  const { seen, clock } = world(on, { facts });
  await run($, "");
  const before = await mounted($, clock);
  await before.unmount();

  facts.transcript = TRANSCRIPT.replace("0a1b", "9f9f");
  facts.notice = "SECOND SESSION";
  const after = await mounted($, clock);

  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]).toContain(facts.transcript);
  expect(await after.find({ text: "SECOND SESSION" })).toBeDefined();
  expect(await after.find({ text: "FIRST SESSION" })).toBeUndefined();
  await after.unmount();
});
