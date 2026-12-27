#!/usr/bin/env node
"use strict";
// The pane's program: one view of the running session's facts, or of the made-up session, for the pane (--json) or
// for a terminal of its own (--show). Only metamorph's own words leave it: a failure is a reason code or that code's
// fixed sentence, never an error's text. Nothing is stored but the deny and ask rules, as before.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const factsFile = require("../trace/facts.js");
const { NO_SETTINGS, UUID } = require("../trace/factsCheck.js");
const { findSession } = require("../trace/findSession.js");
const { configRoot, saveLiveRules } = require("../trace/limits.js");
const { resolvePluginRoot, resolveDataRoot, missingSettingsNote } = require("../runtime.js");
const { answerOf, BASE, VIEWS } = require("./scene.js");
const { png } = require("./picture.js");
const { chipCells, packed } = require("./cells.js");
const words = require("./words.js");

const USAGE = "usage: session.js --json (--log <file> | --demo) --view agents|flame|timeline|steps --columns N --rows M "
    + "--pixels WxH [--agent id] [--part key] [--step N] [--measure tokens] [--only failed] [--at N] [--picture] [--keep] "
    + "[--fresh | --have R] | --show (--session <id> | --log <file> | --demo)";
const HEAD = "This session: facts only, no text from the log";
const MADE_UP = "Made-up data";
const SLOW = "Working out the facts of this session took too long.";
// The pane stops waiting 10 s after this (hooks/register.tsx).
const LIMIT_MS = 20000;
const STDIN_MOST = 52 * 1024 * 1024; // a kept snapshot of 50 MB, and the rules
const FLAGS = ["--demo", "--picture", "--keep", "--fresh"];
const VALUES = {
    "--log": (v) => path.isAbsolute(v),
    "--session": (v) => /^[0-9a-f][0-9a-f-]{7,35}$/i.test(v),
    "--view": (v) => VIEWS.includes(v),
    "--columns": (v) => /^\d{1,3}$/.test(v) && v >= 8 && v <= 255,
    "--rows": (v) => /^\d{1,3}$/.test(v) && v >= 8 && v <= 255,
    "--pixels": (v) => /^\d{2,4}x\d{2,4}$/.test(v) && v.split("x").every((n) => n >= 8 && n <= 1024),
    "--agent": (v) => /^(main|agent-\d{1,6})$/.test(v),
    "--part": (v) => /^[A-Za-z0-9:@ /-]{1,200}$/.test(v),
    "--step": (v) => /^\d{1,6}$/.test(v),
    "--measure": (v) => v === "tokens",
    "--only": (v) => v === "failed",
    "--at": (v) => /^\d{1,6}$/.test(v),
    "--have": (v) => /^\d{1,16}$/.test(v),
};

function options(argv) {
    const [mode, ...rest] = argv;
    const given = {};
    for (let i = 0; i < rest.length; i++) {
        const name = rest[i];
        if (FLAGS.includes(name))
            given[name.slice(2)] = true;
        else if (Object.hasOwn(VALUES, name) && rest[i + 1] !== undefined && VALUES[name](rest[i + 1]))
            given[name.slice(2)] = rest[++i];
        else
            throw new Error(USAGE);
    }
    const sources = ["log", "session", "demo"].filter((k) => given[k] !== undefined);
    const isJson = mode === "--json";
    const isWhole = isJson
        ? given.session === undefined && ["view", "columns", "rows", "pixels"].every((k) => given[k] !== undefined)
            && !(given.fresh && given.have !== undefined)
        : mode === "--show" && Object.keys(given).length === 1;
    if (!isWhole || sources.length !== 1)
        throw new Error(USAGE);
    return { ...given, isJson };
}

function readStdin() {
    const chunks = [];
    let size = 0;
    const chunk = Buffer.alloc(64 * 1024);
    for (let n; (n = fs.readSync(0, chunk, 0, chunk.length, null)) > 0;) {
        size += n;
        if (size > STDIN_MOST)
            return "";
        chunks.splice(chunks.length, 0, Buffer.from(chunk.subarray(0, n)));
    }
    return Buffer.concat(chunks).toString("utf8");
}

const policyOf = (policy) => parseInt(crypto.createHash("sha256").update(String(policy)).digest("hex").slice(0, 12), 16);

// A kept snapshot travels as text, both ways (gzip, then base64), so that it stays under one run's output limit.
const HELD_MOST = 50 * 1024 * 1024; // unpacked
function pack(held) {
    const text = JSON.stringify(held);
    return Buffer.byteLength(text) > HELD_MOST ? null : zlib.gzipSync(text).toString("base64");
}

// What can't be unpacked is a snapshot of no shape: it is thrown away, and what was open is said to be gone.
function unpack(text) {
    if (text === null || text === undefined)
        return null;
    // An object with a length would be read as that many bytes, which no time limit can stop.
    if (typeof text !== "string")
        return {};
    try {
        return JSON.parse(zlib.gunzipSync(Buffer.from(text, "base64"), { maxOutputLength: HELD_MOST })) ?? {};
    }
    catch {
        return {};
    }
}

// stdin is not trusted: a kept snapshot of another shape is no snapshot.
const isHeld = (h) => Boolean(h && typeof h === "object" && Number.isSafeInteger(h.revision) && Number.isSafeInteger(h.policy)
    && Array.isArray(h.overview?.agents) && Array.isArray(h.flame?.agents) && Array.isArray(h.traces));

// A kept snapshot of another log never reaches the reader, which would take one of the same rules as it is.
function isOfLog(held, file) {
    const name = path.basename(file, ".jsonl");
    return isHeld(held) && held.overview.session?.id === (UUID.test(name) ? name : "session");
}

// The rules of the running session and the kept snapshot, which the pane sends on stdin. The rules are also kept
// (deny and ask only) where loadLimits reads them, so that New terminal and `trace` follow them too.
function piped(stdin, dataRoot, log) {
    let sent;
    try {
        sent = JSON.parse(stdin()) ?? {};
        saveLiveRules(dataRoot, path.basename(log, ".jsonl"), sent.live ?? undefined);
    }
    catch {
        // Not saved, or none came: what did come still applies, and without any the session counts as unknown.
    }
    return { live: sent?.live ?? undefined, held: unpack(sent?.held) };
}

// The running session: its log and the folders the program reads.
function session(given) {
    let pluginRoot;
    let dataRoot;
    try {
        pluginRoot = resolvePluginRoot();
        dataRoot = resolveDataRoot(pluginRoot);
    }
    catch {
        throw new factsFile.FactsError("settings");
    }
    const projects = path.join(configRoot(), "projects");
    try {
        return { file: findSession(given.log ?? given.session, projects), projects, options: { dataRoot, pluginRoot } };
    }
    catch {
        throw new factsFile.FactsError("no-log");
    }
}

// The made-up session. It reads no log and no settings.
function demo() {
    const made = require("./demo.json");
    return { ...made.snapshot, names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) },
        policy: "", ticking: false };
}

// Every part again, right before it is drawn: the same revision, one trace per agent, and only allowed values.
function checked(facts, snapshot) {
    const { revision, overview, flame, traces, names } = snapshot;
    if (!Array.isArray(traces) || traces.length !== overview.agents.length
        || traces.some((trace, i) => trace.agent !== overview.agents[i].id)
        || [overview, flame, ...traces].some((part) => part.revision !== revision))
        throw new facts.FactsError("failed");
    for (const part of [overview, flame, ...traces])
        facts.checkFacts(part, names);
    return snapshot;
}

// What was open, found again in the new snapshot. `held` is only the old side of this: none of its text is shown.
function carried(state, held, snapshot) {
    const nothing = { ...BASE, view: state.view, measure: state.measure, only: state.only };
    const isGone = state.agent !== null || state.part !== "" || state.step !== 0;
    if (!isHeld(held) || held.policy !== policyOf(snapshot.policy) || held.overview.session?.id !== snapshot.overview.session.id)
        return { state: nothing, isGone };
    const traceOf = (side, id) => side.traces.find((t) => t.agent === (id || "main")) || null;
    const fresh = { overview: snapshot.overview, flame: snapshot.flame, trace: null };
    try {
        const old = { overview: held.overview, flame: held.flame, trace: traceOf(held, state.agent) };
        // The agent first: which trace holds the open step depends on its number now.
        const { agent } = words.carry({ ...state, step: 0 }, old, fresh).state;
        return words.carry(state, old, { ...fresh, trace: traceOf(snapshot, agent) });
    }
    catch {
        return { state: nothing, isGone };
    }
}

// Which config.jsonc there is to read: 0 the data folder's, 1 the plugin's copy, 2 none. Each run is a new process, so
// the pane keeps this: settings that were there and are gone would take their exclusions with them.
function settingsRank({ dataRoot, pluginRoot }) {
    const at = [dataRoot, pluginRoot].findIndex((root) => {
        try {
            return fs.statSync(path.join(root, "config.jsonc"), { throwIfNoEntry: false }) !== undefined;
        }
        catch {
            return true; // there, but not to be read: the settings are refused where they are loaded
        }
    });
    return at < 0 ? 2 : at;
}

async function answer(given, facts, stdin) {
    const state = {
        ...BASE, view: given.view, agent: given.agent ?? null, part: given.part ?? "", step: Number(given.step ?? 0),
        measure: given.measure ?? "time", only: given.only ?? "", at: Number(given.at ?? 0),
    };
    const columns = Number(given.columns);
    const rows = Number(given.rows);
    let snapshot;
    let held = null;
    let extra = [];
    let settings;
    if (given.demo)
        snapshot = demo();
    else {
        const { file, projects, options: folders } = session(given);
        const sent = piped(stdin, folders.dataRoot, file);
        held = sent.held;
        // `have: 0` is equal to nothing: it asks for a reading with a revision counted from the files.
        const kept = given.fresh ? { have: 0 } : given.have !== undefined ? { have: Number(given.have) }
            : isOfLog(held, file) ? { held } : { have: 0 };
        const before = settingsRank(folders);
        snapshot = await facts.buildSnapshot(file, projects, { ...folders, live: sent.live, isCurrent: true, ...kept });
        settings = settingsRank(folders);
        // Gone while it was read: the reading ran without them, and a first answer has no memory to be held against.
        if (settings > before)
            return { reason: "settings" };
        if (snapshot.same) {
            const allowed = facts.stillAllowed(snapshot);
            return allowed === "same" ? { revision: snapshot.revision, same: true, settings } : { reason: allowed };
        }
        checked(facts, snapshot);
        if (missingSettingsNote(folders.pluginRoot, folders.dataRoot))
            extra = [NO_SETTINGS];
    }
    const moved = held && held.revision !== snapshot.revision ? carried(state, held, snapshot) : { state, isGone: false };
    // The kept snapshot is also the reading before this one.
    const before = isHeld(held) && held.overview.session?.id === snapshot.overview.session.id ? held.overview : null;
    const made = answerOf(snapshot, moved.state, { columns, rows }, before);
    if (moved.isGone)
        made.gone = words.GONE;
    made.head = given.demo ? MADE_UP : HEAD;
    if (settings !== undefined)
        made.settings = settings;
    made.notices = [...extra, ...made.notices];
    if (made.chip) {
        const { places, selected, ...chip } = made.chip;
        const [width, height] = given.pixels.split("x").map(Number);
        const drawn = { columns, rows, places, selected };
        made.chip = { ...chip, ...(given.picture ? { png: png(drawn, { width, height }).toString("base64") }
            : { cells: packed(chipCells(drawn)) }) };
    }
    // The pane has the kept one already when it was used: the reader then gives back its own parts.
    const isNew = given.keep && !given.demo && snapshot.overview !== held?.overview;
    made.held = isNew ? pack({ revision: snapshot.revision, policy: policyOf(snapshot.policy), overview: snapshot.overview,
        flame: snapshot.flame, traces: snapshot.traces }) : null;
    // Last, right before it is printed, also for a kept snapshot.
    if (!given.demo) {
        const allowed = facts.stillAllowed(snapshot);
        if (allowed !== "same")
            return { reason: allowed };
    }
    return made;
}

// What New terminal reads with: the same checks, and one set of numbers as long as the same things may be shown.
function source(given, facts) {
    if (given.demo)
        return { head: MADE_UP, build: async () => demo(), check: () => "same" };
    const { file, projects, options: folders } = session(given);
    let numbers = facts.newNumbers?.();
    let numbered = null; // the last snapshot that used them
    // Numbers kept over an exclusion would leave gaps that tell how many files a hidden agent used.
    const isDropped = () => {
        if (!numbered || facts.stillAllowed(numbered) === "same")
            return false;
        numbers = facts.newNumbers?.();
        numbered = null;
        return true;
    };
    // What is kept of the logs goes whenever the terminal takes the facts away.
    const forget = () => {
        if (numbers)
            numbers.logs = new Map();
    };
    // As `trace` does: a config that was in use and is gone would take its exclusions with it.
    const settings = require("../trace/cli.js").followedPrivacy(folders.dataRoot, folders.pluginRoot, configRoot());
    const isOff = () => {
        try {
            settings();
            return false;
        }
        catch {
            forget();
            return true;
        }
    };
    const guard = () => {
        if (isOff())
            throw new facts.FactsError("settings");
    };
    return {
        head: HEAD,
        build: async ({ have }) => {
            guard();
            isDropped();
            let snapshot;
            let used; // copies: a build that then fails must not use up a number
            // Again when the limits changed while it was read.
            do {
                used = numbers && { agents: new Map(numbers.agents), files: new Map(numbers.files), logs: numbers.logs };
                forget(); // back only when this build is good
                snapshot = await facts.buildSnapshot(file, projects, { ...folders, numbers: used, have });
            } while (isDropped());
            guard();
            if (!snapshot.same) {
                checked(facts, snapshot);
                numbered = snapshot;
            }
            numbers = used;
            return snapshot;
        },
        check: (snapshot) => {
            const said = isOff() ? "settings" : facts.stillAllowed(snapshot);
            if (said !== "same")
                forget();
            return said;
        },
    };
}

async function main(argv, { facts = factsFile, stdin = readStdin, stdout = process.stdout, env = process.env,
    limit = LIMIT_MS, terminal } = {}) {
    const given = options(argv);
    let timer;
    try {
        if (!given.isJson) {
            const run = terminal ?? require("./terminal.js").runTerminal;
            return await run({ ...source(given, facts), stdin: process.stdin, stdout, env });
        }
        const late = new Promise((_, reject) => timer = setTimeout(() => reject(new factsFile.FactsError("slow")), limit));
        stdout.write(JSON.stringify(await Promise.race([answer(given, facts, stdin), late])));
    }
    catch (err) {
        const reason = err instanceof factsFile.FactsError ? err.reason : "failed";
        const sentence = reason === "slow" ? SLOW : new factsFile.FactsError(reason).message;
        stdout.write(given.isJson ? JSON.stringify({ reason }) : `${sentence}\n`);
    }
    finally {
        clearTimeout(timer);
    }
}

if (require.main === module) {
    // A closed output is not an error to report.
    process.stdout.on("error", () => {});
    // The exit ends a read that the time limit gave up on.
    // Exit only once the output is written: a pipe can still hold it (macOS).
    main(process.argv.slice(2)).then((code) => process.stdout.write("", () => process.exit(code || 0)), () => {
        process.stderr.write(`${USAGE}\n`);
        process.exit(1);
    });
}

module.exports = { main };
