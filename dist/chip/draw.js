#!/usr/bin/env node
"use strict";
// Draws the chip of one agent from an overview file: characters on the terminal,
// or a PNG into a new file.
const fs = require("fs");
const { cells, ansi, fits } = require("./cells.js");

const USAGE = "usage: draw.js --overview <file> [--agent <id>] [--select <block>] [--width N] [--picture <out.png>]";
const FLAGS = ["--overview", "--agent", "--select", "--width", "--picture"];
const MAX_FILE = 32 * 1024 * 1024;
const PICTURE = 1000; // pixels, square

// An error whose words are ours, so they are safe to print.
class Refusal extends Error {}
const refuse = (words) => {
    throw new Refusal(words);
};

function options(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 2) {
        const value = argv[i + 1];
        if (!FLAGS.includes(argv[i]) || value === undefined || value.startsWith("--")) refuse(USAGE);
        out[argv[i].slice(2)] = value;
    }
    if (!out.overview) refuse(USAGE);
    if (out.picture !== undefined && !/\.png$/i.test(out.picture)) refuse("--picture needs a name that ends in .png");
    if (out.width !== undefined && !(/^\d{1,3}$/.test(out.width) && Number(out.width) >= 1 && Number(out.width) <= 500))
        refuse("--width must be a whole number from 1 to 500");
    return out;
}

// The parser's own message would quote the file, so none of it is passed on.
function load(file) {
    let overview;
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_FILE) refuse("cannot read the overview file");
        overview = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        refuse("cannot read the overview file");
    }
    if (!overview || !Array.isArray(overview.agents)) refuse("not an overview file");
    return overview;
}

// SSH drops COLORTERM, but these two name themselves in TERM.
function colors(env, stdout) {
    if (env.NO_COLOR || !stdout.isTTY) return "none";
    return /truecolor|24bit/i.test(env.COLORTERM || "") || /^xterm-(ghostty|kitty)$/.test(env.TERM || "") ? "truecolor" : "256";
}

function show(scene, selected, asked, env, stdout) {
    const columns = Number(asked || stdout.columns || 80);
    // The whole chip stays on screen; a key below it is left out when it would scroll it away.
    // A plain list may scroll, so it gets every row it wants.
    const rows = stdout.isTTY && stdout.rows && columns >= 40 ? Math.max(1, stdout.rows - 1) : 64;
    // Too low for the chip and the row under it: the list, with every row it wants.
    const plain = !fits(columns, rows);
    const grid = cells(scene, { columns, rows: plain ? 64 : rows, selected, plain });
    while (grid.length > 1 && grid[grid.length - 1].every((c) => c.ch === " " && c.bg === null)) grid.pop();
    stdout.write(`${ansi(grid, { color: colors(env, stdout) })}\n`);
}

// sceneOf and png are loaded only when needed, so bad input is refused without them.
function main(argv, { env = process.env, stdout = process.stdout, sceneOf, png } = {}) {
    const asked = options(argv);
    const overview = load(asked.overview);
    const scene = (sceneOf || require("./scene.js").sceneOf)(overview, asked.agent || "main");
    if (!scene) refuse("no such agent");
    let selected = null;
    if (asked.select !== undefined) {
        const block = scene.blocks.find((b) => String(b.id).toLowerCase() === asked.select.toLowerCase());
        if (!block) refuse("no such block");
        selected = block.id;
    }
    if (asked.picture === undefined) return show(scene, selected, asked.width, env, stdout);
    const bytes = (png || require("./picture.js").png)(scene, { width: PICTURE, height: PICTURE, selected });
    write(asked.picture, bytes);
}

// Never over a file or through a link, and a write that fails takes the new file away again.
function write(file, bytes) {
    let handle;
    try {
        handle = fs.openSync(file, "wx");
    } catch (err) {
        refuse(err.code === "EEXIST" ? "the picture file already exists" : "cannot write the picture file");
    }
    try {
        fs.writeFileSync(handle, bytes);
    } catch {
        fs.rmSync(file, { force: true });
        refuse("cannot write the picture file");
    } finally {
        fs.closeSync(handle);
    }
}

// One line for the person and the exit code; an unexpected error's own words may quote data.
function run(argv, deps, stderr = process.stderr) {
    try {
        main(argv, deps);
        return 0;
    } catch (err) {
        stderr.write(`${err instanceof Refusal ? err.message : "could not draw this overview"}\n`);
        return 1;
    }
}

if (require.main === module) process.exitCode = run(process.argv.slice(2));

module.exports = { main, run, show };
