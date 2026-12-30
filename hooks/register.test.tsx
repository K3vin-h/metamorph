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
const PROGRAM = `${ROOT}/dist/chip/session.js`;
const QUOTED = `'/tmp/a b'\\''s "c"/dist/chip/session.js'`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ID = "0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d";
const TRANSCRIPT = `/home/nobody/.claude/projects/-made-up/${ID}.jsonl`;
const FACTS = "This session: facts only, no text from the log";
const BASE = { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 };

// What the stand-in program answers; a test changes it between runs.
type Facts = { end?: string;
  reason?: string; stdout?: string; exitCode?: number; truncated?: boolean | "with --keep"; rejects?: boolean;
  title?: string; transcript?: string; gate?: Promise<void>; revision?: number; running?: boolean; ticking?: boolean; same?: boolean;
  // `once`: only the first run gives the reason. `counting`: every run is a new revision.
  once?: boolean; counting?: boolean; isLit?: boolean; noInfo?: boolean; looks?: number; flaps?: boolean; started?: boolean; unplaced?: boolean; settings?: number; noHeld?: boolean; hasFailed?: boolean; noNotices?: boolean; labels?: string[]; refuses?: boolean;
};
type Run = { argv: string[]; stdin?: string };

const after = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

// One answer in the program's shape, for the question in the arguments.
const WHO = "with the agents it started";

function answerOf(argv: string[], facts: Facts) {
  const isDemo = argv.includes("--demo");
  const state = {
    ...BASE, view: after(argv, "--view")!, agent: after(argv, "--agent") ?? null, part: after(argv, "--part") ?? "",
    step: Number(after(argv, "--step") ?? 0), measure: after(argv, "--measure") ?? "time",
    only: after(argv, "--only") ?? "", at: Number(after(argv, "--at") ?? 0),
  };
  const columns = Number(after(argv, "--columns"));
  const rows = Number(after(argv, "--rows"));
  const revision = facts.revision ?? 1;
  const row = (key: string, label: string, go: object) =>
    ({ key, label, text: "", end: facts.end ?? "8 min", bar: 0.5, tone: "plain", go: { ...BASE, ...go }, detail: state.step ? ["Nothing unusual about this one."] : [] });
  const art = argv.includes("--picture") ? { png: PNG } : { cells: btoa("\x20\0\0\0\0\0\0\x01\0\0\0\x01".repeat(columns * rows)) };
  return {
    revision, running: facts.running ?? false, ticking: facts.ticking ?? false, head: isDemo ? "Made-up data" : FACTS,
    status: "not running, 2 agents", state, gone: "", title: facts.title ?? `${state.view} ${state.agent ?? "all"}`, sub: "Pick one.",
    nums: [{ value: "2", label: "failed" }],
    rows: (facts.started ? [{ ...row("agent-1", "Explore 1", {}), text: WHO, isWhole: true }] : undefined)
      ?? facts.labels?.map((label, i) => row(`agent-${i + 1}`, label, {}))
      ?? [row("main", "main", { view: state.view, agent: "main" }), row("agent-1", "Explore 1", { view: state.view, agent: "agent-1" })],
    more: null, note: "", back: state.agent ? BASE : null, up: null, down: null,
    chip: state.view === "agents"
      ? { columns, rows, ...art, words: [{ key: "main", text: "main", col: 2, row: 1, tone: "name", isBold: true }], isLit: facts.isLit ?? false,
          blocks: [{ key: "main", label: "main", col: 1, row: 1, w: 10, h: 4, go: { ...BASE, agent: "main" } }] }
      : null,
    lines: state.view === "timeline" ? [[{ text: "main ", tone: "name" }, { text: "━━", tone: "white" }], [{ text: "     ", tone: "name" }, { text: "x", tone: "bad" }]] : null,
    notices: facts.noNotices ? [] : ["A made-up notice."], hasFailed: facts.hasFailed ?? false, settings: facts.settings ?? 0,
    // The program hands the snapshot over as text the pane does not open.
    held: argv.includes("--keep") && !facts.noHeld ? `packed ${revision}` : null,
  };
}

type Seen = { runs: Run[]; opened: number; focused: number; closed: number; toasts: string[]; copies: string[] };

// Stands for the engine and the fixed program beneath the mod.
function world(on: any, { env = {} as Record<string, string>, platform = "linux", osascript = 0, copied = true, root = ROOT,
  transcript = TRANSCRIPT, facts = {} as Facts, hookEnv = {} as Record<string, string>, store = {} as Record<string, unknown> } = {}) {
  const seen: Seen = { runs: [], opened: 0, focused: 0, closed: 0, toasts: [], copies: [] };
  const clock = mock.clock(on);
  on("env.get", (_: unknown, e: { name: string }) => ({ value: env[e.name] }));
  on("ui.copy", (_: unknown, e: { text: string }) => {
    seen.copies = [...seen.copies, e.text];
    return { value: copied ? { isCopied: true } : { isCopied: false, reason: "no-clipboard" } };
  });
  mock.store(on, store);
  on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: root, ...hookEnv } }));
  on("session.info", () => {
    facts.looks = (facts.looks ?? 0) + 1;
    if (facts.flaps && facts.looks % 2 === 0 && facts.looks < 200) throw new Error("SECRET info");
    if (facts.noInfo) throw new Error("SECRET info");
    return { value: { platform, transcriptPath: facts.transcript ?? transcript } };
  });
  on("session.end", (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }));
  on("ui.open", (_: unknown, e: { focus?: boolean }) => {
    seen.opened++;
    if (e.focus) seen.focused++;
    if (facts.refuses) throw new Error("SECRET open");
    return { value: facts.unplaced ? { isPlaced: false, reason: "SECRET reason" } : { isPlaced: true } };
  });
  on("ui.close", () => {
    seen.closed++;
    return { value: undefined };
  });
  on("ui.toast", (_: unknown, e: { text: string }) => {
    seen.toasts = [...seen.toasts, e.text];
    return { value: undefined };
  });
  on("process.run", (_: unknown, e: { argv: string[]; init?: { stdin?: string } }) => {
    const argv = [...e.argv];
    seen.runs = [...seen.runs, { argv, stdin: e.init?.stdin }];
    const result = (stdout: string, exitCode = 0, isStdoutTruncated = false) =>
      ({ value: { exitCode, stdout, stderr: exitCode ? "SECRET stderr" : "", isStdoutTruncated, isStderrTruncated: false } });
    if (argv[0] !== "node") return result("", osascript);
    if (facts.rejects) throw new Error("SECRET spawn");
    const isCut = facts.truncated === true || (facts.truncated === "with --keep" && argv.includes("--keep"));
    if (facts.counting) facts.revision = seen.runs.length;
    const reason = facts.reason;
    if (facts.once) delete facts.reason;
    const answer = reason ? { reason }
      : facts.same && argv.includes("--have") ? { revision: facts.revision ?? 1, same: true } : answerOf(argv, facts);
    const made = result(facts.stdout ?? JSON.stringify(answer), facts.exitCode ?? 0, isCut);
    // A gate makes this read slow: its answer is already made, and comes when the gate opens.
    return facts.gate ? facts.gate.then(() => made) : made;
  });
  return { seen, clock };
}

const run = ($: any, args = "") => $.command.run({ command: "metamorph", args });

async function mounted($: any, clock: any, { surface = "terminal", ...props }: any = {}) {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, ...props } });
  await clock.advance(1);
  return ui;
}

const texts = async (ui: any) => (await ui.findAll({ type: "Text" })).map((t: any) => t.text) as string[];
const held = (r: Run) => JSON.parse(r.stdin!).held;

test("session.start registers an immediate command", async ($, on) => {
  const specs: any[] = [];
  on("command.register", (_, e) => {
    specs.push(e);
    return { value: { command: e.name } };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));

  await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });

  expect(specs.map(s => [s.name, s.immediate])).toEqual([["metamorph", true]]);
});

test("the command opens the pane and returns no text", async ($, on) => {
  const { seen } = world(on);

  for (const args of ["", "trace", "demo"]) expect(await run($, args)).toEqual({});
  expect(await run($, "setup")).toEqual({});

  expect(seen.opened).toBe(3);
  expect(seen.toasts).toEqual(["Not built yet."]);
});

test("one run draws the program's answer, and drawing again runs nothing", async ($, on) => {
  const { seen, clock } = world(on);
  let identity = 0;
  on("session.identity", () => {
    identity++;
    return { value: {} as any };
  });
  await run($);
  const ui = await mounted($, clock);

  expect(seen.runs).toHaveLength(1);
  const { argv, stdin } = seen.runs[0]!;
  expect(argv.slice(0, 7)).toEqual(["node", PROGRAM, "--json", "--log", TRANSCRIPT, "--view", "agents"]);
  expect(argv).toContain("--keep");
  expect(argv).not.toContain("--have");
  expect(argv).not.toContain("--picture");
  expect(JSON.parse(stdin!)).toEqual({ live: null, held: null });
  expect(await ui.find({ type: "Raster" })).toBeDefined();
  const shown = await texts(ui);
  for (const text of [FACTS, "not running, 2 agents", "agents all", "Pick one."]) expect(shown).toContain(text);
  expect(shown.join("\n")).not.toMatch(/\.jsonl|nobody|A made-up notice|a agents/);
  await clock.advance(1);
  expect(seen.runs).toHaveLength(1);
  expect(identity).toBe(0);
  await ui.unmount();
});

test("the rules of the running session go to the program, not into its arguments", async ($, on) => {
  const { seen, clock } = world(on);
  const rules = { rules: [{ behavior: "deny", rule: "Read(//made-up)", source: "session" }], directories: [] };
  on("state.get", { plugin: "engine", key: "rules" }, () => ({ value: { value: rules, version: 1 } }));
  await run($);
  const ui = await mounted($, clock);

  expect(JSON.parse(seen.runs[0]!.stdin!).live).toEqual(rules);
  expect(seen.runs[0]!.argv.join()).not.toContain("made-up)");
  await ui.unmount();
});

test("a row, a block, a tab and Back each ask for one view, with the snapshot handed back and no --have", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  expect(after(seen.runs[1]!.argv, "--agent")).toBe("agent-1");
  expect(seen.runs[1]!.argv).not.toContain("--have");
  expect(held(seen.runs[1]!)).toBe("packed 1");
  expect(await texts(ui)).toContain("agents agent-1");

  await ui.press({ key: "back" });
  await clock.advance(1);
  expect(seen.runs[2]!.argv).not.toContain("--agent");

  await ui.press({ key: "block-main-0" });
  await clock.advance(1);
  expect(after(seen.runs[3]!.argv, "--agent")).toBe("main");

  await ui.press({ key: "view-timeline" });
  await clock.advance(1);
  expect(after(seen.runs[4]!.argv, "--view")).toBe("timeline");
  expect(seen.runs[4]!.argv).not.toContain("--agent");
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  expect((await texts(ui)).join("\n")).toContain("━━");
  await ui.unmount();
});

test("the program asks again while the pane is open: --have, --fresh when times run, slower when idle", async ($, on) => {
  const facts: Facts = { running: true, same: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  await clock.advance(9_000);
  expect(seen.runs).toHaveLength(1);
  await clock.advance(1_500);
  expect(seen.runs).toHaveLength(2);
  expect(after(seen.runs[1]!.argv, "--have")).toBe("1");
  expect(seen.runs[1]!.argv).toContain("--keep");
  expect(held(seen.runs[1]!)).toBe("packed 1");
  expect(await texts(ui)).toContain("agents all");

  Object.assign(facts, { same: false, revision: 2, ticking: true, title: "SECOND" });
  await clock.advance(10_500);
  expect(await texts(ui)).toContain("SECOND");
  Object.assign(facts, { running: false, ticking: false });
  await clock.advance(10_500);
  expect(seen.runs.at(-1)!.argv).toContain("--fresh");
  expect(seen.runs.at(-1)!.argv).not.toContain("--have");
  const count = seen.runs.length;
  await clock.advance(30_000);
  expect(seen.runs).toHaveLength(count);
  await clock.advance(31_000);
  expect(seen.runs).toHaveLength(count + 1);
  await ui.unmount();
});

test("a click stops the timer: no timed question waits behind a slow read", async ($, on) => {
  let open = () => {};
  const facts: Facts = { running: true, same: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.gate = new Promise<void>(resolve => { open = resolve; });
  await ui.press({ key: "row-agent-1" });
  await clock.advance(25_000);
  facts.gate = undefined;
  open();
  await clock.advance(100);

  expect(seen.runs.slice(1).map(r => r.argv.includes("--have"))).toEqual([false]);
  expect(await texts(ui)).toContain("agents agent-1");
  await ui.unmount();
});

test("closing the pane by its button stops the timer and drops the snapshot", async ($, on) => {
  const { seen, clock } = world(on, { facts: { running: true } });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "close" });
  await clock.advance(200_000);

  expect(seen.closed).toBe(1);
  expect(seen.runs).toHaveLength(1);
  await ui.unmount();
});

test("an answer that comes after the pane was closed is thrown away, with its snapshot", async ($, on) => {
  let open = () => {};
  const facts: Facts = { title: "LATE", gate: new Promise<void>(resolve => { open = resolve; }) };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "close" });
  open();
  await clock.advance(100);
  expect(await texts(ui)).not.toContain("LATE");
  await ui.unmount();

  Object.assign(facts, { gate: undefined, title: "AFTER" });
  await run($);
  const again = await mounted($, clock);
  expect(held(seen.runs.at(-1)!)).toBeNull();
  expect(await texts(again)).toContain("AFTER");
  await again.unmount();
});

// The test kit cannot raise the person's close, so this calls the hook; what it does is what the button does above.
test("closing the pane by the person drops what was on show, and goes on to the engine", async () => {
  let hook: any;
  register(((event: string, second: any) => {
    if (event === "ui.close") hook = second;
  }) as any, {} as any);
  let state: any = { want: BASE, turn: 4, shown: { size: { answer: {} } } };
  const $ = { state: { get: async () => ({ value: state, version: 1 }), set: async (_: unknown, value: unknown) => {
    state = value;
    return { isSet: true, version: 2 };
  } } };
  let passed = false;

  await hook($, { id: "metamorph", origin: { kind: "person" } }, async () => void (passed = true));

  expect(state.shown).toEqual({});
  expect(passed).toBe(true);
});

for (const [reason, words] of [["excluded", "You exclude this session."],
  ["saved", "The saved rules of this session are damaged. Open /metamorph in that session to save them again."]] as const)
test(`${reason}: a reason clears what was on show and the snapshot, and starts again at all agents`, async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.reason = reason;
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);

  const shown = await texts(ui);
  expect(shown).toContain(words);
  expect(shown.join("\n")).not.toMatch(/agents agent-1|agents all|Pick one/);
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  expect(await ui.find({ key: "row-main" })).toBeUndefined();
  expect(seen.runs).toHaveLength(2);

  delete facts.reason;
  await clock.advance(61_000);
  expect(held(seen.runs[2]!)).toBeNull();
  expect(seen.runs[2]!.argv).not.toContain("--agent");
  expect(seen.runs[2]!.argv).not.toContain("--have");
  expect(await texts(ui)).toContain("agents all");
  await ui.unmount();
});

const WHY: Array<[string, Facts, string]> = [
  ["no log", { reason: "no-log" }, "There is no session log that can be read yet."],
  ["settings", { reason: "settings" }, "Reading transcripts is off, or metamorph's settings can't be used."],
  ["denied", { reason: "blocked" }, "Your permission rules, or links to this session, do not let metamorph open it."],
  ["saved rules damaged", { reason: "saved" }, "The saved rules of this session are damaged. Open /metamorph in that session to save them again."],
  ["changed", { reason: "changed" }, "Your settings or names changed. The session is being read again."],
  ["too large", { reason: "too-large" }, "The session log is too large to read."],
  ["too slow", { reason: "slow" }, "Working out the facts of this session took too long."],
  ["a reason it does not know", { reason: "SECRET" }, "The facts of this session could not be worked out."],
  ["cut output", { truncated: true }, "The facts program's output was cut."],
  ["a crash", { exitCode: 1 }, "The facts program failed."],
  ["output that is not JSON", { stdout: "SECRET{" }, "The facts program failed."],
  ["output of another shape", { stdout: '{"x":"SECRET"}' }, "The facts program failed."],
  ["no program or no answer", { rejects: true }, "The facts program could not be run, or took too long. It needs `node` (18 or newer) on the PATH."],
];
for (const [name, facts, words] of WHY) {
  test(`when the session can't be shown it says why: ${name}`, async ($, on) => {
    const { clock } = world(on, { facts });
    await run($);
    const ui = await mounted($, clock);

    expect(await texts(ui)).toContain(words);
    expect((await texts(ui)).join("\n")).not.toMatch(/SECRET/);
    expect(await ui.find({ type: "Raster" })).toBeUndefined();
    await ui.unmount();
  });
}

test("too much output for one run: once more without --keep, and without it from then on", async ($, on) => {
  const { seen, clock } = world(on, { facts: { truncated: "with --keep" } });
  await run($);
  const ui = await mounted($, clock);

  expect(seen.runs.map(r => r.argv.includes("--keep"))).toEqual([true, false]);
  expect(await texts(ui)).toContain("agents all");
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  expect(seen.runs.map(r => r.argv.includes("--keep"))).toEqual([true, false, false]);
  await ui.unmount();
});

test("after closing, a wish that was waiting starts no read and no timer, and opening again works", async ($, on) => {
  const facts: Facts = { running: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  const slow = gated();
  facts.gate = slow.gate;
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  // A click, the drawing kind and "Read again", all waiting behind the slow read; then a resize after closing.
  await ui.press({ key: "row-main" });
  await ui.press({ key: "mode" });
  await ui.press({ key: "again" });
  await ui.press({ key: "close" });
  const narrow = await mounted($, clock, { surface: "desktop", bodyColumns: 50 });
  facts.gate = undefined;
  slow.open();
  await clock.advance(600_000);
  expect(seen.runs).toHaveLength(2);
  await ui.unmount();
  await narrow.unmount();

  await run($);
  const again = await mounted($, clock);
  expect(seen.runs).toHaveLength(3);
  expect(await texts(again)).toContain("agents all");
  await clock.advance(10_500);
  expect(seen.runs).toHaveLength(4);
  await again.unmount();
});

test("after /clear or /resume the timer reads the new session, from all agents, and never the old log", async ($, on) => {
  const facts: Facts = { title: "FIRST SESSION" };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);

  const next = TRANSCRIPT.replace("0a1b", "9f9f");
  const slow = gated();
  Object.assign(facts, { transcript: next, title: "SECOND SESSION", gate: slow.gate });
  await clock.advance(61_000);
  // While it is read, nothing of the old session stays.
  expect(await texts(ui)).not.toContain("FIRST SESSION");
  facts.gate = undefined;
  slow.open();
  await clock.advance(1);
  await clock.advance(200_000);

  const later = seen.runs.slice(2);
  expect(later.length).toBeGreaterThan(1);
  expect(later.map(r => after(r.argv, "--log"))).toEqual(later.map(() => next));
  expect(held(later[0]!)).toBeNull();
  expect(later[0]!.argv).not.toContain("--have");
  expect(later[0]!.argv).not.toContain("--agent");
  expect(await texts(ui)).toContain("SECOND SESSION");
  await ui.unmount();
});

test("a wish that waited through a change of session reads only the new one", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  const slow = gated();
  facts.gate = slow.gate;
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  await ui.press({ key: "row-agent-1" });
  const next = TRANSCRIPT.replace("0a1b", "9f9f");
  Object.assign(facts, { transcript: next, gate: undefined });
  slow.open();
  await clock.advance(1);

  expect(seen.runs.slice(2).map(r => after(r.argv, "--log"))).toEqual([next]);
  expect(seen.runs[2]!.argv).not.toContain("--agent");
  await ui.unmount();
});

// The expected names are what words.cutName (dist/chip/words.js) gives for 20 letters.
test("a name too long for its row keeps the number that tells it from the others", async ($, on) => {
  const labels = ["general-purpose-agent 1", "general-purpose-agent 2", "an-agent-with-a-name ×3",
    "general-purpose 1, step 4", "a-name-without-a-number"];
  const { clock } = world(on, { facts: { labels } });
  await run($);
  const ui = await mounted($, clock, { bodyColumns: 50 });

  const shown = (await texts(ui)).filter(t => /^\d\) .*8 min$/.test(t)).map(t => t.slice(3, 23));
  expect(shown).toEqual(["general-purpose-.. 1", "general-purpose-.. 2", "an-agent-with-a.. ×3",
    "general-.. 1, step 4", "a-name-without-a-n.."]);
  await ui.unmount();
});

test("a close that another plugin refused leaves a pane that reads again when a control is pressed", async ($, on) => {
  // The stand-in beneath keeps the pane on screen, as a hook that answers without `next` does.
  const { seen, clock } = world(on, { facts: { running: true } });
  await run($);
  const ui = await mounted($, clock);
  for (const [i, key] of ["again", "view-flame", "mode"].entries()) {
    await ui.press({ key: "close" });
    await clock.advance(120_000);
    expect(seen.runs).toHaveLength(1 + i);
    await ui.press({ key });
    await clock.advance(1);
    expect(seen.runs).toHaveLength(2 + i);
    expect(await texts(ui)).not.toContain("Drawing...");
  }
  await ui.unmount();
});

test("a key that was still on its way when the pane closed does nothing", async () => {
  let key: any;
  let shut: any;
  register(((event: string, second: any, third: any) => {
    if (event === "ui.key") key = third;
    if (event === "ui.close") shut = second;
  }) as any, {} as any);
  let state: any = { want: BASE, turn: 0, shown: {} };
  let queued: Array<() => unknown> = [];
  const $ = {
    clock: { after: (_: number, fn: () => unknown) => void (queued = [...queued, fn]) },
    state: { get: async () => ({ value: state, version: 1 }), set: async (_: unknown, value: unknown) => {
      state = value;
      return { isSet: true, version: 2 };
    } },
  };

  await key($, { key: "f" }, async () => ({}));
  await shut($, { id: "metamorph" }, async () => {});
  for (const fn of queued) await fn();
  await Promise.resolve();

  expect(state.want.view).toBe("agents");
});

for (const [name, facts] of [["an answer", {}], ["a reason", { reason: "excluded" }]] as const) {
  test(`${name} being written when the pane closes is not written`, async ($, on) => {
    const slow = gated();
    let isHeld = false;
    let last: any;
    on("state.set", { plugin: "metamorph", key: "view" }, async (_: unknown, e: any, next: any) => {
      if (!isHeld && Object.keys(e.value.shown).length > 0) {
        isHeld = true;
        await slow.gate;
      }
      const out = await next(e);
      if (out.value?.isSet !== false) last = e.value;
      return out;
    });
    const { clock } = world(on, { facts: { ...facts } });
    await run($);
    const ui = await mounted($, clock);
    expect(isHeld).toBe(true);

    await ui.press({ key: "close" });
    slow.open();
    await clock.advance(1);

    expect(last.shown).toEqual({});
    await ui.unmount();
  });
}

for (const view of ["flame", "steps", "timeline"]) {
  test(`a change of session in ${view} reads the new one once, at the size of Agents`, async ($, on) => {
    const facts: Facts = {};
    const { seen, clock } = world(on, { facts });
    await run($);
    const ui = await mounted($, clock);
    await ui.press({ key: `view-${view}` });
    await clock.advance(1);

    const next = TRANSCRIPT.replace("0a1b", "9f9f");
    facts.transcript = next;
    await clock.advance(61_000);

    const [first, , ...now] = seen.runs;
    expect(now.map(r => after(r.argv, "--log"))).toEqual([next]);
    expect(after(now[0]!.argv, "--columns")).toBe(after(first!.argv, "--columns"));
    await ui.unmount();
  });
}

test("a path that is missing for a moment keeps the drawing and the place", async ($, on) => {
  const facts: Facts = { running: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);

  facts.transcript = "";
  await clock.advance(10_500);
  expect(seen.runs).toHaveLength(2);
  expect(await texts(ui)).toContain("agents agent-1");
  // A click while it is missing is read when it is back.
  await ui.press({ key: "view-flame" });
  await clock.advance(1);
  expect(seen.runs).toHaveLength(2);
  facts.transcript = TRANSCRIPT;
  await clock.advance(10_500);

  expect(seen.runs).toHaveLength(3);
  expect(after(seen.runs[2]!.argv, "--log")).toBe(TRANSCRIPT);
  expect(held(seen.runs[2]!)).toBe("packed 1");
  expect(await texts(ui)).toContain("flame all");
  await ui.unmount();
});

test("a path that stays away takes the old facts off at the third timer, and says why", async ($, on) => {
  const facts: Facts = { running: true, title: "OLD FACTS" };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.transcript = "";
  await clock.advance(10_500);
  await clock.advance(10_500);
  expect(await texts(ui)).toContain("OLD FACTS");
  await clock.advance(10_500);
  await clock.advance(1);

  expect(await texts(ui)).toContain("Claude Code gave no path to this session's log just now, so its facts could not be checked.");
  expect(await texts(ui)).not.toContain("OLD FACTS");
  await clock.advance(200_000);
  expect(seen.runs).toHaveLength(1);
  await ui.unmount();
});

test("a change of session while the live rules are read: the old log never gets the new session's rules", async ($, on) => {
  const facts: Facts = { title: "SECOND SESSION" };
  const next = TRANSCRIPT.replace("0a1b", "9f9f");
  // /clear falls between pump's look at the path and the reading of the rules.
  on("state.get", { plugin: "engine", key: "rules" }, async () => {
    facts.transcript = next;
    return { value: { value: { of: "second" }, version: 1 } };
  });
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(1);

  expect(seen.runs.map(r => after(r.argv, "--log"))).toEqual([next]);
  expect(JSON.parse(seen.runs[0]!.stdin!).live).toEqual({ of: "second" });
  expect(await texts(ui)).toContain("SECOND SESSION");
  await ui.unmount();
});

test("a newer wish wins: the answer to an older one is never drawn", async ($, on) => {
  let open = () => {};
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.gate = new Promise<void>(resolve => { open = resolve; });
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  await ui.press({ key: "view-flame" });
  await clock.advance(1);
  await ui.press({ key: "view-steps" });
  await clock.advance(1);
  expect(seen.runs).toHaveLength(2);
  facts.gate = undefined;
  open();
  await clock.advance(1);

  // One program at a time: of the wishes made meanwhile only the newest is run.
  expect(seen.runs).toHaveLength(3);
  expect(after(seen.runs[2]!.argv, "--view")).toBe("steps");
  const shown = await texts(ui);
  expect(shown.some(t => t.startsWith("steps "))).toBe(true);
  expect(shown).not.toContain("agents main");
  await ui.unmount();
});

test("another session's facts are never shown under this one", async ($, on) => {
  const facts: Facts = { title: "FIRST SESSION" };
  const { seen, clock } = world(on, { facts });
  await run($);
  const before = await mounted($, clock);
  await before.unmount();

  facts.transcript = TRANSCRIPT.replace("0a1b", "9f9f");
  facts.title = "SECOND SESSION";
  const ui = await mounted($, clock);

  expect(seen.runs).toHaveLength(2);
  expect(after(seen.runs[1]!.argv, "--log")).toBe(facts.transcript);
  expect(held(seen.runs[1]!)).toBeNull();
  expect(await texts(ui)).toContain("SECOND SESSION");
  expect(await texts(ui)).not.toContain("FIRST SESSION");
  await ui.unmount();
});

test("the demo asks for the made-up session, without stdin, a snapshot or a timer", async ($, on) => {
  const { seen, clock } = world(on);
  await run($, "demo");
  const ui = await mounted($, clock);

  expect(seen.runs[0]!.argv.slice(0, 4)).toEqual(["node", PROGRAM, "--json", "--demo"]);
  expect(seen.runs[0]!.argv).not.toContain("--keep");
  expect(seen.runs[0]!.stdin).toBeUndefined();
  expect(await texts(ui)).toContain("Made-up data");
  expect(await texts(ui)).not.toContain(FACTS);
  await clock.advance(200_000);
  expect(seen.runs).toHaveLength(1);

  await ui.press({ key: "terminal" });
  expect(seen.copies).toEqual([`node ${QUOTED} --show --demo`]);
  await ui.unmount();
});

test("the drawing follows the terminal, and the choice is kept for that terminal", async ($, on) => {
  const env: Record<string, string> = { TERM: "xterm-kitty" };
  const { seen, clock } = world(on, { env });
  await run($);
  const ui = await mounted($, clock);
  expect(seen.runs[0]!.argv).toContain("--picture");
  expect(await ui.find({ type: "Image" })).toBeDefined();

  await ui.press({ key: "mode" });
  await clock.advance(1);
  expect(seen.runs[1]!.argv).not.toContain("--picture");
  expect(await ui.find({ type: "Raster" })).toBeDefined();
  await ui.unmount();

  await run($);
  const again = await mounted($, clock);
  expect(await again.find({ type: "Raster" })).toBeDefined();
  await again.unmount();

  env.TERM = "xterm-ghostty";
  await run($);
  const other = await mounted($, clock);
  expect(await other.find({ type: "Image" })).toBeDefined();
  await other.unmount();
});

test("desktop mounts a picture and no Raster; a small pane keeps the rows and no chip", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const desktop = await mounted($, clock, { surface: "desktop" });
  expect(await desktop.find({ type: "Image" })).toBeDefined();
  expect(await desktop.find({ type: "Raster" })).toBeUndefined();
  await desktop.unmount();

  for (const props of [{ bodyColumns: 30 }, { scroll: { offset: 0, bodyRows: 12 } }]) {
    const ui = await mounted($, clock, props);
    expect(await ui.find({ type: "Raster" })).toBeUndefined();
    expect(await ui.find({ key: "row-main" })).toBeDefined();
    expect(await texts(ui)).toContain("A larger window shows the chip.");
    await ui.unmount();
  }
});

test("Read again asks in full, also during a slow read", async ($, on) => {
  let open = () => {};
  const facts: Facts = { title: "OLD READ", gate: new Promise<void>(resolve => { open = resolve; }) };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  Object.assign(facts, { gate: undefined, title: "NEW READ" });
  await ui.press({ key: "again" });
  await clock.advance(1);
  open();
  await clock.advance(1);

  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]!.argv).toContain("--fresh");
  expect(await texts(ui)).toContain("NEW READ");
  expect(await texts(ui)).not.toContain("OLD READ");
  await ui.unmount();
});

test("New terminal shows the same session's facts, by ID and in the same folders", async ($, on) => {
  const { seen, clock } = world(on, { hookEnv: { CLAUDE_PLUGIN_DATA: "/tmp/d d" }, env: { CLAUDE_CONFIG_DIR: "/tmp/c's" } });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  const command = `CLAUDE_CONFIG_DIR='/tmp/c'\\''s' CLAUDE_PLUGIN_DATA='/tmp/d d' node ${QUOTED} --show --session ${ID}`;
  expect(seen.copies).toEqual([command]);
  expect((await texts(ui)).join("\n")).toContain("Copied. Paste this");
  await ui.unmount();
});

test("New terminal gives no command for a folder that cannot be pasted, or a log without an ID", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { platform: "macos", root: "/tmp/a\nb", facts });
  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "terminal" });
  facts.transcript = "/home/nobody/.claude/projects/-made-up/notes.jsonl";
  await ui.press({ key: "terminal" });

  expect(seen.copies).toEqual([]);
  expect(seen.runs.filter(r => r.argv[0] !== "node")).toEqual([]);
  expect(seen.toasts.filter(t => t.startsWith("No command to paste"))).toHaveLength(2);
  await ui.unmount();
});

test("New terminal over SSH shows the command and stays open, and it does not say Copied when nothing was", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos", env: { SSH_TTY: "/dev/ttys0" }, copied: false });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect((await texts(ui)).join("\n")).toContain(`--show --session ${ID}`);
  expect((await texts(ui)).join("\n")).not.toContain("Copied.");
  expect(seen.runs.filter(r => r.argv[0] !== "node")).toEqual([]);
  expect(seen.closed).toBe(0);
  await ui.unmount();
});

test("New terminal on macOS opens Terminal, then closes the pane; else it shows the command", async ($, on) => {
  const { seen, clock } = world(on, { platform: "macos" });
  await run($);
  const ui = await mounted($, clock);

  await ui.press({ key: "terminal" });

  expect(seen.runs.at(-1)!.argv[0]).toBe("osascript");
  expect(seen.runs.at(-1)!.argv[2]).toContain('tell application "Terminal" to do script');
  expect(seen.closed).toBe(1);
  await ui.unmount();
});

test("the program's words reach the pane without control characters", async ($, on) => {
  const { clock } = world(on, { facts: { title: "\x1b[31mit\x1b[0m\r\b‮ " + "x".repeat(500) } });
  await run($);
  const ui = await mounted($, clock);

  expect(await texts(ui)).toContain(("it  " + "x".repeat(500)).slice(0, 300));
  await ui.unmount();
});

const gated = () => {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  return { gate, open };
};

test("after a resize only the newest revision is drawn again", async ($, on) => {
  const facts: Facts = { title: "OLD" };
  const { clock } = world(on, { facts });
  await run($);
  await (await mounted($, clock, { bodyColumns: 40 })).unmount();
  const wide = await mounted($, clock, { bodyColumns: 60 });
  Object.assign(facts, { revision: 2, title: "NEW" });
  await clock.advance(61_000);
  expect(await texts(wide)).toContain("NEW");
  await wide.unmount();

  const last = gated();
  facts.gate = last.gate;
  const narrow = await mounted($, clock, { bodyColumns: 40 });
  expect(await texts(narrow)).not.toContain("OLD");
  await narrow.unmount();
  // A run still waiting here would go on after the test.
  last.open();
  await clock.advance(1);
});

const widthOf = async (ui: any) => (await ui.find({ type: "Raster" }))?.props.columns;
const at = async ($: any, clock: any, bodyColumns: number) => {
  const ui = await mounted($, clock, { bodyColumns });
  const width = await widthOf(ui);
  await ui.unmount();
  return width;
};

test("a size whose drawing is no longer kept is drawn again when the pane returns to it", async ($, on) => {
  const { clock } = world(on, { facts: { running: true, same: true } });
  await run($);
  for (const width of [36, 40, 44, 48, 52]) expect(await at($, clock, width)).toBe(width);

  const ui = await mounted($, clock, { bodyColumns: 36 });
  expect(await widthOf(ui)).toBe(36);
  await ui.unmount();
});

test("a size that a newer revision dropped is drawn again when the pane returns to it", async ($, on) => {
  const facts: Facts = {};
  const { clock } = world(on, { facts });
  await run($);
  expect(await at($, clock, 52)).toBe(52);
  facts.revision = 2;
  expect(await at($, clock, 40)).toBe(40);

  expect(await at($, clock, 52)).toBe(52);
});

test("a click drops what other sizes held for the old wish", async ($, on) => {
  const facts: Facts = {};
  const { clock } = world(on, { facts });
  await run($);
  await (await mounted($, clock)).unmount();
  const narrow = await mounted($, clock, { bodyColumns: 50 });
  await narrow.press({ key: "row-agent-1" });
  await clock.advance(1);
  await narrow.unmount();

  const last = gated();
  facts.gate = last.gate;
  const wide = await mounted($, clock);
  expect(await texts(wide)).toContain("agents agent-1");
  expect(await texts(wide)).not.toContain("agents all");
  await wide.unmount();
  // A run still waiting here would go on after the test.
  last.open();
  await clock.advance(1);
});

test("another session's drawing does not stand in while the new one is read", async ($, on) => {
  const facts: Facts = { title: "FIRST SESSION" };
  const { clock } = world(on, { facts });
  await run($);
  await (await mounted($, clock)).unmount();

  const last = gated();
  Object.assign(facts, { transcript: TRANSCRIPT.replace("0a1b", "9f9f"), gate: last.gate });
  const ui = await mounted($, clock);
  expect(await texts(ui)).not.toContain("FIRST SESSION");
  await ui.unmount();
  // A run still waiting here would go on after the test.
  last.open();
  await clock.advance(1);
});

test("a snapshot that can't be handed back drops the older one, also in the second try", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.truncated = "with --keep";
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  await ui.press({ key: "row-main" });
  await clock.advance(1);

  expect(seen.runs.map(r => held(r))).toEqual([null, "packed 1", null, null]);
  await ui.unmount();
});

test("a newer reading without a snapshot drops the older one", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  Object.assign(facts, { revision: 2, noHeld: true });
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  await ui.press({ key: "row-main" });
  await clock.advance(1);

  expect(held(seen.runs[2]!)).toBeNull();
  await ui.unmount();
});

test("the snapshot of an answer that is not drawn is not kept: the numbers on screen stay its numbers", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  const first = gated();
  Object.assign(facts, { gate: first.gate, revision: 2 });
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  const last = gated();
  facts.gate = last.gate;
  first.open();
  await clock.advance(1);

  expect(held(seen.runs[2]!)).toBe("packed 1");
  expect(await texts(ui)).toContain("agents all");
  expect(await texts(ui)).not.toContain("agents agent-1");
  await ui.unmount();
  // A run still waiting here would go on after the test.
  last.open();
  await clock.advance(1);
});

for (const [name, facts] of [["an error", { reason: "excluded" }], ["a new revision each time", { counting: true }]] as const) {
  test(`two screens of different sizes and ${name}: one run for each, then only the timer`, async ($, on) => {
    const { seen, clock } = world(on, { facts: { ...facts } });
    await run($);
    const wide = await mounted($, clock);
    const narrow = await mounted($, clock, { surface: "desktop", bodyColumns: 50 });
    await clock.advance(400);

    expect(seen.runs.length).toBeLessThan(3);
    for (const ui of [wide, narrow]) expect(await texts(ui)).toContain("reason" in facts ? "You exclude this session." : "agents all");
    await wide.unmount();
    await narrow.unmount();
  });
}

test("after `changed` the next reading follows at once, once", async ($, on) => {
  const facts: Facts = { reason: "changed", once: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  await clock.advance(100);

  expect(seen.runs).toHaveLength(2);
  expect(await texts(ui)).toContain("agents all");

  Object.assign(facts, { reason: "changed", once: false });
  await ui.press({ key: "row-agent-1" });
  await clock.advance(400);
  expect(seen.runs).toHaveLength(4);
  expect(await texts(ui)).toContain("Your settings or names changed. The session is being read again.");
  await ui.unmount();
});

test("notices show behind a small i with their number, only when there are any", async ($, on) => {
  const facts: Facts = {};
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  expect((await ui.find({ key: "info" }))?.props.label).toBe("i 1");
  expect(await texts(ui)).not.toContain("A made-up notice.");
  await ui.press({ key: "info" });
  expect(await texts(ui)).toContain("A made-up notice.");

  facts.noNotices = true;
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  expect(await ui.find({ key: "info" })).toBeUndefined();
  await ui.unmount();
});

test("a lit drawing ends with the next timed question, also when nothing changed", async ($, on) => {
  const facts: Facts = { running: true, same: true, isLit: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.isLit = false;
  await clock.advance(10_500);
  expect(seen.runs[1]!.argv).not.toContain("--have");
  expect(seen.runs[1]!.argv).not.toContain("--fresh");
  await clock.advance(10_500);
  expect(seen.runs[2]!.argv).toContain("--have");
  await ui.unmount();
});

const SETTINGS = "Reading transcripts is off, or metamorph's settings can't be used.";

test("settings that were there and are gone show nothing but the sentence, until they are back", async ($, on) => {
  const facts: Facts = { running: true };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.settings = 1;
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  expect(await texts(ui)).toContain(SETTINGS);
  expect(await texts(ui)).not.toContain("agents agent-1");
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  await clock.advance(61_000);
  expect(await texts(ui)).toContain(SETTINGS);
  expect(held(seen.runs.at(-1)!)).toBeNull();

  facts.settings = 0;
  await clock.advance(61_000);
  expect(await texts(ui)).toContain("agents all");
  await ui.unmount();
});

test("r reads with the settings there are, and a new pane starts without a memory of them", async ($, on) => {
  const facts: Facts = {};
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.settings = 2;
  await ui.press({ key: "row-agent-1" });
  await clock.advance(1);
  expect(await texts(ui)).toContain(SETTINGS);
  await ui.press({ key: "again" });
  await clock.advance(1);
  expect(await texts(ui)).toContain("agents all");
  await ui.unmount();

  facts.settings = 0;
  await run($);
  await (await mounted($, clock)).unmount();
  await run($);
  facts.settings = 2;
  const fresh = await mounted($, clock);
  expect(await texts(fresh)).toContain("agents all");
  await fresh.unmount();
});

test("the All / Failed switch shows only when something failed", async ($, on) => {
  const facts: Facts = {};
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "view-steps" });
  await clock.advance(1);
  expect(await ui.find({ key: "only" })).toBeUndefined();

  facts.hasFailed = true;
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  expect((await ui.find({ key: "only" }))?.props.label).toBe("Failed");
  await ui.unmount();
});

// The test kit cannot raise ui.key, so these call the hook register() gives it.
function keyHook() {
  let hook: any;
  let matcher: any;
  register(((event: string, second: any, third: any) => {
    if (event === "ui.key") [matcher, hook] = [second, third];
  }) as any, {} as any);
  let state: any = { want: BASE, turn: 0, keys: false, info: false, shown: {}, mode: "chars" };
  let later: Array<() => unknown> = [];
  const $ = {
    clock: { after: (_: number, fn: () => unknown) => void (later = [...later, fn]) },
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
    const now = later;
    later = [];
    for (const fn of now) await fn();
    await Promise.resolve();
    return passed;
  };
  return { matcher, press, state: () => state };
}

test("the pane's letters are taken and change what is asked for", async () => {
  const { matcher, press, state } = keyHook();
  expect(matcher).toEqual({ component: "Pane", requestId: "metamorph" });

  expect(await press("f")).toBe(false);
  expect(state().want.view).toBe("flame");
  await press("t");
  expect(state().want.measure).toBe("tokens");
  await press("s");
  expect(state().want.view).toBe("steps");
  // Nothing has failed that the pane knows of, so there is no switch.
  await press("x");
  expect(state().want.only).toBe("");
  await press("i");
  expect(state().info).toBe(true);
  await press("l");
  expect(state().want.view).toBe("timeline");
  await press("a");
  expect(state().want.view).toBe("agents");
  await press("?");
  expect(state().keys).toBe(true);
});

test("keys that mean nothing here stay out of the chat, the others go on", async () => {
  const { press } = keyHook();

  // Typed, though longer than one unit: an emoji, and a letter with a combining accent.
  for (const key of ["Z", "9", "/", " ", "space", "\u{1F600}", "é"]) expect([key, await press(key)]).toEqual([key, false]);
  for (const key of ["tab", "escape", "return", "up", "down", "backspace"]) {
    expect([key, await press(key)]).toEqual([key, true]);
  }
  expect(await press("o", { ctrl: true })).toBe(true);
  expect(await press("3", { meta: true })).toBe(true);
});

const NO_PATH = "Claude Code gave no path to this session's log just now, so its facts could not be checked.";
test("Read again after the session is excluded takes the old facts away", async ($, on) => {
  const facts: Facts = { title: "OLD FACTS" };
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);

  facts.reason = "excluded";
  await ui.press({ key: "again" });
  await clock.advance(1);

  expect(await texts(ui)).toContain("You exclude this session.");
  expect(await texts(ui)).not.toContain("OLD FACTS");
  await ui.unmount();
});

for (const [name, gone, back] of [
  ["is empty", { transcript: "" }, { transcript: TRANSCRIPT }],
  ["can't be asked for", { noInfo: true }, { noInfo: false }],
] as const) {
  test(`Read again while the path ${name}: the old facts go at once, and come back with the path`, async ($, on) => {
    const facts: Facts = { title: "OLD FACTS" };
    const { seen, clock } = world(on, { facts });
    await run($);
    const ui = await mounted($, clock);
    const other = await mounted($, clock, { surface: "desktop", bodyColumns: 50 });
    const made = seen.runs.length;

    Object.assign(facts, gone);
    for (let i = 0; i < 2; i++) {
      await ui.press({ key: "again" });
      await clock.advance(1);
      for (const pane of [ui, other]) {
        expect(await texts(pane)).toContain(NO_PATH);
        expect(await texts(pane)).not.toContain("OLD FACTS");
      }
    }
    expect(seen.runs).toHaveLength(made);

    Object.assign(facts, back, { title: "NEW FACTS" });
    await clock.advance(61_000);
    await clock.advance(1);
    expect(await texts(ui)).toContain("NEW FACTS");
    expect(await texts(ui)).not.toContain(NO_PATH);
    await ui.unmount();
    await other.unmount();
  });
}

// The kit fails the file when the closed pane then asks for a timer with a wait below zero.
test("closing while unchecked facts are taken off sets no timer", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  let ui: any;
  let isClosing = false;
  on("state.set", async (_: unknown, e: any, next: any) => {
    const done = await next(e);
    if (!isClosing && JSON.stringify(e).includes(NO_PATH)) {
      isClosing = true;
      await ui.press({ key: "close" });
    }
    return done;
  });
  await run($);
  ui = await mounted($, clock);
  facts.transcript = "";
  for (let i = 0; i < 6 && !isClosing; i++) await clock.advance(61_000);
  await clock.advance(1);

  expect([isClosing, seen.closed]).toEqual([true, 1]);
  await ui.unmount();
});

test("Read again without a path, during a slow read: the old facts go before that read ends", async ($, on) => {
  const slow = gated();
  const facts: Facts = { title: "OLD FACTS" };
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  Object.assign(facts, { gate: slow.gate, title: "SLOW FACTS" });
  await ui.press({ key: "row-main" });
  await clock.advance(1);

  facts.transcript = "";
  await ui.press({ key: "again" });
  await clock.advance(1);
  expect(await texts(ui)).toContain(NO_PATH);
  expect(await texts(ui)).not.toContain("OLD FACTS");
  slow.open();
  await clock.advance(1);

  expect(await texts(ui)).toContain(NO_PATH);
  expect(await texts(ui)).not.toContain("SLOW FACTS");

  // What that read made is from before the press: the next one reads the logs.
  Object.assign(facts, { transcript: TRANSCRIPT, gate: undefined, title: "NEW FACTS" });
  await clock.advance(61_000);
  await clock.advance(1);
  expect(held(seen.runs.at(-1)!)).toBe(null);
  expect(await texts(ui)).toContain("NEW FACTS");
  await ui.unmount();
});

test("the path goes missing while Read again waits for a slow read: the old facts go", async ($, on) => {
  const slow = gated();
  const facts: Facts = { title: "OLD FACTS" };
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  Object.assign(facts, { gate: slow.gate });
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  await ui.press({ key: "again" });
  await clock.advance(1);
  // A later click takes the place of the waiting wish.
  await ui.press({ key: "view-flame" });
  await clock.advance(1);

  facts.transcript = "";
  slow.open();
  await clock.advance(1);

  expect(await texts(ui)).toContain(NO_PATH);
  expect(await texts(ui)).not.toContain("OLD FACTS");
  await ui.unmount();
});

test("a click after Read again, while a read runs, is still asked in full", async ($, on) => {
  const slow = gated();
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  facts.gate = slow.gate;
  await ui.press({ key: "row-main" });
  await clock.advance(1);
  await ui.press({ key: "again" });
  await clock.advance(1);
  await ui.press({ key: "view-flame" });
  await clock.advance(1);
  facts.gate = undefined;
  slow.open();
  await clock.advance(1);

  expect(seen.runs.at(-1)!.argv).toContain("--fresh");
  expect(after(seen.runs.at(-1)!.argv, "--view")).toBe("flame");
  await ui.unmount();
});

for (const reason of ["clear", "resume"] as const) {
  test(`an untouched pane reads the new session soon after /${reason}`, async ($, on) => {
    const facts: Facts = { title: "OLD FACTS" };
    const { clock } = world(on, { facts });
    await run($);
    const ui = await mounted($, clock);

    await $.session.end({ reason, sessionId: ID });
    Object.assign(facts, { transcript: TRANSCRIPT.replace("0a1b", "9f9f"), title: "SECOND SESSION" });
    await clock.advance(1_100);
    await clock.advance(1);

    expect(await texts(ui)).toContain("SECOND SESSION");
    expect(await texts(ui)).not.toContain("OLD FACTS");
    await ui.unmount();
  });
}

test("a pane that can't be placed says so in our own words", async ($, on) => {
  const { seen } = world(on, { facts: { unplaced: true } });

  await run($);

  expect(seen.toasts).toEqual(["The metamorph pane can't be shown here."]);
});

// Waits for `ms` in all, and lets a press or a new size be read at once.
async function passed(clock: any, ms: number) {
  await clock.advance(1);
  await clock.advance(1);
  await clock.advance(ms - 2);
}

async function expectFacts(ui: any, isKept: boolean, at: string) {
  const shown = await texts(ui);
  expect([at, shown.includes("OLD FACTS"), shown.includes(NO_PATH)]).toEqual([at, isKept, !isKept]);
}

// Facts on screen and the path just gone. Not running, so an ask is every 60 s and the limit is 120 s.
async function pathGone($: any, on: any) {
  const facts: Facts = { title: "OLD FACTS" };
  const made = world(on, { facts });
  await run($);
  const ui = await mounted($, made.clock);
  facts.transcript = "";
  return { ...made, facts, ui };
}

test("40 clicks 30 s apart do not keep facts that can't be checked", async ($, on) => {
  const { seen, clock, ui } = await pathGone($, on);

  for (let i = 0; i < 40; i++) {
    await ui.press({ key: i % 2 ? "view-agents" : "view-flame" });
    await clock.advance(1);
    await clock.advance(1);
    // The fifth click is exactly at the limit.
    await expectFacts(ui, i < 4, `click ${i}`);
    await clock.advance(29_998);
  }
  expect(seen.runs).toHaveLength(1);
  await ui.unmount();
});

test("new sizes do not keep facts that can't be checked", async ($, on) => {
  const { clock, ui } = await pathGone($, on);
  await ui.unmount();

  for (let i = 0; i < 8; i++) {
    const sized = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 40 + i } });
    await passed(clock, 2);
    await expectFacts(sized, i < 4, `size ${i}`);
    await clock.advance(29_998);
    await sized.unmount();
  }
});

test("clicks between the timer's asks do not move the limit", async ($, on) => {
  const facts: Facts = { title: "OLD FACTS", running: true };
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  facts.transcript = "";

  // The first ask without a path is the timer's, 10 s on; the limit is 20 s after it.
  await clock.advance(12_000);
  for (const view of ["view-flame", "view-agents", "view-flame"]) {
    await ui.press({ key: view });
    await passed(clock, 5_000);
    await expectFacts(ui, true, view);
  }
  await clock.advance(2_000);
  await clock.advance(1_100);
  await clock.advance(1);

  await expectFacts(ui, false, "after the limit");
  await ui.unmount();
});

test("a path that is back just before the limit keeps the facts, and the limit starts anew", async ($, on) => {
  const { clock, facts, ui } = await pathGone($, on);
  await ui.press({ key: "view-flame" });
  await passed(clock, 119_000);
  facts.transcript = TRANSCRIPT;
  await ui.press({ key: "view-agents" });
  await passed(clock, 2_000);
  await expectFacts(ui, true, "back");

  facts.transcript = "";
  await ui.press({ key: "view-flame" });
  await passed(clock, 119_000);
  await expectFacts(ui, true, "gone again");
  await clock.advance(2_000);
  await expectFacts(ui, false, "gone too long");
  await ui.unmount();
});

test("a path that is back just after the limit is read in full", async ($, on) => {
  const { seen, clock, facts, ui } = await pathGone($, on);
  await clock.advance(60_000);
  await clock.advance(121_000);
  await expectFacts(ui, false, "gone too long");

  // The program would say `same` to a question that names a revision.
  Object.assign(facts, { transcript: TRANSCRIPT, same: true, title: "NEW FACTS" });
  await clock.advance(61_000);
  await clock.advance(1);

  expect(seen.runs.at(-1)!.argv).not.toContain("--have");
  expect(await texts(ui)).toContain("NEW FACTS");
  expect(await texts(ui)).not.toContain(NO_PATH);
  await ui.unmount();
});

test("a run in flight at /clear does not put the look at the new session off", async ($, on) => {
  const slow = gated();
  const facts: Facts = { title: "OLD FACTS" };
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  facts.gate = slow.gate;
  await ui.press({ key: "row-main" });
  await passed(clock, 2);

  await $.session.end({ reason: "clear", sessionId: ID });
  slow.open();
  await clock.advance(1);
  Object.assign(facts, { transcript: TRANSCRIPT.replace("0a1b", "9f9f"), gate: undefined, title: "SECOND SESSION" });
  await clock.advance(1_100);
  await clock.advance(1);

  expect(await texts(ui)).toContain("SECOND SESSION");
  expect(await texts(ui)).not.toContain("OLD FACTS");
  await ui.unmount();
});

test("a path that comes and goes waits for the timer, and the facts still leave on time", async ($, on) => {
  const facts: Facts = { running: true };
  const { clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock);
  expect(await texts(ui)).toContain(FACTS);
  // The next look finds the path, the one after it does not, and so on.
  facts.looks = 0;
  facts.flaps = true;
  await clock.advance(10_050);
  expect(facts.looks).toBeLessThan(10);
  await clock.advance(20_500);
  expect(facts.looks).toBeLessThan(30);
  expect(await texts(ui)).not.toContain(FACTS);
  expect(await texts(ui)).toContain(NO_PATH);
  await ui.unmount();
});

// Narrow panes put the words on their own line, a wide one beside the bar.
for (const [bodyColumns, isUnder] of [[36, true], [52, true], [72, false]] as const) {
  test(`words that are never cut are whole at ${bodyColumns} columns`, async ($, on) => {
    const { clock } = world(on, { facts: { started: true } });
    await run($);
    const ui = await mounted($, clock, { bodyColumns });
    const lines = (await texts(ui)).filter(t => t.includes(WHO));
    expect(lines).toHaveLength(1);
    expect((await texts(ui)).some(t => t.startsWith("1) Explore 1"))).toBe(true);
    if (isUnder) expect(lines[0]).toBe(`   ${WHO}`);
    else {
      expect(lines[0]).toContain("Explore 1");
      expect(lines[0]).toContain("━");
    }
    await ui.unmount();
  });
}

test("a row's key is written as 1) , and a long end is cut to keep the row inside the pane", async ($, on) => {
  const end = "about 8.1 min, some time unknown, 28%";
  const { clock } = world(on, { facts: { end, labels: ["a-name-without-a-number"] } });
  await run($);
  const ui = await mounted($, clock, { bodyColumns: 36 });
  const line = (await texts(ui)).find(t => t.startsWith("1) "))!;
  expect(line.length).toBe(36);
  expect(line.endsWith("..")).toBe(true);
  expect((await ui.find({ key: "row-agent-1" }))!.props.label).toBe("1) a-name-without-a-number");
  await ui.unmount();
});

test("a line of the timeline stands behind its row's key", async ($, on) => {
  const { clock } = world(on);
  await run($);
  const ui = await mounted($, clock);
  await ui.press({ key: "view-timeline" });
  await clock.advance(1);
  expect((await texts(ui)).some(t => t.startsWith("1) main "))).toBe(true);
  expect((await ui.find({ key: "row-main" }))!.props.label).toBe("1) main");
  await ui.unmount();
});

// Claude Code moves the pane when the window gets wide or narrow, and the pane loses the keys with it.
const seat = (placement: string, isFocused: boolean) => ({ ...PANE.props, placement, isFocused });

test("a pane that had the keys asks for them again after it was moved, once", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock, seat("inline", true));
  expect(seen.focused).toBe(1);

  // To the side of the chat, the keys are gone in the drawing that moves it.
  await ui.redraw(seat("dock", false));
  await clock.advance(200);
  expect(seen.focused).toBe(2);

  await ui.redraw(seat("dock", false));
  await clock.advance(200);
  expect(seen.focused).toBe(2);

  // Back under it, they go one drawing later.
  await ui.redraw(seat("dock", true));
  await ui.redraw(seat("inline", true));
  await clock.advance(10);
  await ui.redraw(seat("inline", false));
  await clock.advance(200);
  expect(seen.focused).toBe(3);
  await ui.unmount();
});

test("a pane the person left, or that kept the keys, doesn't ask for them", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock, seat("inline", true));

  await ui.redraw(seat("dock", true));
  await clock.advance(200);
  await ui.redraw(seat("dock", false));
  await clock.advance(200);
  await ui.redraw(seat("inline", false));
  await clock.advance(200);

  expect(seen.focused).toBe(1);
  await ui.unmount();
});

test("a pane closed right after it was moved stays closed", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock, seat("inline", true));

  await ui.redraw(seat("dock", false));
  await ui.press({ key: "close" });
  await clock.advance(200);

  expect(seen.opened).toBe(1);
  await ui.unmount();
});

test("a pane moved there and back within a moment still gets its keys, once", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock, seat("inline", true));

  await ui.redraw(seat("dock", false));
  await clock.advance(95);
  await ui.redraw(seat("inline", true));
  await clock.advance(7);
  await ui.redraw(seat("inline", false));
  await clock.advance(300);

  expect(seen.focused).toBe(2);
  await ui.unmount();
});

// The test kit cannot raise ui.key, so this calls the hooks one register() gives.
for (const [name, key, asked] of [["Escape", "escape", 0], ["another key", "down", 1]] as const) {
  test(`${name} right after the pane was moved: the keys are asked for ${asked} times`, async () => {
    let press: any;
    let draw: any;
    register(((event: string, _: any, hook: any) => {
      if (event === "ui.key") press = hook;
      if (event === "ui.render") draw = hook;
    }) as any, {} as any);
    let later: Array<() => unknown> = [];
    let opened = 0;
    const $ = {
      clock: { after: (_: number, fn: () => unknown) => {
        later = [...later, fn];
        return { cancel: () => void (later = later.filter(f => f !== fn)) };
      } },
      ui: { resolve: () => ({}), open: async () => ({ isPlaced: Boolean(++opened) }) },
      // The place is noted before anything is read, so the drawing may end here.
      state: { get: async () => { throw new Error("no state"); } },
    };
    const drawn = (placement: string, isFocused: boolean) =>
      draw($, { surface: "terminal", props: seat(placement, isFocused) }).catch(() => {});

    await drawn("dock", true);
    await drawn("inline", true);
    await press($, { key }, async () => ({}));
    await drawn("inline", false);
    for (const fn of later) await fn();

    expect(opened).toBe(asked);
  });
}

test("a refused request for the keys breaks nothing", async ($, on) => {
  const facts: Facts = {};
  const { seen, clock } = world(on, { facts });
  await run($);
  const ui = await mounted($, clock, seat("inline", true));

  facts.refuses = true;
  await ui.redraw(seat("dock", false));
  await clock.advance(200);

  expect(seen.focused).toBe(2);
  expect(await texts(ui)).toContain(FACTS);
  await ui.unmount();
});

test("the pane on another screen is no move of the one in the terminal", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const ui = await mounted($, clock, seat("inline", true));
  const desktop = await mounted($, clock, { surface: "desktop", ...seat("dock", false) });
  await clock.advance(200);

  expect(seen.focused).toBe(1);
  await desktop.unmount();
  await ui.unmount();
});

test("a pane opened again starts without the place of the last one", async ($, on) => {
  const { seen, clock } = world(on);
  await run($);
  const first = await mounted($, clock, seat("inline", true));
  await first.press({ key: "close" });
  await first.unmount();

  await run($);
  const ui = await mounted($, clock, seat("dock", false));
  await clock.advance(200);

  expect(seen.focused).toBe(2);
  await ui.unmount();
});
