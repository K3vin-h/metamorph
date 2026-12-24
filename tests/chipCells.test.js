"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { cells, ansi } = require("../dist/chip/cells.js");
const { main, run: entry } = require("../dist/chip/draw.js");
const { sceneOf } = require("../dist/chip/scene.js");
const overview = require("./fixtures/overview.json");
const { SAMPLES } = require("./_overviewSamples.js");

const DRAW = require.resolve("../dist/chip/draw.js");
const WIDTHS = [40, 60, 80, 120];
const ESC = "\x1b";

const mark = (x, y, w, h, tone = "line", broken = false) => ({ x, y, w, h, tone, broken });
const block = (id, at, number, sentence, marks = [], value = String(number)) =>
    ({ id, name: id.toUpperCase(), at, number, value: number === null ? "unknown" : value, sentence, marks, perMark: 1 });
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

// Made-up data in the shape of the plan.
function scene(over = {}) {
    return {
        id: "main", label: "main", status: "running", access: "open", note: null, warnings: 3,
        blocks: [
            block("goal", [0, 0, 63, 16], 12, "Add rate limiting to the sample API.", many(12, (i) => mark(i * 8, 0, 6, 100))),
            block("context", [0, 19, 31, 46], 18000, "18000 tokens in the last request.", [mark(0, 0, 80, 10), mark(0, 20, 60, 10, "bright")]),
            block("skills", [66, 0, 34, 30], 2, "planner, test", [mark(0, 0, 100, 20), mark(0, 50, 100, 20)]),
            block("tools", [34, 19, 29, 46], 23, "Bash 14, Agent 9", [mark(0, 90, 20, 8), mark(40, 90, 20, 8, "failed", true)]),
            block("files", [66, 33, 34, 32], 6, "2 were edited; the list may be incomplete.", many(6, (i) => mark(0, i * 16, 70, 8, i < 2 ? "bright" : "line"))),
            block("errors", [0, 68, 39, 32], 3, "2 in Bash, 1 in Edit", many(3, (i) => mark(0, i * 33, 100, 20, "failed", true))),
            block("result", [42, 68, 58, 32], 14, "14 of 14 checks passed.", many(14, (i) => mark(i * 7, 40, 5, 60, "bright"))),
        ],
        ...over,
    };
}

const draw = (columns, extra = {}, data = scene()) => cells(data, { columns, rows: 60, ...extra });
const text = (grid) => ansi(grid, { color: "none" });

// Columns a terminal gives these test strings: the wide ones used here take two.
const widthOf = (line) => [...line].reduce((n, ch) => n + (/[\p{Emoji_Presentation}\u3040-\u30ff\u4e00-\u9fff\uff00-\uff60]/u.test(ch) ? 2 : 1), 0);

// The box of a block: found from its title, then followed to its four corners.
function box(lines, name) {
    const rows = lines.map((l) => [...l]);
    for (let y = 0; y < rows.length; y++) {
        const found = new RegExp(`[┌╔][─═ ]?${name}(?![A-Z])`).exec(lines[y]);
        if (!found) continue;
        const x = [...lines[y].slice(0, found.index)].length;
        const double = rows[y][x] === "╔";
        const right = rows[y].indexOf(double ? "╗" : "┐", x);
        let bottom = y + 1;
        while (rows[bottom] && rows[bottom][x] === (double ? "║" : "│")) {
            assert.equal(rows[bottom][right], double ? "║" : "│", `${name}: right edge broken in row ${bottom}`);
            bottom += 1;
        }
        assert.equal(rows[bottom][x], double ? "╚" : "└", `${name}: no bottom left corner`);
        assert.equal(rows[bottom][right], double ? "╝" : "┘", `${name}: no bottom right corner`);
        const inside = rows.slice(y, bottom + 1).map((r) => r.slice(x, right + 1).join(""));
        return { double, all: inside.join("\n"), body: inside.slice(1, -1).map((r) => r.slice(1, -1)).join("\n") };
    }
    return assert.fail(`no box for ${name}`);
}

test("the chip has a closed box with name, number and marks for every block", () => {
    for (const columns of WIDTHS) {
        const lines = text(draw(columns)).split("\n");
        for (const b of scene().blocks) {
            const found = box(lines, b.name);
            const shown = b.number >= 10000 ? `${b.number / 1000}k` : b.value;
            assert.ok(found.all.includes(shown), `${b.name} number at ${columns}`);
            assert.match(found.body, /[▂▄▆█x]/, `${b.name} marks at ${columns}`);
            assert.equal(found.double, false);
        }
    }
});

test("failed marks are crosses and passing marks are not", () => {
    for (const columns of WIDTHS) {
        const lines = text(draw(columns)).split("\n");
        assert.match(box(lines, "ERRORS").body, /─x─/);
        assert.match(box(lines, "TOOLS").body, /x/);
        assert.doesNotMatch(box(lines, "RESULT").body, /x/);
    }
});

test("a block with more marks looks busier", () => {
    const busy = scene();
    busy.blocks[1].marks = many(60, (i) => mark(0, (i * 100) / 60, 100, 1));
    const quiet = scene();
    quiet.blocks[1].marks = [mark(0, 0, 100, 1)];
    const count = (s) => (box(text(draw(40, {}, s)).split("\n"), "CONTEXT").body.match(/[▂▄▆█]/g) || []).length;
    assert.ok(count(busy) > 5 * count(quiet));
    assert.match(box(text(draw(40, {}, busy)).split("\n"), "CONTEXT").body, /▆/);
});

test("the selected block has a double edge, also without colour, and the key points at it", () => {
    for (const columns of WIDTHS) {
        const lines = text(draw(columns, { selected: "tools" })).split("\n");
        assert.equal(box(lines, "TOOLS").double, true);
        assert.equal(box(lines, "FILES").double, false);
        assert.ok(lines.some((l) => />[x ] TOOLS 23/.test(l)), `key at ${columns}`);
    }
});

test("the key stands beside the chip from 72 columns and below it under that", () => {
    const beside = text(draw(80)).split("\n");
    const below = text(draw(60)).split("\n");
    assert.match(beside.slice(0, 3).join("\n"), /▌ +main/);
    assert.match(below.slice(31).join("\n"), /main[\s\S]*rate limiting/);
    assert.match(beside.join("\n"), /x ERRORS 3/);
    assert.match(beside.join("\n"), /! 3 warnings/);
});

test("every row is exactly as wide as asked, also with wide characters and emoji", () => {
    const odd = scene({ label: "調査する担当者".repeat(20), status: "🚀".repeat(90) });
    odd.blocks[0].sentence = "テスト 🚀 e\u0301 \u{1f468}\u200d\u{1f469} ".repeat(30);
    odd.blocks[1].value = "漢字漢字漢字漢字漢字漢字";
    odd.blocks[1].number = null;
    for (const columns of [1, 2, 7, 24, 39, 40, 41, 55, 60, 71, 72, 80, 99, 120, 200]) {
        const grid = cells(odd, { columns, rows: 40, selected: "goal" });
        assert.equal(grid.length, 40);
        for (const row of grid) assert.equal(row.length, columns);
        for (const line of text(grid).split("\n")) assert.equal(widthOf(line), columns, `${columns}: ${line}`);
    }
});

test("no control, direction or escape character from the data reaches the output", () => {
    const hostile = `a${ESC}[31mred${ESC}]0;title\x07\u009b2J\u202egnp\u2066\u200b\r\n\tb\ud800`;
    const bad = scene({ label: hostile, status: hostile, access: hostile, note: hostile, warnings: hostile });
    for (const b of bad.blocks) Object.assign(b, { name: hostile, value: hostile, sentence: hostile });
    for (const columns of [30, 40, 80]) {
        const out = text(draw(columns, {}, bad));
        assert.doesNotMatch(out.replace(/\n/g, ""), /[\p{C}\u2028\u2029]/u);
        assert.match(out, /red/);
    }
});

test("broken input never throws and a missing number reads unknown", () => {
    for (const data of [null, {}, { blocks: "no" }, { blocks: [null, {}, { id: "x", at: [1], marks: [null] }] }]) {
        assert.equal(cells(data, { columns: 40, rows: 20 }).length, 20);
    }
    assert.equal(cells(scene(), { columns: NaN, rows: -5 }).length, 1);
    assert.equal(cells(scene(), { columns: 1e9, rows: 2 })[0].length, 500);
    const none = scene();
    none.blocks = none.blocks.map((b) => ({ ...b, number: null, value: undefined, marks: [] }));
    const lines = text(draw(40, {}, none)).split("\n");
    for (const b of none.blocks) assert.match(box(lines, b.name).all, /unknown/);
});

test("a closed agent shows its words and no number", () => {
    const closed = scene({ note: "Blocked by your permission rules", access: "denied", warnings: 0 });
    closed.blocks = closed.blocks.map((b) => ({ ...b, number: null, value: "unknown", sentence: "", marks: [] }));
    for (const columns of [30, ...WIDTHS]) {
        const out = text(draw(columns, {}, closed));
        assert.match(out.replace(/\s+/g, " "), /Blocked by your/);
        assert.doesNotMatch(out, /unknown/);
    }
    // The words cross no edge: every box is still closed.
    for (const columns of WIDTHS) {
        const lines = text(draw(columns, {}, closed)).split("\n");
        for (const b of closed.blocks) box(lines, b.name);
    }
});

test("outside the die the text keeps the terminal's own colour, so a white one can show it", () => {
    for (const [columns, rows] of [[30, 40], [60, 60], [80, 30]]) {
        for (const cell of cells(scene(), { columns, rows, selected: "goal" }).flat()) {
            if (cell.bg !== null || cell.fg === null || /[▗▄▖▝▀▘▐▌]/.test(cell.ch)) continue;
            assert.equal(cell.fg, 0xff5c48, `${columns}: ${cell.ch}`);
        }
    }
});

test("wide characters of every script are counted, and flags and skin tones leave no doubt", () => {
    for (const code of [0x1100, 0x115e, 0x18d00, 0x1aff0]) {
        const data = scene({ label: String.fromCodePoint(code).repeat(40) });
        const row = cells(data, { columns: 30, rows: 30 })[0];
        assert.equal(row.filter((c) => c.ch === "").length, 14, code.toString(16));
    }
    const out = text(draw(30, {}, scene({ label: "a\u{1f1ec}\u{1f1e7}b\u{1f3fd}c" })));
    assert.match(out, /^abc /);
});

test("a short window keeps the label, status and warnings under the chip", () => {
    for (const [columns, rows] of [[40, 23], [60, 23]]) {
        const out = text(draw(columns, { rows }));
        assert.match(out, /┌ ?GOAL/);
        assert.match(out, /main[\s\S]*running[\s\S]*! 3 warnings/);
    }
});

test("what a mark stands for is never cut off", () => {
    const data = scene();
    data.blocks[1] = { ...data.blocks[1], perMark: 16670000, sentence: "a long sentence about tokens ".repeat(8) };
    for (const columns of [30, 60, 80]) assert.match(text(cells(data, { columns, rows: 60 })), /\(1 mark = 16\.7M\)/);
});

test("an unexpected error says nothing of its own", () => {
    let said = "";
    const deps = { sceneOf: () => { throw new Error("SECRETWORD"); } };
    const code = entry(["--overview", FILE], deps, { write: (s) => { said += s; } });
    assert.deepEqual([code, said], [1, "could not draw this overview\n"]);
});

test("long numbers are shortened to fit their box, never cut", () => {
    const big = scene();
    big.blocks[3] = block("tools", [34, 19, 29, 46], 1234567890, "many", [], "1,234,567,890");
    assert.match(box(text(draw(40, {}, big)).split("\n"), "TOOLS").all, /1\.2G/);
});

test("below 40 columns, or without the height for a chip, it is a plain list", () => {
    for (const out of [text(draw(39, { selected: "errors" })), text(draw(80, { rows: 12, selected: "errors" }))]) {
        assert.doesNotMatch(out, /[┌╔▄]/);
        assert.match(out, />x ERRORS 3/);
        assert.match(out, /GOAL 12/);
        assert.match(out, /RESULT 14/);
    }
});

test("ansi: true colour, 256 colours and none", () => {
    const grid = draw(60, { selected: "goal" });
    const sgr = /\x1b\[[0-9;]*m/g;
    for (const color of ["truecolor", "256"]) {
        const out = ansi(grid, { color });
        assert.equal(out.replace(sgr, ""), text(grid));
        assert.ok(out.split("\n").every((l) => l.endsWith(`${ESC}[0m`)));
        assert.equal(/;2;/.test(out), color === "truecolor");
        assert.equal(/;5;/.test(out), color === "256");
    }
    assert.doesNotMatch(ansi(grid, { color: "none" }), /\x1b/);
    const codes = (ch, out) => new Set([...out.matchAll(/((?:\x1b\[[0-9;]*m)+)([^\x1b\n]+)/g)].filter((m) => m[2].includes(ch)).map((m) => m[1]));
    const out = ansi(grid, { color: "256" });
    assert.ok(codes("▄", out).size > 3, "the frame changes colour");
    const fg = (ch) => [...codes(ch, out)].join();
    assert.match(fg("x"), /38;5;209/);
    assert.match(fg("╔"), /38;5;255/);
    assert.notEqual(fg("▂"), fg("█"));
});

test("of the marks in one cell the worst shows: failed, then bright, then line", () => {
    const only = (...tones) => {
        const data = scene();
        data.blocks[4].marks = tones.map((tone, i) => mark(0, i, 100, 1, tone, tone === "failed"));
        return box(text(draw(40, {}, data)).split("\n"), "FILES").body;
    };
    assert.match(only("line", "bright", "line"), /█/);
    assert.doesNotMatch(only("line", "bright", "line"), /[▂▄▆x]/);
    assert.match(only("line", "failed", "bright"), /x/);
    assert.doesNotMatch(only("line", "failed", "bright"), /█/);
});

test("a tool column grows with its calls", () => {
    const calls = (n) => {
        const data = scene();
        data.blocks[3].marks = many(n, (j) => mark(0, 100 - (j + 1) * (100 / 60), 20, 1));
        return box(text(draw(40, {}, data)).split("\n"), "TOOLS").body.split("\n").map((l) => l[0]).join("").trim();
    };
    assert.equal(calls(1), "▁");
    assert.ok(calls(4) > "▁" && calls(4).length === 1);
    assert.equal(calls(30).length, 4);
    assert.equal(calls(60).length, 7);
});

test("failures that share a row show one cross each, and tool columns stand apart", () => {
    const data = scene();
    data.blocks[5].marks = many(3, (i) => mark(4, i * (100 / 60), 92, 1, "failed", true));
    data.blocks[3].marks = [mark(2, 90, 12, 1), mark(19, 90, 12, 1)];
    const lines = text(draw(40, {}, data)).split("\n");
    assert.equal(box(lines, "ERRORS").body.match(/x/g).length, 3);
    assert.match(box(lines, "TOOLS").body, /▁▁ ▁▁ /);
});

test("real scenes of the sample overview draw at every width", () => {
    for (const agent of overview.agents) {
        const data = sceneOf(overview, agent.id);
        for (const columns of [30, ...WIDTHS]) {
            const grid = cells(data, { columns, rows: 64 });
            const out = text(grid);
            for (const line of out.split("\n")) assert.equal(widthOf(line), columns);
            for (const b of data.blocks) assert.ok(out.includes(b.name), `${agent.id} ${b.name} at ${columns}`);
        }
    }
    assert.match(box(text(draw(40, {}, sceneOf(overview, "main"))).split("\n"), "CONTEXT").all, /18k/);
});

test("every agent of every sample draws at every width, and nothing hidden gets out", () => {
    for (const { name, make } of SAMPLES) {
        const sample = make();
        for (const agent of sample.agents) {
            const data = sceneOf(sample, agent.id);
            assert.ok(data, `${name} ${agent.id}`);
            for (const columns of WIDTHS) {
                const grid = cells(data, { columns, rows: 64, selected: "result" });
                assert.equal(grid.length, 64);
                for (const line of text(grid).split("\n")) {
                    assert.equal(widthOf(line), columns, `${name} ${agent.id} at ${columns}: ${line}`);
                    assert.doesNotMatch(line, /[\p{C}\p{M}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\s/u, name);
                }
            }
        }
    }
});

// ---------------------------------------------------------------- draw.js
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
        sceneOf: (overview, id) => (id === "gone" ? null : scene({ label: id })),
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
    const real = path.join(__dirname, "fixtures", "overview.json");
    const got = spawnSync(process.execPath, [DRAW, "--overview", real, "--width", "60"], { encoding: "utf8" });
    assert.equal(got.status, 0, got.stderr);
    assert.match(got.stdout, /┌ ?GOAL/);
    const { out } = run(["--overview", FILE], { tty: true, rows: 8, columns: 30, env: { NO_COLOR: "1" } });
    assert.match(out, /RESULT 14/);
    assert.match(out, /14 of 14 checks/);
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
