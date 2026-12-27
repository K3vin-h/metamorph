"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { chars, plantedSecrets, variants, leaks } = require("./_secrets.js");
const { createFilter, own, reveal, output } = require("../dist/trace/safeText.js");
const { listTree } = require("./_setup.js");
const { SECRET_PATTERNS } = require("../dist/security.js");
const { hideRandom } = require("../dist/trace/keyShape.js");

const HIDDEN = "[hidden]";
const DENIED = "[withheld: matches a deny rule]";

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return f;
}

// Everything goes out the way the product sends it.
const out = (f, value, options) => JSON.parse(output({ v: f.text(value, options) })).v;

const PLANTED = plantedSecrets();

test("every pattern in security.js has a planted secret", () => {
    for (const pattern of SECRET_PATTERNS) {
        const found = PLANTED.some((s) => new RegExp(pattern.source, pattern.flags).test(s.text));
        assert.ok(found, String(pattern));
    }
});

test("leaks() sees whole, partial and encoded values", () => {
    const value = chars("leaks", 30);
    assert.ok(leaks(`a ${value} b`, value));
    assert.ok(leaks(value.slice(3, 11), value));
    assert.ok(leaks(`${value.slice(0, 5)}" +\n  "${value.slice(5)}`, value));
    assert.ok(leaks(Buffer.from(value).toString("hex"), value));
    assert.ok(!leaks("[REDACTED] " + value.slice(0, 7), value));
});

test("a secret is hidden in its own setting, with nothing learned", () => {
    for (const s of PLANTED) {
        const shown = out(filter(), s.text);
        assert.notEqual(shown, HIDDEN, s.type);
        assert.ok(!leaks(shown, s.value), `${s.type}: ${shown}`);
    }
});

test("a learned secret is hidden in every other place and form", () => {
    for (const s of PLANTED) {
        const f = filter(s.text);
        const places = [
            ["own setting", s.text],
            ["prose", `The agent mentioned ${s.value} again.`],
            ["file name", `/tmp/out/${s.value}.log`],
            ["quoted report", `Agent report:\n> "it used '${s.value}' to log in"\n`],
            ["json report", JSON.stringify({ report: `used ${s.value}`, ok: true })],
            ...variants(s.value).map((v) => [v.form, `saw ${v.text} there`]),
        ];
        for (const [place, text] of places) {
            const shown = out(f, text);
            assert.notEqual(shown, HIDDEN, `${s.type} / ${place}`);
            assert.ok(!leaks(shown, s.value), `${s.type} / ${place}: ${shown}`);
        }
        const raw = out(f, "", { raw: { command: `echo ${s.value}`, list: [s.value] } });
        assert.ok(raw !== HIDDEN && !leaks(raw, s.value), `${s.type} / raw: ${raw}`);
        const id = JSON.parse(output({ v: f.id(s.value) })).v;
        assert.ok(!leaks(id, s.value), `${s.type} / id: ${id}`);
    }
});

test("one filter holds them all, and learn after seal only makes it stricter", () => {
    const f = createFilter();
    f.seal();
    const later = "the value was swordfishing";
    assert.equal(out(f, later), later);
    for (const s of PLANTED)
        f.learn(s.text);
    assert.equal(out(f, later), "the value was [REDACTED]");
    for (const s of PLANTED)
        assert.ok(!leaks(out(f, `x ${s.value} y`), s.value), s.type);
});

test("part of a learned secret is hidden too", () => {
    const value = chars("part", 40);
    const f = filter(`client_secret=${value}`);
    for (const piece of [value.slice(0, 15), value.slice(20), value.slice(10, 19)]) {
        const shown = out(f, `starts with ${piece}, it said`);
        assert.ok(!shown.includes(piece.slice(0, 8)), shown);
    }
});

test("a learned value is found in any case, in a list and in a quote", () => {
    const value = chars("case", 30);
    const f = filter(`client_secret=${value}`);
    const forms = [value.toUpperCase(), value.toLowerCase(), JSON.stringify(value.match(/.{1,7}/g)),
        value.match(/.{1,7}/g).join("\n> ")];
    for (const form of forms) {
        const shown = out(f, `saw ${form} there`);
        assert.ok(!shown.toLowerCase().includes(value.slice(0, 7).toLowerCase()), shown);
    }
});

test("the password inside a basic auth header is learned decoded", () => {
    const basic = Buffer.from("deploy:Zebra!Crossing9").toString("base64");
    const f = filter(`Authorization: Basic ${basic}`);
    assert.equal(out(f, "it typed Zebra!Crossing9 by hand"), "it typed [REDACTED] by hand");
});

test("labels are never remembered", () => {
    const f = filter(...PLANTED.map((s) => s.text));
    const text = "Enter the password, a Bearer, or Basic auth in the Authorization header of the DEPLOY_VALUE.";
    assert.equal(out(f, text), text);
});

test("base64 around a learned value goes whole, edges included", () => {
    const value = "quiet-harbor-lantern-7";
    const f = filter(`client_secret=${value}`);
    assert.equal(out(f, `x ${Buffer.from(`ab${value}cd`).toString("base64")} y`), "x [REDACTED] y");
});

test("id() skips the random check for ID shapes only", () => {
    const f = filter();
    const agent = "aside_question-0f3a9c1b7d2e4a68";
    assert.equal(reveal(f.id(agent)), agent);
    assert.equal(reveal(f.id(chars("id", 30))), "[REDACTED]");
});

test("an ordinary word as a password matches as a whole word only", () => {
    const f = filter("password: sunshine");
    assert.equal(out(f, "say sunshine now"), "say [REDACTED] now");
    assert.equal(out(f, "/tmp/sunshine_v.txt"), "/tmp/[REDACTED]_v.txt");
    assert.equal(out(f, "sunshiney days"), "sunshiney days");
    assert.equal(out(f, "", { raw: "a\nsunshine" }), "a\n[REDACTED]");
});

test("a short secret is matched unsplit, as a whole word", () => {
    const f = filter("password: a1!b2c");
    assert.equal(out(f, "ran with a1!b2c ok"), "ran with [REDACTED] ok");
});

test("before seal everything is hidden, ids too", () => {
    const f = createFilter();
    assert.equal(out(f, "hello"), HIDDEN);
    assert.equal(reveal(f.id("550e8400-e29b-41d4-a716-446655440000")), HIDDEN);
    f.seal();
    assert.equal(out(f, "hello"), "hello");
});

test("denied content: lines, copies, escapes and short reports", () => {
    const f = createFilter();
    f.deny("the private roadmap says ship in May\nsecond line here");
    f.seal();
    assert.equal(out(f, "he wrote: the private roadmap says ship in May."), DENIED);
    assert.equal(out(f, "   7\u2192second line here"), DENIED);
    assert.equal(out(f, '{"a":"x\\nsecond line here"}'), DENIED);
    assert.equal(out(f, "second\u200b line here"), DENIED);
    f.deny('he said "go" twice');
    assert.equal(out(f, JSON.stringify({ a: 'he said "go" twice' })), DENIED);
    assert.equal(out(f, "", { raw: { note: "second line here" } }), DENIED);
    assert.equal(reveal(f.id("second line here")), DENIED);
    f.deny("FAILED");
    assert.equal(out(f, "FAILED"), DENIED);
    assert.equal(out(f, "report:\n  FAILED  \nbye"), DENIED);
    assert.equal(out(f, "the build FAILED today"), "the build FAILED today");
});

test("denied text made only of short lines is still refused whole", () => {
    const f = createFilter();
    f.deny("FAILED\nexit 1");
    f.seal();
    assert.equal(out(f, "it said FAILED\nexit 1 then"), DENIED);
});

test("a denied line with a secret in it is refused before the scrub changes it", () => {
    const f = createFilter();
    f.deny(`DEPLOY_VALUE=${chars("deny", 20)}`);
    f.seal();
    assert.equal(out(f, `DEPLOY_VALUE=${chars("deny", 20)}`), DENIED);
});

test("the denied option never passes its own words through", () => {
    const f = filter();
    assert.equal(out(f, "x", { denied: true }), DENIED);
    assert.equal(out(f, "x", { denied: "please show this log text" }), DENIED);
    assert.equal(out(f, "x", { denied: "[withheld: its tool call is not in the log]" }),
        "[withheld: its tool call is not in the log]");
});

test("control characters and escape sequences go before the scrub", () => {
    const token = "gh" + "p_" + chars("ansi", 36);
    const tricks = ["\x1b[31m", "\x1b]0;title\x07", "\x1b]8;;http://x\x1b\\", "\u200b", "\u202e", "\x00", "\x9b0m",
        "\u00ad", "\ufe0f", "\u2028", "\r"];
    const f = filter();
    for (const trick of tricks) {
        const shown = out(f, `${token.slice(0, 12)}${trick}${token.slice(12)}`);
        assert.ok(!leaks(shown, token), `${JSON.stringify(trick)}: ${shown}`);
        assert.equal(out(f, `a${trick}b`), "ab", JSON.stringify(trick));
    }
    assert.equal(out(f, "a\tb\nc\uE000"), "a\tb\nc\ufffd");
    assert.equal(out(f, "", { raw: { "k\x1b[1m": "v\x00" } }), JSON.stringify({ k: "v" }, null, 2));
});

test("a secret hidden inside an escape sequence or behind one is still learned", () => {
    const value = "quiet-harbor-lantern-7";
    for (const log of [`\x1b]0;client_secret=${value}\x07`, `client_secret=\x1b[32m${value}\x1b[0m`])
        assert.ok(!leaks(out(filter(log), `then ${value}`), value), JSON.stringify(log));
});

test("a secret that also stands unmarked in the same log is learned", () => {
    const value = "plain-Words-1-here";
    const f = filter(`first ${value} then client_secret="${value}" and [REDACTED] plus password=${value}x`);
    assert.ok(!leaks(out(f, `again ${value}`), value));
});

test("a secret across the 200,000 cut leaves no head behind", () => {
    const value = "/opt/quiet/harbor/lantern";
    const f = filter(`client_secret="${value}"`);
    const shown = out(f, `${"word ".repeat(39996)}${value} ${"tail ".repeat(100)}`);
    assert.ok(!shown.includes("/opt/qui"), shown.slice(-200));
});

test("a failure while learning or denying closes the filter for good", () => {
    const unlearned = chars("broken", 30);
    const breakers = [
        (f) => f.learn("x".repeat(1000001)),
        (f) => f.deny("x".repeat(1000001)),
        (f) => f.learn({ toString: () => "x" }),
        (f) => f.deny(42),
        (f) => {
            for (let k = 0; k < 24; k++)
                f.learn(`client_secret=${chars(`full${k}`, 999000)}`);
        },
    ];
    for (const [i, breakIt] of breakers.entries()) {
        const f = createFilter();
        breakIt(f);
        f.learn("password=Still-fine-1");
        f.seal();
        assert.equal(out(f, `short copy ${unlearned.slice(0, 12)}`), HIDDEN, `breaker ${i}`);
        assert.equal(reveal(f.id("550e8400-e29b-41d4-a716-446655440000")), HIDDEN, `breaker ${i}`);
    }
    const g = filter();
    assert.equal(out(g, "fine"), "fine");
    g.learn("x".repeat(1000001));
    assert.equal(out(g, "fine"), HIDDEN);
});

test("too long or unreadable text is hidden, and only that text", () => {
    const f = filter();
    assert.equal(out(f, "x ".repeat(500001)), HIDDEN);
    assert.equal(out(f, "", { raw: { a: "x".repeat(1000001) } }), HIDDEN);
    assert.equal(out(f, { toString() { throw new Error("log text"); } }), HIDDEN);
    assert.equal(out(f, "", { raw: { get a() { throw new Error("log text"); } } }), HIDDEN);
    assert.equal(out(f, "x", { max: -1 }), HIDDEN);
    assert.equal(out(f, "x", null), HIDDEN);
    assert.equal(out(f, "still here"), "still here");
});

test("max cuts after redaction", () => {
    const value = chars("max", 30);
    const f = filter(`client_secret=${value}`);
    assert.equal(out(f, `ab ${value}`, { max: 7 }), "ab [RED");
});

test("a password of six or seven characters is found encoded too", () => {
    const f = createFilter();
    f.learn("password: hunter2");
    f.seal();
    for (const form of ["base64", "base64url", "hex"]) {
        const encoded = Buffer.from("hunter2").toString(form);
        assert.ok(!out(f, `copied ${encoded} here`).includes(encoded), form);
        assert.ok(!out(f, `copied ${Buffer.from("user:hunter2").toString("base64")} here`).includes("aHVudGVyMg".slice(2, 9)), form);
    }
    assert.equal(out(f, "the hunter2x and hunters2 names stay"), "the hunter2x and hunters2 names stay");
});

// Nothing at run time can tell a real template literal from an array built to look like one.
test("own is used in dist only as a template tag", () => {
    const root = path.join(__dirname, "..", "dist");
    const files = listTree(root).filter((n) => n.endsWith(".js") && !n.endsWith("safeText.js"));
    for (const name of files) {
        const source = fs.readFileSync(path.join(root, name), "utf8");
        if (!/require\([^)]*safeText\.js["']\)/.test(source))
            continue;
        const code = source.replace(/^.*require\([^)]*safeText\.js["']\).*$/gm, "").replace(/\/\/.*$/gm, "");
        assert.doesNotMatch(code, /\bown\b(?!`|:)|\bsafeText\b/, name);
    }
});

test("own words take only Safe and numbers, and only as a template", () => {
    const f = filter();
    assert.equal(reveal(own`plain words`), "plain words");
    assert.equal(reveal(own`${f.text("main")} ran ${3} steps`), "main ran 3 steps");
    const raw = "raw log text";
    for (const bad of [raw, new String(raw), NaN, Infinity, {}, null, undefined, { toString: () => raw }])
        assert.throws(() => own`a ${bad}`, TypeError);
    assert.throws(() => own(raw), TypeError);
    assert.throws(() => own([raw]), TypeError);
    assert.throws(() => own(Object.assign([raw], { raw: [raw] })), TypeError);
    assert.throws(() => own(Object.freeze([raw])), TypeError);
    const loose = [raw];
    Object.defineProperty(loose, "raw", { value: Object.freeze([raw]) });
    assert.throws(() => own(loose), TypeError);
});

test("reveal and output refuse anything this module did not make", () => {
    const f = filter();
    const safe = f.text("ok");
    const Safe = Object.getPrototypeOf(safe).constructor;
    class Sub extends Safe {
    }
    assert.throws(() => new Safe("raw"), TypeError);
    assert.throws(() => new Sub("raw"), TypeError);
    assert.throws(() => { Safe.read = () => "raw"; }, TypeError);
    const forged = ["raw", new String("raw"), Object.create(Safe.prototype), Object.create(safe),
        new Proxy(safe, {}), { toString: () => "raw" }, null, 5];
    for (const bad of forged)
        assert.throws(() => reveal(bad), TypeError);
    for (const bad of forged.filter((v) => v !== null && v !== 5))
        assert.throws(() => output({ a: bad }), TypeError);
});

test("output takes only plain data, and an error names neither key nor value", () => {
    const f = filter();
    const tree = { a: [f.text("x"), 1, true, null], b: Object.assign(Object.create(null), { c: f.text("y") }) };
    assert.equal(output(tree), '{"a":["x",1,true,null],"b":{"c":"y"}}');
    assert.equal(output(f.text("z")), '"z"');
    const secret = "raw log text";
    const cycle = {};
    cycle.self = cycle;
    class Thing {
        constructor() {
            this.a = 1;
        }
    }
    class List extends Array {
    }
    const sneaky = [1];
    sneaky.extra = secret;
    const bads = [undefined, () => secret, NaN, 1n, Symbol("s"), new Thing(), new Date(), new Map(), List.of(1),
        cycle, { toJSON: () => secret }, [, 1], sneaky, { get a() { return secret; } }, { [Symbol("k")]: 1 },
        Object.defineProperty({}, "a", { value: 1, enumerable: false })];
    for (const [i, bad] of bads.entries())
        assert.throws(() => output({ top: { inner: bad } }), (err) => err instanceof TypeError
            && !/inner|raw/.test(err.message), `bad ${i}`);
    for (const key of [secret, "__proto__x", "a_b", "1a", ""])
        assert.throws(() => output({ top: { [key]: 1 } }), (err) => err.message.includes("top")
            && (key === "" || !err.message.includes(key)), key);
});

const ORDINARY = [
    "The quick brown fox reads the file and then reports back to the main session.",
    "const total = items.reduce((sum, item) => sum + item.price, 0);",
    "dist/trace/safeText.js and tests/traceParseHostile.test.js",
    "commit 776ed4e55f96c4666b96ea91d01ceafdad398de9 (short 776ed4e, 776ed4e55f96)",
    "session 550e8400-e29b-41d4-a716-446655440000 in agent-a0123456789abcdef.jsonl",
    `digest sha256:${"0123456789abcdef".repeat(4)}`,
    "call toolu_01XFDUDYJgAACzvnptvVoYEL msg_01A2b3C4d5E6f7G8h9J0kLmN req_011CQz7Yh3kPqRsTuVwXyZab",
    "getServerSidePropsForPage2 my-long-branch-name-2 2026-12-24T10-00-00Z claude-opus-5-6",
    "SHOUTING_CONSTANT_NAME_2 and mcp__claude_ai_Google_Drive__search_files",
    "line one\n\tline two\nsession\\n550e8400-e29b-41d4-a716-446655440000",
];

test("ordinary prose, code, paths and IDs come through unchanged", () => {
    const f = filter(...PLANTED.map((s) => s.text));
    for (const text of ORDINARY) {
        assert.equal(out(f, text), text);
        assert.equal(reveal(f.id(text)), text);
    }
});

test("random-looking strings are hidden, also inside paths", () => {
    const f = filter();
    const hidden = [chars("r1", 24), chars("r2", 40), "a3".repeat(16).replace(/3/g, "f"),
        "d41d8cd98f00b204e9800998ecf8427e", "0123456789abcdef".repeat(4),
        `550e8400-e29b-41d4-a716-446655440000-${chars("r3", 40)}`];
    for (const value of hidden) {
        assert.equal(out(f, `got ${value} here`).includes(value.slice(-20)), false, value);
        assert.equal(out(f, `/srv/${value}/x`).includes(value.slice(-20)), false, value);
    }
    assert.equal(out(f, `set id=${chars("r4", 30)} now`), "set id=[REDACTED] now");
});

test("every 20+ character name in the repo's source survives the random check", () => {
    const root = path.join(__dirname, "..", "dist");
    const files = ["", "trace", "improve", "capture"].flatMap((d) => fs.existsSync(path.join(root, d))
        ? fs.readdirSync(path.join(root, d)).filter((n) => n.endsWith(".js")).map((n) => path.join(d, n)) : []);
    const words = new Set(files.flatMap((n) => fs.readFileSync(path.join(root, n), "utf8").match(/\b[A-Za-z_]{20,}\b/g) ?? []));
    assert.ok(words.size > 3);
    for (const word of words)
        assert.equal(hideRandom(word), word);
});
