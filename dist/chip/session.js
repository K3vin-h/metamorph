#!/usr/bin/env node
"use strict";
// The pane's program for the running session: its facts only, drawn for the pane (--json) or a terminal (--show).
// Only metamorph's own words leave it: a failure is a reason code or that code's fixed sentence, never an error's text.
const fs = require("fs");
const path = require("path");
const { buildFacts, checkFacts, FactsError } = require("../trace/facts.js");
const { NO_SETTINGS } = require("../trace/factsCheck.js");
const { findSession } = require("../trace/findSession.js");
const { configRoot, saveLiveRules } = require("../trace/limits.js");
const { resolvePluginRoot, resolveDataRoot, missingSettingsNote } = require("../runtime.js");
const { sceneOf } = require("./scene.js");
const { png, paint, place, PALETTE } = require("./picture.js");
const { show } = require("./draw.js");

const USAGE = "usage: session.js --json --log <file> --columns N --rows M --pixels WxH | --show --session <id> | --show --log <file>";
const TITLE = "This session: facts only, no text from the log";
const SLOW = "Working out the facts of this session took too long.";
// The pane stops waiting 10 s after this (hooks/register.tsx).
const LIMIT_MS = 20000;

// The rules of the running session, which the pane sends on stdin. They are also kept (deny and ask rules only) where
// loadLimits reads them, so that New terminal and `trace` follow them too.
function liveRules(dataRoot, log) {
    let live;
    try {
        live = JSON.parse(fs.readFileSync(0, "utf8")) ?? undefined;
        saveLiveRules(dataRoot, path.basename(log, ".jsonl"), live);
    }
    catch {
        // Not saved, or none came: what did come still applies, and without any the session counts as unknown.
    }
    return live;
}

async function read(log, session, piped) {
    let pluginRoot;
    let dataRoot;
    try {
        pluginRoot = resolvePluginRoot();
        dataRoot = resolveDataRoot(pluginRoot);
    }
    catch {
        throw new FactsError("settings");
    }
    const projects = path.join(configRoot(), "projects");
    let file;
    try {
        file = findSession(log ?? session, projects);
    }
    catch {
        throw new FactsError("no-log");
    }
    const running = piped ? { live: liveRules(dataRoot, file), isCurrent: true } : {};
    const overview = await buildFacts(file, projects, { dataRoot, pluginRoot, ...running });
    if (missingSettingsNote(pluginRoot, dataRoot))
        overview.notices.unshift(NO_SETTINGS);
    return overview;
}

function whole(value, max) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 8 || n > max)
        throw new Error(USAGE);
    return n;
}

function options(argv) {
    const [mode, ...rest] = argv;
    const given = {};
    const names = mode === "--json" ? ["--log", "--columns", "--rows", "--pixels"] : ["--log", "--session"];
    for (let i = 0; i < rest.length; i += 2) {
        if (!names.includes(rest[i]) || rest[i + 1] === undefined)
            throw new Error(USAGE);
        given[rest[i].slice(2)] = rest[i + 1];
    }
    const { log, session } = given;
    if ((log === undefined) === (session === undefined) || (log !== undefined && !path.isAbsolute(log))
        || (session !== undefined && !/^[0-9a-f][0-9a-f-]{7,35}$/i.test(session)))
        throw new Error(USAGE);
    if (mode === "--show")
        return { log, session };
    if (mode !== "--json")
        throw new Error(USAGE);
    const [width, height] = String(given.pixels).split("x").map((v) => whole(v, 1024));
    return { json: true, log, columns: whole(given.columns, 255), rows: whole(given.rows, 255), width, height };
}

// Raster cells: two pixels a cell, upper and lower, as [code point, foreground, background].
function packed(scene, columns, rows, selected) {
    const px = paint(scene, columns, rows * 2, selected);
    // 0x01000000 is the terminal's own colour.
    const color = (i) => i === 0 ? 0x01000000 : (PALETTE[i][0] << 16) | (PALETTE[i][1] << 8) | PALETTE[i][2];
    const out = Buffer.alloc(columns * rows * 12);
    for (let i = 0; i < columns * rows; i++) {
        const x = i % columns;
        const y = Math.floor(i / columns);
        const up = px[2 * y * columns + x];
        const down = px[(2 * y + 1) * columns + x];
        const [code, fg, bg] = up ? [0x2580, up, down] : down ? [0x2584, down, 0] : [0x20, 0, 0];
        out.writeUInt32LE(code, i * 12);
        out.writeUInt32LE(color(fg), i * 12 + 4);
        out.writeUInt32LE(color(bg), i * 12 + 8);
    }
    return out.toString("base64");
}

// Every block's selection comes from this one read, so the pane's picks show the same moment.
function drawings(overview, { columns, rows, width, height }) {
    const scene = sceneOf(overview, "main");
    return {
        frames: Object.fromEntries(scene.blocks.map(({ id }) => [id, {
            png: png(scene, { width, height, selected: id }).toString("base64"),
            cells: packed(scene, columns, rows, id),
        }])),
        labels: scene.blocks.map(({ id, name, value, sentence, at }) => {
            const [col, top] = place(at, columns, rows * 2);
            const [x, y] = place(at, width, height);
            return { id, name, number: value, sentence: sentence === value ? "" : sentence, col, row: Math.ceil(top / 2),
                picture: { col: Math.round((x * columns) / width), row: Math.ceil((y * rows) / height) } };
        }),
        status: scene.status,
        notices: overview.notices,
    };
}

async function main(argv, { read: build = read, limit = LIMIT_MS, stdout = process.stdout, env = process.env } = {}) {
    const asked = options(argv);
    if (!asked.json)
        stdout.write(`${TITLE}\n`);
    let timer;
    try {
        const late = new Promise((_, reject) => timer = setTimeout(() => reject(new FactsError("slow")), limit));
        const overview = checkFacts(await Promise.race([build(asked.log, asked.session, asked.json === true), late]));
        if (asked.json)
            return void stdout.write(JSON.stringify(drawings(overview, asked)));
        // The notices go under the chip, which is drawn low enough to leave them on screen.
        const screen = { isTTY: stdout.isTTY, columns: stdout.columns, write: (chunk) => stdout.write(chunk),
            rows: stdout.rows && Math.max(1, stdout.rows - 1 - overview.notices.length) };
        show(sceneOf(overview, "main"), null, undefined, env, screen);
        stdout.write(overview.notices.map((n) => `${n}\n`).join(""));
    }
    catch (err) {
        const reason = err instanceof FactsError ? err.reason : "failed";
        const words = reason === "slow" ? SLOW : new FactsError(reason).message;
        stdout.write(asked.json ? JSON.stringify({ reason }) : `${words}\n`);
    }
    finally {
        clearTimeout(timer);
    }
}

if (require.main === module) {
    // The exit ends a read that the time limit gave up on.
    // Exit only once the output is written: a pipe can still hold it (macOS).
    main(process.argv.slice(2)).then(() => process.stdout.write("", () => process.exit(0)), () => {
        process.stderr.write(`${USAGE}\n`);
        process.exit(1);
    });
}

module.exports = { main };
