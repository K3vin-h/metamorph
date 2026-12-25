"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { main, run: entry } = require("../dist/chip/draw.js");
const { sceneOf } = require("../dist/chip/scene.js");
const fixture = require("./fixtures/overview.json");

const DRAW = require.resolve("../dist/chip/draw.js");
const ESC = "\x1b";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chip-cells-"));

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const FILE = path.join(dir, "overview.json");
fs.writeFileSync(FILE, JSON.stringify({ version: 1, agents: [] }));

function run(argv, { env = {}, tty = false, rows, columns } = {}) {
    let out = "";
    const asked = [];
    main(argv, {
        env,
        stdout: { isTTY: tty, rows, columns, write: (s) => { out += s; } },
        sceneOf: (overview, id) => (id === "gone" ? null : ({ ...sceneOf(fixture, "main"), label: id })),
        png: (s, options) => { asked.push(options); return Buffer.from("PNG"); },
    });
    return { out, asked };
}

test("draw prints the chip of the asked agent at the asked width", () => {
    const { out } = run(["--overview", FILE, "--agent", "a1", "--select", "ERRORS", "--width", "60"]);
    assert.doesNotMatch(out, /\x1b/);
    assert.match(out, /╔ ?ERRORS/);
    assert.match(out, /a1/);
    for (const line of out.slice(0, -1).split("\n")) assert.equal(line.length, 60);
    assert.ok(!/\n *\n$/.test(out), "no blank rows at the end");
});

test("draw fits the window and picks the colours of the terminal", () => {
    const short = run(["--overview", FILE], { tty: true, rows: 24, columns: 80, env: { NO_COLOR: "1" } }).out;
    assert.ok(short.split("\n").length <= 24);
    assert.match(short, /┌ ?GOAL/);
    const narrow = run(["--overview", FILE], { tty: true, rows: 24, columns: 60, env: { NO_COLOR: "1" } }).out;
    assert.ok(narrow.split("\n").length <= 24);
    assert.match(narrow, /┌ ?RESULT/);
    assert.match(run(["--overview", FILE], { tty: true }).out, /\x1b\[38;5;/);
    assert.match(run(["--overview", FILE], { tty: true, env: { COLORTERM: "truecolor" } }).out, /\x1b\[38;2;/);
    assert.doesNotMatch(run(["--overview", FILE]).out, /\x1b/);
});

test("draw writes a new picture and never over an existing file", () => {
    const target = path.join(dir, "chip.png");
    const { asked } = run(["--overview", FILE, "--picture", target, "--select", "goal"]);
    assert.equal(fs.readFileSync(target, "utf8"), "PNG");
    assert.deepEqual(asked, [{ width: 1000, height: 1000, selected: "goal" }]);
    fs.writeFileSync(target, "mine");
    assert.throws(() => run(["--overview", FILE, "--picture", target]), /already exists/);
    assert.equal(fs.readFileSync(target, "utf8"), "mine");
    const link = path.join(dir, "link.png");
    fs.symlinkSync(path.join(dir, "elsewhere.png"), link);
    assert.throws(() => run(["--overview", FILE, "--picture", link]), /already exists/);
    assert.ok(!fs.existsSync(path.join(dir, "elsewhere.png")));
});

test("draw refuses unknown agents and blocks", () => {
    assert.throws(() => run(["--overview", FILE, "--agent", "gone"]), /no such agent/);
    assert.throws(() => run(["--overview", FILE, "--select", "nope"]), /no such block/);
    assert.throws(() => run(["--overview", FILE, "--picture", "--select"]), /usage/);
    assert.throws(() => run(["--overview", FILE, "--width", "999"]), /--width/);
    const list = path.join(dir, "list.json");
    fs.writeFileSync(list, "[1]");
    assert.throws(() => run(["--overview", list]), /not an overview file/);
});

test("draw uses the real scene, and a narrow list is never cut to the window", () => {
    const real = require.resolve("./fixtures/overview.json");
    const got = spawnSync(process.execPath, [DRAW, "--overview", real, "--width", "60"], { encoding: "utf8" });
    assert.equal(got.status, 0, got.stderr);
    assert.match(got.stdout, /┌ ?GOAL/);
    const { out } = run(["--overview", FILE], { tty: true, rows: 8, columns: 30, env: { NO_COLOR: "1" } });
    assert.match(out, /RESULT/);
    assert.match(out, /no checks logged/);
});

test("bad input gives one line and exit code 1, without the file's content", () => {
    const broken = path.join(dir, "broken.json");
    fs.writeFileSync(broken, "SECRETWORD {");
    const other = path.join(dir, "other.json");
    fs.writeFileSync(other, "[1]");
    const cases = [
        [], ["--overview"], ["--overview", path.join(dir, "none.json")], ["--overview", dir], ["--overview", broken],
        ["--overview", other], ["--overview", FILE, "--width", "1000000"], ["--overview", FILE, "--width", "abc"],
        ["--overview", FILE, "--colour", "x"], ["--overview", FILE, `--${ESC}[2J`], ["--overview", FILE, "--agent", "--select"],
    ];
    for (const args of cases) {
        const got = spawnSync(process.execPath, [DRAW, ...args], { encoding: "utf8" });
        assert.equal(got.status, 1, args.join(" "));
        assert.equal(got.stdout, "");
        assert.match(got.stderr, /^[^\n\x1b]+\n$/, args.join(" "));
        assert.doesNotMatch(got.stderr, /SECRETWORD|Cannot find module/);
    }
});

test("an unexpected error says nothing of its own", () => {
    let said = "";
    const deps = { sceneOf: () => { throw new Error("SECRETWORD"); } };
    const code = entry(["--overview", FILE], deps, { write: (s) => { said += s; } });
    assert.deepEqual([code, said], [1, "could not draw this overview\n"]);
});

test("the picture's name ends in .png, and a failed write leaves no file behind", () => {
    for (const name of ["chip", "chip.txt", ".bashrc", "png"])
        assert.throws(() => run(["--overview", FILE, "--picture", path.join(dir, name)]), /\.png/, name);
    const target = path.join(dir, "half.png");
    const deps = { sceneOf: () => sceneOf(fixture, "main"), png: () => 42 };
    assert.throws(() => main(["--overview", FILE, "--picture", target], deps), /cannot write/);
    assert.ok(!fs.existsSync(target));
    const mine = path.join(dir, "mine.png");
    fs.writeFileSync(mine, "mine");
    assert.throws(() => main(["--overview", FILE, "--picture", mine], deps), /already exists/);
    assert.strictEqual(fs.readFileSync(mine, "utf8"), "mine");
});

test("a window too low for the chip and its label gets the plain list with every row", () => {
    for (const [rows, columns] of [[8, 60], [14, 60], [19, 60], [17, 80]]) {
        const { out } = run(["--overview", FILE], { tty: true, rows, columns, env: { NO_COLOR: "1" } });
        assert.doesNotMatch(out, /┌/, `${columns}x${rows}`);
        assert.match(out, /main\s+running[\s\S]*warning[\s\S]*GOAL[\s\S]*tokens in the last request[\s\S]*RESULT/);
    }
    const chip = run(["--overview", FILE], { tty: true, rows: 20, columns: 60, env: { NO_COLOR: "1" } }).out;
    assert.match(chip, /┌ ?RESULT/);
    assert.match(chip, /main, running/);
    assert.ok(chip.trimEnd().split("\n").length <= 19);
});
