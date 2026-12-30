// The pane: four views of the running session's facts, or of made-up data for /metamorph demo. No model call and no
// hook on tools or prompts. The mod reads no log or settings itself; its program does (dist/chip/session.js), one view
// at a time, and everything drawn here is that program's answer.
import { atom, read, update } from "claude-code";
import type { EngineInterface, Register, RenderSurface, Timer } from "claude-code";

import type { Answer, PaneRow, Shown, Tone, View, Want } from "../types";

const PANE = "metamorph";
const PICTURE_TERMS = ["xterm-ghostty", "xterm-kitty", "ghostty", "kitty", "iTerm.app"];
const TABS: [Want["view"], string][] = [["agents", "Agents"], ["flame", "Flame graph"], ["timeline", "Timeline"], ["steps", "Steps"]];
const VIEW_KEYS: Record<string, Want["view"]> = { a: "agents", f: "flame", l: "timeline", s: "steps" };
const BASE: Want = { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 };
const KEYS = "a agents  f flame  l timeline  s steps  1-8 open  b back  j k more  t time/tokens  x all/failed  "
  + "r read again  p picture  n new terminal  c close  i notices  ? keys";
const COLORS: Record<Tone, string> = { name: "#ffffff", value: "#9a9ca4", bad: "#ff5c48", dim: "#55575e", gray: "#777b87", white: "#e6e8ec" };
// Behind the words on the chip, so that they show on a light theme too.
const DIE = "#000000";
const KEPT = 4;
// Below this, the chip holds no names.
const MIN_COLUMNS = 36;
const MAX_COLUMNS = 72;
// Rows of a full pane that are not the chip.
const AROUND = 14;
const BAR = 12;

// The program gives up at 20 s; this is for one that cannot.
const TIMEOUT_MS = 30_000;
const RUNNING_MS = 10_000;
const IDLE_MS = 60_000;
// The old facts go when this many timed asks would have found no transcript path.
const PATH_TRIES = 3;
// A moved pane loses the keys in the same drawing or some ms later.
const MOVED_MS = 100;
// ms from the end of a session to the look for the next one.
const SWITCH_MS = 1000;
const NO_PATH = "Claude Code gave no path to this session's log just now, so its facts could not be checked.";
const NO_LOG = "This session keeps no log on this machine.";
const FAILED = "The facts program failed.";
// The program's reason codes. Nothing else it says, and no error's words, reach the pane.
const WHY: Record<string, string> = {
  "no-log": "There is no session log that can be read yet.",
  settings: "Reading transcripts is off, or metamorph's settings can't be used.",
  blocked: "Your permission rules, or links to this session, do not let metamorph open it.",
  saved: "The saved rules of this session are damaged. Open /metamorph in that session to save them again.",
  excluded: "You exclude this session.",
  "too-large": "The session log is too large to read.",
  failed: "The facts of this session could not be worked out.",
  slow: "Working out the facts of this session took too long.",
  changed: "Your settings or names changed. The session is being read again.",
  "no-agent": "This agent isn't in the session.",
};
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const view = atom({ plugin: "metamorph", key: "view" } as const, {
  source: "session",
  mode: "chars",
  want: BASE,
  turn: 0,
  keys: false,
  info: false,
  shown: {},
  command: "",
  copied: false,
} as View);
const CELL = { plugin: "engine", key: "cellPixels" } as const;
// The permission rules in force now, which can hold ones that are in no settings file.
const RULES = { plugin: "engine", key: "rules" } as const;

// One run of the program: what for, and at which size.
type Job = {
  turn: number;
  source: View["source"];
  log: string;
  want: Want;
  size: string;
  columns: number;
  rows: number;
  pixels: string;
  picture: boolean;
  fresh?: boolean;
  have?: number;
  timed?: boolean; // asked by the timer
  again?: boolean; // the one reading that follows "changed"
};

// Memory of this process. The snapshot is never put in $.state, and closing the pane drops all of it.
let held: { log: string; revision: number; value: string } | null = null; // the program's packed text
let wished: Job | null = null; // the newest wish that no run has taken yet
let onScreen: Job | null = null; // what was drawn last
let answered: Answer | null = null; // and the answer in it, for the keys
let timer: Timer | null = null;
// One run for each wish and size; only a timer or a key asks for one again.
const ran = new Set<string>();
// The size each surface drew last: coming back to one whose drawing is gone asks for it again.
const sizeOn = new Map<RenderSurface, string>();
let isRunning = false;
let isFresh = false; // "Read again" was pressed
let epoch = 0; // closing and reopening: what was asked before is thrown away
let isClosed = false; // nothing is read until /metamorph opens the pane again
let paneLog: string | null = null; // the log of the session the pane last read
let dropAt: number | null = null; // when facts that can't be checked have stayed too long
let isDropped = false; // and whether they were taken off
let moves = 0; // runs in a row not started: the path was another one just before them
let took = 0; // ms of the last reading of the logs
let settingsSeen: number | null = null; // the best settings file an answer found while the pane is open
let surfaceNow: RenderSurface = "terminal";
let seat: { placement: string; isFocused: boolean } | null = null; // where the terminal drew the pane last
let regain: Timer | null = null; // the look whether a moved pane lost the keys
let noKeep = ""; // the log whose snapshot is too large to hand back

// The path is there, or nothing of the last session is left.
function found() {
  dropAt = null;
  isDropped = false;
}

function forget() {
  epoch++;
  held = null;
  wished = null;
  onScreen = null;
  answered = null;
  paneLog = null;
  found();
  moves = 0;
  isFresh = false;
  took = 0;
  settingsSeen = null;
  seat = null;
  regain?.cancel();
  regain = null;
  timer?.cancel();
  timer = null;
}

// Opening the open pane again only asks for the keys. The engine gives them only over an empty chat input.
const openPane = ($: EngineInterface) => $.ui.open({ id: PANE, title: "metamorph", focus: true, columns: 64, rows: 40 });

// Text from another program: no escape sequences and no control or invisible characters, which Text refuses, and cut.
const ESCAPES = /(\x1b\]|\x9d)[^\x07\x1b\x9c]*(\x07|\x9c|\x1b\\)?|(\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]/g;
// Cut by character: half of a pair is refused too.
const plain = (text: string) =>
  Array.from(String(text).replace(ESCAPES, "").replace(/(?!\s)\p{C}/gu, "").replace(/[\r\n\t\v\f\u2028\u2029]/g, " ")).slice(0, 300).join("");

const session = (log: string) => log.slice(log.lastIndexOf("/") + 1);
const wishOf = (turn: number, log: string, want: Want) => `${turn}:${session(log)}:${JSON.stringify(want)}`;

const runOf = (job: Job) => `${job.size}:${wishOf(job.turn, job.log, job.want)}`;

const transcriptOf = async ($: EngineInterface) =>
  (await $.session.info().then(info => info.transcriptPath, () => undefined)) ?? "";

async function script($: EngineInterface) {
  const env = await $.process.hookEnv();
  return { env, path: `${env.CLAUDE_PLUGIN_ROOT}/dist/chip/session.js` };
}

function argsOf(job: Job, isKeep: boolean) {
  const { want } = job;
  return [
    "--json", ...(job.source === "demo" ? ["--demo"] : ["--log", job.log]),
    "--view", want.view, "--columns", String(job.columns), "--rows", String(job.rows), "--pixels", job.pixels,
    ...(want.agent ? ["--agent", want.agent] : []),
    ...(want.part ? ["--part", want.part] : []),
    ...(want.step ? ["--step", String(want.step)] : []),
    ...(want.measure === "tokens" ? ["--measure", "tokens"] : []),
    ...(want.only ? ["--only", "failed"] : []),
    ...(want.at ? ["--at", String(want.at)] : []),
    ...(job.picture ? ["--picture"] : []),
    ...(isKeep ? ["--keep"] : []),
    ...(job.fresh ? ["--fresh"] : job.have !== undefined ? ["--have", String(job.have)] : []),
  ];
}

type Made = (Answer & { held?: string | null; same?: undefined }) | { same: true; settings?: number };

// The program's answer, or why there is none, in our own words.
async function ask($: EngineInterface, job: Job): Promise<Made | { error: string; isChanged?: boolean } | { isMoved: true }> {
  const isSession = job.source === "session";
  if (isSession && !job.log) return { error: NO_LOG };
  let out;
  try {
    const { env, path } = await script($);
    const live = isSession ? (await $.state.get(RULES)).value ?? null : null;
    // /clear or /resume while the rules were read: they may be another session's, and are saved for the log named.
    if (isSession && (await transcriptOf($)) !== job.log) return { isMoved: true };
    const start = async (isKeep: boolean) => {
      if (isClosed) throw new Error("closed");
      return $.process.run(["node", path, ...argsOf(job, isKeep)], {
        env,
        timeoutMs: TIMEOUT_MS,
        ...(isSession ? { stdin: JSON.stringify({ live, held: held?.log === job.log ? held.value : null }) } : {}),
      });
    };
    const isKeep = isSession && noKeep !== job.log;
    out = await start(isKeep);
    // Too much for one run: once more without a snapshot, and no more of it for this session. An older one would
    // not hold what is newer, so it is dropped too.
    if (out.isStdoutTruncated && isKeep) {
      noKeep = job.log;
      held = null;
      out = await start(false);
    }
  } catch {
    return { error: "The facts program could not be run, or took too long. It needs `node` (18 or newer) on the PATH." };
  }
  if (out.isStdoutTruncated) return { error: "The facts program's output was cut." };
  if (out.exitCode !== 0) return { error: FAILED };
  try {
    const made = JSON.parse(out.stdout);
    if (typeof made.reason === "string") return { error: WHY[made.reason] ?? WHY.failed!, isChanged: made.reason === "changed" };
    return made.same === true || (made.state && Array.isArray(made.rows) && Array.isArray(made.notices)) ? made : { error: FAILED };
  } catch {
    return { error: FAILED };
  }
}

// While the pane is open it asks again for exactly what is on screen, at a calm pace.
function later($: EngineInterface, answer: Answer | null) {
  timer?.cancel();
  timer = null;
  if (onScreen?.source !== "session") return;
  const wait = answer?.running ? Math.max(RUNNING_MS, 10 * took) : IDLE_MS;
  timer = $.clock.after(wait, () => {
    if (!onScreen) return;
    // A lit drawing is drawn again from the kept snapshot: `same` would leave it lit.
    const again = answered?.ticking ? { fresh: true } : answered && !answered.chip?.isLit ? { have: answered.revision } : {};
    wished = { ...onScreen, ...again, timed: true };
    return void pump($);
  });
}

async function run($: EngineInterface, job: Job) {
  const mine = epoch;
  const start = Date.now();
  let made: Awaited<ReturnType<typeof ask>> = await ask($, job);
  // Closed or reopened since: nothing of it is kept. Another session's answer is never drawn: see ui.render.
  if (mine !== epoch) return;
  // Nothing was started: pump looks at the path again. A newer wish wins. A path that comes and goes would be looked
  // at without a pause, so after a few times in a row it is waited for like one that is gone.
  if ("isMoved" in made) {
    if (++moves < PATH_TRIES) wished ??= job;
    else await pathless($, job);
    return;
  }
  moves = 0;
  // Only now: one look that finds the path, with none just before the run, checks nothing.
  if (job.source === "session") found();
  // Settings that were there and are gone: what the program then read without them is not shown.
  if (!("error" in made) && made.settings !== undefined) {
    if (settingsSeen !== null && made.settings > settingsSeen) made = { error: WHY.settings! };
    else settingsSeen = made.settings;
  }

  if ("error" in made) {
    held = null;
    answered = null;
    let turn = job.turn;
    await update($, view, (v): View => {
      if (mine !== epoch) return v;
      turn = v.turn;
      const wish = wishOf(v.turn, job.log, BASE);
      // Another size shows this one too until its timer: each wish and size is run once.
      const entry: Shown = { session: session(job.log), wish, error: made.error };
      return { ...v, want: BASE, shown: { [job.size]: entry } };
    });
    if (mine !== epoch) return;
    ran.add(runOf({ ...job, turn, want: BASE }));
    // The settings changed under the reading: the next one follows at once, one time.
    if (made.isChanged && !job.again && !wished) wished = { ...job, turn, want: BASE, have: undefined, fresh: false, again: true };
    else later($, null);
    return;
  }
  if (made.same) return later($, answered);

  const { held: packed, ...answer } = made;
  // A reading of the logs: it came with a snapshot, or there is none to use.
  if (packed || held?.revision !== answer.revision) took = Date.now() - start;
  // A newer wish wins.
  let isDrawn = false;
  await update($, view, (v): View => {
    if (mine !== epoch) return v;
    isDrawn = v.turn === job.turn && (wished === null || wished.turn === job.turn);
    if (!isDrawn) return v;
    const wish = wishOf(v.turn, job.log, answer.state);
    const entry: Shown = { session: session(job.log), wish, answer };
    // Only the newest reading of what is on screen is kept, for a few sizes, so two screens don't take turns.
    const others = Object.entries(v.shown).filter(([size, s]) => size !== job.size && s.wish === wish && s.answer?.revision === answer.revision);
    return { ...v, want: answer.state, shown: Object.fromEntries([...others, [job.size, entry]].slice(-KEPT)) };
  });
  if (mine !== epoch) return;
  // The numbers on screen are those of the kept snapshot: that of an answer not drawn does not take its place.
  if (!isDrawn && (held || answered)) return;
  // A newer reading without a snapshot leaves no older one.
  if (packed) held = { log: job.log, revision: answer.revision, value: packed };
  else if (held?.revision !== answer.revision) held = null;
  if (!isDrawn) return;
  // The timer brought something new: the other sizes may ask for it once.
  if (job.timed) ran.clear();
  ran.add(runOf({ ...job, want: answer.state }));
  answered = answer;
  later($, answer);
}

// The same job is asked again later, to see whether the path is back.
function retry($: EngineInterface, job: Job, wait: number) {
  timer?.cancel();
  timer = $.clock.after(wait, () => {
    wished ??= { ...job, timed: true };
    return void pump($);
  });
}

// "Read again" could not look: what can't be checked does not stay. No drawing is for the wish "", so one still asks.
async function unchecked($: EngineInterface) {
  held = null;
  answered = null;
  isDropped = true;
  const mine = epoch;
  const entry: Shown = { session: session(paneLog ?? ""), wish: "", error: NO_PATH };
  await update($, view, (v): View => (mine !== epoch || !onScreen ? v : { ...v, want: BASE, shown: { [onScreen.size]: entry } }));
}

// No path, so nothing can be checked: the drawing stays for a moment only. The limit is counted from the first ask
// that found none, whoever asks and however often.
async function pathless($: EngineInterface, job: Job) {
  const mine = epoch;
  const every = answered?.running ? RUNNING_MS : IDLE_MS;
  const now = await $.clock.now();
  if (mine !== epoch) return;
  dropAt ??= now + (PATH_TRIES - 1) * every;
  let next = job;
  if ((job.fresh && !job.timed) || (!isDropped && now >= dropAt)) {
    await unchecked($);
    // Closed or reopened during that write: `dropAt` is gone, and no timer of this job may be set.
    if (mine !== epoch) return;
    next = { ...job, want: BASE };
  }
  // Once they are gone, a question naming a revision would be answered "same" and draw nothing.
  if (isDropped) retry($, { ...next, have: undefined }, every);
  else retry($, next, Math.min(every, dropAt - now));
}

// One program runs at a time; while it runs only the newest wish is remembered.
async function pump($: EngineInterface) {
  if (isRunning) return;
  isRunning = true;
  try {
    while (wished && !isClosed) {
      let job = wished;
      wished = null;
      // Until a run takes it, every wish made after "Read again" is one in full.
      if (job.fresh && !job.timed) isFresh = false;
      if (job.source === "session") {
        const mine = epoch;
        const log = await transcriptOf($);
        if (mine !== epoch) continue;
        if (!log && paneLog) {
          await pathless($, job);
          continue;
        }
        // After /clear or /resume: the old facts go. The drawing that this write brings asks for the new session, at
        // its own size.
        if (log !== job.log || (paneLog !== null && log !== paneLog)) {
          held = null;
          answered = null;
          ran.clear();
          paneLog = log;
          found();
          wished = null;
          await update($, view, (v): View => (mine !== epoch ? v : { ...v, want: BASE, shown: {}, turn: v.turn + 1 }));
          continue;
        }
        paneLog = log;
      }
      ran.add(runOf(job));
      await run($, job);
    }
  } finally {
    isRunning = false;
  }
}

// Closed by the person or by us: nothing is kept, and nothing is read again, also not for a last drawing of the
// closing pane; /metamorph starts a new one.
async function closed($: EngineInterface) {
  forget();
  isClosed = true;
  await update($, view, (v): View => ({ ...v, shown: {} }));
}

// Forgotten here too, so that it does not rest on a plugin hearing its own close.
async function close($: EngineInterface) {
  await closed($);
  await $.ui.close({ id: PANE });
}

// A click: the next drawing is made by a run, with the snapshot in memory.
async function open($: EngineInterface, go: Want | null | undefined) {
  if (!go) return;
  // Pressed, so the pane is there: another plugin's hook can refuse a close.
  isClosed = false;
  await update($, view, (v): View => ({ ...v, want: go, turn: v.turn + 1 }));
}

const readAgain = async ($: EngineInterface) => {
  isClosed = false;
  isFresh = true;
  settingsSeen = null; // asked for by hand: what there is now counts
  // Looked at here too: a run in flight would keep the old facts on screen until it ends.
  if (paneLog && !(await transcriptOf($))) await unchecked($);
  await update($, view, (v): View => ({ ...v, turn: v.turn + 1 }));
};

// The drawing this terminal can show, and where its own choice is stored.
async function terminal($: EngineInterface) {
  const term = (await $.env.get("TERM")) ?? "";
  const program = (await $.env.get("TERM_PROGRAM")) ?? "";
  const tmux = Boolean(await $.env.get("TMUX"));
  const pictures = !tmux && [term, program].some(name => PICTURE_TERMS.includes(name));
  const first: View["mode"] = pictures ? "picture" : "chars";
  return { first, key: `drawing:${term}:${program}:${tmux ? "tmux" : ""}` };
}

async function changeMode($: EngineInterface) {
  isClosed = false;
  const next = await update($, view, (v): View => ({ ...v, mode: v.mode === "picture" ? "chars" : "picture", turn: v.turn + 1 }));
  await $.store.set((await terminal($)).key, next.mode);
}

async function newTerminal($: EngineInterface, surface: RenderSurface) {
  const { source } = await read($, view);
  const { env, path } = await script($);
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
    + `node ${quoted(path)} --show${source === "session" ? ` --session ${id}` : " --demo"}`;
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
        await close($);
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
  await update($, view, (v): View => ({ ...v, command, copied }));
}

async function press($: EngineInterface, key: string) {
  const v = await read($, view);
  const now = answered;
  const { want } = v;
  if (Object.hasOwn(VIEW_KEYS, key)) {
    const to = VIEW_KEYS[key]!;
    // Each view opens on the whole session, except Steps, which opens on one agent.
    await open($, { ...BASE, view: to, measure: want.measure, agent: to === "steps" ? want.agent : null });
  } else if (/^[1-8]$/.test(key)) await open($, now?.rows[Number(key) - 1]?.go);
  else if (key === "b") await open($, now?.back);
  else if (key === "j") await open($, now?.down);
  else if (key === "k") await open($, now?.up);
  else if (key === "t" && want.view === "flame") await open($, { ...want, measure: want.measure === "tokens" ? "time" : "tokens", part: "", at: 0 });
  else if (key === "x" && want.view === "steps" && now?.hasFailed) await open($, { ...want, only: want.only ? "" : "failed", step: 0, at: 0 });
  else if (key === "r") await readAgain($);
  else if (key === "p") await changeMode($);
  else if (key === "n") await newTerminal($, surfaceNow);
  else if (key === "c") await close($);
  else if (key === "i") await update($, view, (s): View => ({ ...s, info: !s.info }));
  else if (key === "?") await update($, view, (s): View => ({ ...s, keys: !s.keys }));
}

// Cut to `max` letters, a name keeps the number that tells it from the others, as words.cutName does.
function cutName(text: string, max: number) {
  if (text.length <= max) return text;
  if (max < 3) return "";
  const tail = / ×?\d+(, step \d+)?$/.exec(text)?.[0] ?? "";
  const head = max - 2 - tail.length;
  return head > 0 ? `${text.slice(0, head)}..${tail}` : `${text.slice(0, max - 2)}..`;
}

// A row as one line: its number, what it is, a bar and its end. Cut to the pane, but words that are never cut and don't
// fit come second, for a line of their own.
function rowText(row: PaneRow, n: number, labelWide: number, width: number): [string[], string] {
  if (!row.text && !row.end && row.bar === null) return [[`${n}) ${row.label}`], ""];
  const label = cutName(row.label, labelWide).padEnd(labelWide);
  let room = width - label.length - 4;
  const end = cutName(row.end, room - 1);
  room -= end.length + 1;
  const barOf = (hasText: boolean) => (row.bar === null || room < 8 ? 0 : Math.min(BAR, hasText ? (room + 1) >> 1 : room));
  const isUnder = row.isWhole === true && row.text.length > Math.max(0, room - barOf(true) - (barOf(true) ? 1 : 0));
  const words = isUnder ? "" : row.text;
  const bar = barOf(Boolean(words));
  const filled = bar ? Math.round((row.bar ?? 0) * bar) : 0;
  const rest = Math.max(0, room - bar - (bar ? 1 : 0));
  const text = cutName(words, rest).padEnd(rest);
  const line = [`${n}) ${label} `, text ? `${text}${bar ? " " : ""}` : "", "━".repeat(filled), "─".repeat(bar - filled), ` ${end}`];
  return [line, isUnder ? row.text : ""];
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
    forget();
    isClosed = false;
    ran.clear();
    sizeOn.clear();
    await update($, view, (v): View => ({ ...v, source, mode, want: BASE, shown: {}, turn: v.turn + 1, command: "", keys: false, info: false }));
    const { isPlaced } = await openPane($);
    if (!isPlaced) $.ui.toast("The metamorph pane can't be shown here.");
    return {};
  });

  // The next session is there only after this: it is looked for then, not at the next minute.
  on("session.end", ($, e, next) => {
    if (e.reason === "clear" || e.reason === "resume") {
      // Not the pane's one timer: a run in flight sets that anew when it ends.
      const mine = epoch;
      $.clock.after(SWITCH_MS, () => {
        if (mine !== epoch || !onScreen) return;
        wished ??= { ...onScreen, timed: true };
        return void pump($);
      });
    }
    return next(e);
  });

  on("ui.close", async ($, e, next) => {
    if (e.id === PANE) await closed($);
    return next(e);
  });

  // A character the pane has no use for would go to the chat input, and the rest
  // of the typing with it. Named keys, chords, Tab and Esc are left alone.
  on("ui.key", { component: "Pane", requestId: PANE }, ($, e, next) => {
    // Named keys are ASCII words, so anything else is typed, however long.
    if (e.key === "escape") {
      // The person leaves the pane: it must not take the keys back.
      regain?.cancel();
      regain = null;
    }
    const typed = e.key.length === 1 || e.key === "space" || /[^\x00-\x7f]/.test(e.key);
    if (!typed || e.ctrl || e.meta) return next(e);
    // Not awaited: an answer later than 50 ms lets the key through.
    const mine = epoch;
    $.clock.after(0, () => (mine === epoch ? press($, e.key) : undefined));
    return {};
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Image } = $.ui.resolve(e);
    const Raster = e.surface === "terminal" ? $.ui.resolve(e).Raster : undefined;
    surfaceNow = e.surface;
    if (e.surface === "terminal") {
      // A window made wide or narrow moves the pane beside or under the chat, and its keys then go to the chat.
      const { placement, isFocused } = e.props;
      if (seat && seat.placement !== placement && (seat.isFocused || regain)) {
        regain?.cancel();
        regain = $.clock.after(MOVED_MS, () => {
          regain = null;
          // Refused, the pane is as it was: a click or /metamorph gives it the keys.
          if (!seat?.isFocused) void openPane($).catch(() => {});
        });
      }
      seat = { placement, isFocused };
    }
    const v = await read($, view);
    const { value: cell } = await $.state.get(CELL);
    const cellWidth = cell?.width || 8;
    const cellHeight = cell?.height || 16;

    const width = e.props.bodyColumns;
    const tall = e.props.scroll.bodyRows - AROUND;
    // A square die: as wide as the pane allows, and no taller than its body.
    const wide = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, width, Math.floor((tall * cellHeight) / cellWidth)));
    // A short inline pane, under the chat in a small terminal, holds no chip.
    const compact = width < MIN_COLUMNS || tall < Math.round((MIN_COLUMNS * cellWidth) / cellHeight);
    // A line of the timeline stands behind the number of its row.
    const columns = Math.max(8, Math.min(255, v.want.view === "agents" ? wide : width - 3));
    const rows = Math.max(8, Math.min(255, Math.round((wide * cellWidth) / cellHeight)));
    const scale = Math.min(1, 768 / Math.max(columns * cellWidth, rows * cellHeight));
    const pixels = `${Math.round(columns * cellWidth * scale)}x${Math.round(rows * cellHeight * scale)}`;
    const picture = v.want.view === "agents" && !(Raster !== undefined && v.mode === "chars");

    // Only session.info: $.session.identity is the account. The log's path goes to the program; what is kept holds
    // only its file name, the session.
    // Without a path for a moment, the drawing of the last one stays.
    const log = v.source === "demo" ? "" : (await transcriptOf($)) || paneLog || "";
    const size = `${columns}x${rows}:${pixels}:${picture ? "picture" : "chars"}`;
    const wish = wishOf(v.turn, log, v.want);
    const job: Job = { turn: v.turn, source: v.source, log, want: v.want, size, columns, rows, pixels, picture };
    onScreen = job;
    const entry = v.shown[size];
    const isNewHere = !ran.has(runOf(job)) || sizeOn.get(e.surface) !== size;
    sizeOn.set(e.surface, size);
    if (entry?.wish !== wish && isNewHere && !(wished && runOf(wished) === runOf(job))) {
      // A timed question must not take the place of this one: its `same` would leave this undrawn.
      timer?.cancel();
      wished = isFresh ? { ...job, fresh: true } : job;
      // A render hook may not write state, so the program runs from a timer.
      $.clock.after(0, () => void pump($));
    }
    // While the new one is made, the old drawing of this session stays.
    const last = entry?.session === session(log) ? entry : Object.values(v.shown).findLast(s => s.session === session(log));
    const answer = last?.answer;
    answered = answer ?? null;

    // iTerm2 shows pictures only from 3.5 and in fullscreen; elsewhere, only where picture was chosen by hand.
    let hint = "";
    if (e.surface === "terminal" && v.mode === "picture" && answer?.chip) {
      if ((await $.env.get("TERM_PROGRAM")) === "iTerm.app") hint = "iTerm2 shows one only from 3.5 and in fullscreen.";
      else if ((await terminal($)).first === "chars") hint = "This terminal can't show one.";
    }

    // One standing in from another screen may hold only the drawing this one can't show.
    const drawn = answer?.chip && (Raster && answer.chip.cells !== undefined || answer.chip.png !== undefined) ? answer.chip : null;
    const chip = compact ? null : drawn;
    const isOverview = answer?.state.view === "timeline" && !answer.state.agent && !answer.state.part;
    const segments = (line: { text: string; tone: Tone }[]) => line.map(s => <Text color={COLORS[s.tone]}>{plain(s.text)}</Text>);
    const labelWide = Math.min(
      Math.floor(width * 0.4),
      Math.max(1, ...(answer?.rows ?? []).filter(r => r.text || r.end || r.bar !== null).map(r => r.label.length)),
    );
    const paneRow = (row: PaneRow, i: number) => {
      const [line, under] = rowText(row, i + 1, labelWide, width);
      return (
      <Box flexDirection="column">
        {row.head !== undefined && <Text dimColor>{plain(row.head)}</Text>}
        <Button key={`row-${row.key}`} plain label={plain(`${i + 1}) ${row.label}`)} onPress={() => open($, row.go)}>
          <Text {...(row.tone === "bad" ? { color: COLORS.bad } : {})}>{line.map(plain).join("")}</Text>
        </Button>
        {under !== "" && <Text {...(row.tone === "bad" ? { color: COLORS.bad } : {})}>{`   ${plain(under)}`}</Text>}
        {row.detail.map(text => <Text dimColor>{`   ${plain(text)}`}</Text>)}
      </Box>
      );
    };
    const control = (key: string, label: string, press: () => unknown) => <Button key={key} plain label={label} onPress={() => void press()} />;

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {TABS.map(([to, name]) => (
            <Button key={`view-${to}`} plain label={name} dimColor={v.want.view !== to} onPress={() => press($, Object.keys(VIEW_KEYS).find(k => VIEW_KEYS[k] === to)!)} />
          ))}
          {answer && <Text dimColor>{plain(answer.status)}</Text>}
        </Box>
        {answer && <Text dimColor>{plain(answer.head)}</Text>}
        {v.command !== "" && (
          <Box flexDirection="column">
            <Text>{v.copied ? "Copied. " : ""}Paste this into a terminal on this machine:</Text>
            <Text>{v.command}</Text>
          </Box>
        )}
        {!last && <Text>Drawing...</Text>}
        {last?.error !== undefined && <Text color="error">{last.error}</Text>}
        {compact && v.want.view === "agents" && <Text dimColor>A larger window shows the chip.</Text>}
        {chip && (
          <Box flexDirection="column" width={chip.columns} height={chip.rows} flexShrink={0}>
            {chip.cells !== undefined && Raster ? (
              <Raster key="chip" columns={chip.columns} rows={chip.rows} cells={chip.cells} />
            ) : (
              <Image source={{ png: chip.png! }} columns={chip.columns} rows={chip.rows} alt={plain(`Chip drawing: ${answer!.head}`)} />
            )}
            {chip.words.map((word, i) => {
              const block = word.isBold ? chip.blocks.find(b => b.key === word.key) : undefined;
              const text = <Text bold={word.isBold} color={COLORS[word.tone]} backgroundColor={DIE}>{plain(word.text)}</Text>;
              return (
                <Box position="absolute" top={word.row} left={word.col}>
                  {block ? <Button key={`block-${block.key}-${i}`} plain label={plain(block.label)} onPress={() => open($, block.go)}>{text}</Button> : text}
                </Box>
              );
            })}
          </Box>
        )}
        {chip && hint !== "" && <Text>No picture? {hint} Press p to go back.</Text>}
        {answer && (
          <Box flexDirection="column">
            {answer.back && control("back", "< Back", () => open($, answer.back))}
            <Text bold>{plain(answer.title)}</Text>
            {answer.sub !== "" && <Text dimColor>{plain(answer.sub)}</Text>}
            <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
              {answer.nums.map(num => (
                <Text><Text bold>{plain(num.value)}</Text> <Text dimColor>{plain(num.label)}</Text></Text>
              ))}
            </Box>
            {answer.state.view === "timeline" && (answer.lines ?? []).map((line, i) => {
              const row = isOverview ? answer.rows[i] : undefined;
              return row ? (
                <Button key={`row-${row.key}`} plain label={plain(`${i + 1}) ${row.label}`)} onPress={() => open($, row.go)}>
                  <Text><Text dimColor>{`${i + 1}) `}</Text>{segments(line)}</Text>
                </Button>
              ) : (
                <Text>{"   "}{segments(line)}</Text>
              );
            })}
            {!isOverview && answer.rows.map(paneRow)}
            {answer.state.view !== "timeline" && (answer.lines ?? []).map(line => <Text>{"   "}{segments(line)}</Text>)}
            {answer.more && <Text dimColor>{`${answer.more.at + 1}-${answer.more.at + answer.more.shown} of ${answer.more.total}`}</Text>}
            <Box flexDirection="row" columnGap={2}>
              {answer.up && control("up", "Previous", () => open($, answer.up))}
              {answer.down && control("down", "Next", () => open($, answer.down))}
              {v.want.view === "flame" && control("measure", v.want.measure === "tokens" ? "Show time" : "Show tokens", () => press($, "t"))}
              {answer.state.view === "steps" && answer.hasFailed && control("only", v.want.only ? "All" : "Failed", () => press($, "x"))}
            </Box>
            {answer.note !== "" && <Text dimColor>{plain(answer.note)}</Text>}
            {answer.gone !== "" && <Text>{plain(answer.gone)}</Text>}
          </Box>
        )}
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {control("again", "Read again", () => readAgain($))}
          {control("mode", v.mode === "picture" ? "Picture" : "Characters", () => changeMode($))}
          <Button key="terminal" plain label="New terminal" onPress={p => newTerminal($, p.surface)} />
          <Button key="close" plain role="dismiss" label="Close" onPress={() => close($)} />
          {control("keys", "?", () => press($, "?"))}
          {answer && answer.notices.length > 0 && control("info", `i ${answer.notices.length}`, () => press($, "i"))}
        </Box>
        {v.keys && <Text dimColor>{KEYS}</Text>}
        {(v.info || v.keys) && answer?.notices.map(notice => <Text dimColor>{plain(notice)}</Text>)}
      </Box>
    );
  });
};
