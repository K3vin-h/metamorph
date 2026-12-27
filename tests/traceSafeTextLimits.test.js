"use strict";
// What the memory holds and what it leaves alone: withheld lines, large logs, common words, speed.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets.js");
const { createFilter, reveal, output } = require("../dist/trace/safeText.js");
const { createIndex, lineMatcher } = require("../dist/trace/pieces.js");

const PW = "pass" + "word";
const DENIED = "[withheld: matches a deny rule]";

function filter(learned, denied = []) {
    const f = createFilter();
    learned.forEach((text) => f.learn(text));
    denied.forEach((text) => f.deny(text));
    f.seal();
    return (text) => reveal(f.text(text));
}

// CPU time: the machine may be busy with other things.
function cpu(run) {
    const before = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
}

test("H: any long piece of a withheld line gives it away", () => {
    const line = "The second quarter plan moves the harbour project to the new team in Lisbon, and nobody outside may hear of it "
        + "before the board has met; the budget is cut by a third, two offices close, and the northern contract goes to the old partner.";
    const lines = [line, `${line.slice(120)} And ${line.slice(0, 90)}`, line.slice(5, 60)];
    for (const text of lines) {
        const show = filter([], [text]);
        for (let at = 0; at + 47 <= text.length; at += 7)
            assert.equal(show(`it says ${text.slice(at, at + 47)}...`), DENIED, `${text.length}: ${at}`);
        assert.equal(show(`it says ${text.slice(0, 80)}`), DENIED);
        assert.equal(show(JSON.stringify({ a: { b: `${text.slice(-60)}` } })), DENIED);
        assert.equal(show("The second quarter plan is fine."), "The second quarter plan is fine.");
    }
});

test("H: a ruler of a withheld text withholds only rulers of its length", () => {
    const show = filter([], [`first line here\n${"-".repeat(60)}\n${"=-".repeat(50)}`]);
    assert.equal(show(`| a |\n|${"-".repeat(40)}|`), `| a |\n|${"-".repeat(40)}|`);
    assert.equal(show("-".repeat(60)), DENIED);
    assert.equal(show("=-".repeat(50)), DENIED);
});

test("H: the matcher finds every line and every long piece, and nothing else", () => {
    const all = Array.from({ length: 300 }, (_, i) => chars(`line${i}`, 8 + i % 90, "abcdefgh ").trim()).filter((l) => l.length >= 8);
    const matcher = lineMatcher();
    matcher.addLines(all.join("\n"));
    all.forEach((line, i) => assert.ok(matcher.quotes(`${i} ${line} end`), line));
    for (let i = 0; i < 300; i++) {
        const text = chars(`other${i}`, 60, "abcdefgh ");
        assert.equal(matcher.quotes(text), all.some((l) => text.includes(l)), text);
    }
});

const stays = (show) => {
    const text = "The next step reads the file and writes a short report.";
    assert.equal(show(text), text);
};

test("I: a cookie of 400,000 characters is remembered without closing the filter", () => {
    const cookie = chars("cookie", 400000);
    const show = filter([`Cookie: session=${cookie}`]);
    stays(show);
    for (const at of [0, 123457, 399900])
        assert.equal(show(`saw ${cookie.slice(at, at + 40)} there`), "saw [REDACTED] there");
});

test("I: 5,000 test accounts are remembered, and each is still hidden", () => {
    const account = (i) => `TestUser-${String(i).padStart(4, "0")}-pw`;
    const log = Array.from({ length: 5000 }, (_, i) => `{"user":"u${i}","${PW}":"${account(i)}"}`).join("\n");
    const show = filter([log]);
    stays(show);
    for (const i of [0, 1234, 4999])
        assert.equal(show(`then ${account(i)} again`), "then [REDACTED] again");
    // a text full of what they have in common is checked, not given up
    const common = "Test-00 ab ".repeat(15000);
    assert.equal(show(common), common);
});

test("I: a cut key header teaches the key, not the lines behind it", () => {
    const [a, b] = [chars("cutkey1", 64), chars("cutkey2", 64)];
    const tail = Array.from({ length: 25000 }, (_, i) => `step ${i} ran base64 and sha256 checks`).join("\n");
    const show = filter([`${"-".repeat(5)}BEGIN PRIVATE KEY${"-".repeat(5)}\n${a}\n${b}\naB3xQ9==\n${tail}\nDB_PASS=swordfishing\n`]);
    stays(show);
    assert.equal(show("step 77 ran base64 and sha256 checks"), "step 77 ran base64 and sha256 checks");
    for (const secret of [a, b, a.slice(20, 50), "aB3xQ9==", "swordfishing"])
        assert.ok(!show(`then ${secret} again`).includes(secret), secret);
});

test("I: a withheld file of 20,000 similar lines does not withhold other texts", () => {
    const line = (i) => `2026-01-02 INFO request ${i} done by ${i % 7}`;
    const show = filter([], [Array.from({ length: 20000 }, (_, i) => line(i)).join("\n")]);
    stays(show);
    assert.equal(show(`it had ${line(17345)}`), DENIED);
    const common = "2026-01-02 INFO ".repeat(12000);
    assert.equal(show(common), common);
});

test("I: past its cap the memory closes, it does not forget", () => {
    const index = createIndex(100);
    const codes = Uint16Array.from(chars("cap", 200), (c) => c.charCodeAt(0));
    assert.throws(() => index.addPieces(codes, 200, 8, 1, 1), /too much/);
});

test("J: a common word that was used as a password stays readable elsewhere", () => {
    const text = "The Production build runs in production, the default database is postgres in development and staging.";
    for (const word of ["production", "Production", "default", "postgres", "development", "staging!", "\"database\"", "Production-2024!", "Default_Staging#1"]) {
        const show = filter([`${PW}: ${word}`]);
        assert.equal(show(text), text, word);
        assert.ok(!show(`${PW}: ${word}`).includes(word), word);
    }
    const show = filter([`${PW}: Production-2024!`]);
    for (const copy of ["Production-2024!", "production-2024!", "Production-2024", "Production%2D2024%21", "UHJvZHVjdGlvbi0yMDI0IQ=="])
        assert.equal(show(`then ${copy} again`), "then [REDACTED] again", copy);
    assert.equal(show("on 2024-10-12 at 20:24"), "on 2024-10-12 at 20:24");
});

test("J: real passwords are hidden even when they are words", () => {
    for (const word of ["swordfishing", "sunshine", "dragon", "Harbour", "MONKEY", "letmein", "Summer2024", "iloveyou", "trustno1", "qwertyuiop", "changeme"])
        assert.equal(filter([`${PW}: ${word}`])(`then ${word} again`), "then [REDACTED] again", word);
});

test("J: a file that a withheld file names stays readable elsewhere", () => {
    const show = filter([], ["CONFIG=settings.json\nENTRY=src/server-app.ts\nDB_USER=harbour-app"]);
    assert.equal(show("see settings.json and src/server-app.ts"), "see settings.json and src/server-app.ts");
    assert.equal(show("CONFIG=settings.json"), DENIED);
});

test("J: the name of a variable in a template is not a value", () => {
    const show = filter([`headers = {"Authorization": f"Bearer {apitoken}"}`, `${PW}: "{{ dbsecret }}"`, `auth: "Bearer {harbour}"`]);
    const text = "the apitoken and the dbsecret of the harbour";
    assert.equal(show(text), text);
    assert.equal(filter([JSON.stringify({ [PW]: "{harbour-7}" })])("then harbour-7 again"), "then [REDACTED] again");
});

test("J: a path of plain words is hidden where it stands, and nowhere else", () => {
    for (const path of ["/usr/local", "~/work/notes", "./build/out", ".config/app-data"]) {
        const show = filter([`${PW}: ${path}`]);
        assert.equal(show(`look in ${path} first`), `look in ${path} first`);
        assert.ok(!show(`${PW}: ${path}`).includes(path), path);
    }
    for (const word of ["river/stone", "/Swordfish/x7", "/usr/local9", "blue-river-stone"])
        assert.equal(filter([`${PW}: ${word}`])(`then ${word} again`), "then [REDACTED] again", word);
});

test("J: plain settings of a withheld file stay readable elsewhere", () => {
    const show = filter([], ["NODE_ENV=production\nNODE_VERSION=20.11.1\nURL=http://localhost:3000\nHOST=127.0.0.1:5432\nDB_USER=harbour-app"]);
    const text = "In production node 20.11.1 serves http://localhost:3000 and talks to 127.0.0.1:5432.";
    assert.equal(show(text), text);
    assert.equal(show("as harbour-app now"), "as [REDACTED] now");
});

test("L: an error of output() repeats nothing of what it was given", () => {
    const word = "swordfishing";
    for (const tree of [{ [word]: "raw" }, { a: { [word]: undefined } }, { [word]: [{ [word]: 1n }] }, { [`${word}1`]: 1 }, [{ [word]: new Date() }]])
        assert.throws(() => output(tree), (err) => err instanceof TypeError && !err.message.includes(word));
});

test("K: one very long secret is quick to learn and to find", () => {
    for (const make of [(n) => `client_secret=${chars("long", n)}`, (n) => `client_secret="${"river stone, ".repeat(n / 13)}"`,
        (n) => `"${PW}s": [${"\"a\\\"b\\\"c1x\",".repeat(n / 12)}"x"]`, (n) => JSON.stringify(JSON.stringify({ [PW]: { list: Array(Math.floor(n / 23)).fill("say \"hi\" 12") } }))]) {
        const times = [1e5, 9.9e5].map((n) => cpu(() => stays(filter([make(n)]))));
        assert.ok(times[1] < 12000 && times[1] < times[0] * 10 * 2.5 + 500, `${make(20).slice(0, 30)}: ${times}`);
    }
});

test("K: a text at the cap is quick to show, whatever the memory holds", () => {
    const key = chars("speed", 40);
    const show = filter([`client_secret=${chars("huge", 330000)}`, `client_secret=${key}`,
        Array.from({ length: 5000 }, (_, i) => `${PW}: user-${i}-pass`).join("\n")]);
    for (const unit of ["%25", "\\\\\"", `${key.slice(0, 8)} `, "| a | b |\n", "user-1", "<a ", "\\u001b[0m", "61 62 ", "\u00fc", "x\n"]) {
        const text = unit.repeat(Math.floor(2e5 / unit.length));
        const time = cpu(() => show(text));
        assert.ok(time < 4000, `${JSON.stringify(unit)}: ${time} ms`);
    }
});

test("I: a text whose scrub changed more than its secrets is withheld, and the filter stays open", () => {
    const file = (name) => require.resolve(`../dist/trace/${name}.js`);
    const names = ["sensitive", "keyShape", "removals", "learned", "privacy", "safeText"].map(file);
    const kept = names.map((name) => require.cache[name]);
    const real = require("../dist/trace/sensitive.js");
    try {
        names.forEach((name) => delete require.cache[name]);
        const odd = require("../dist/trace/sensitive.js");
        // a rule that also changes the spacing of a table
        odd.scrubStrict = (text) => text.includes("| odd") ? real.scrubStrict(text).replaceAll(" |", "|") : real.scrubStrict(text);
        const fresh = require("../dist/trace/safeText.js");
        const f = fresh.createFilter();
        const table = `| odd table here | x |\n| ${PW} | swordfishing-77 |\nDB_PASS=moonlighting | b`;
        f.learn(table);
        f.learn(`${PW}: Blue-river-41`);
        f.seal();
        const show = (text) => fresh.reveal(f.text(text));
        stays(show);
        assert.equal(show(table), DENIED);
        assert.equal(show("then Blue-river-41 again"), "then [REDACTED] again");
        assert.equal(show("then moonlighting again"), "then [REDACTED] again");
    }
    finally {
        names.forEach((name, i) => (require.cache[name] = kept[i]));
    }
});

test("H: a withheld line in other letter case, or wrapped at another place, is withheld", () => {
    const line = "The quarterly plan moves the harbour team to the northern office in march, before the budget is final.";
    const show = filter([], [`${line}\nand a second line that nobody else may see\nREAD THE DOCS`]);
    for (const copy of [line.toUpperCase(), line.toLowerCase(), line.replace(/ /g, "  "), line.replace("team to", "team\nto").replace("before the", "before\n    the"),
        line.match(/.{1,30}/g).join("\n"), line.toUpperCase().slice(20, 80)])
        assert.equal(show(copy), DENIED, copy);
    for (const other of ["The quarterly plan moves on.", "a harbour team in the northern office", "and a second line", "we read the docs daily"])
        assert.equal(show(other), other);
});

test("K: names inside values inside names cost one budget, and only that text is hidden", () => {
    for (const name of ["key=", `${PW}=`, "token: "]) {
        const text = name.repeat(9.9e5 / name.length);
        let show;
        const ms = cpu(() => (show = filter([text, `${PW}: swordfishing`])));
        stays(show);
        assert.ok(ms < 2500, `${name}: ${ms}`);
        assert.equal(show("then swordfishing again"), "then [REDACTED] again");
    }
    const spent = filter(["key=".repeat(2.4e5)]);
    assert.notEqual(spent("key=".repeat(100)).slice(0, 8), "key=key=");
});
