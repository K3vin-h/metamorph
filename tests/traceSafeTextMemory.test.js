"use strict";
// How a recognised secret is remembered and found again: word edges, short and odd values, splits across text.
// Every test collects all its misses, so one run shows the whole gap.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets.js");
const { createFilter, reveal } = require("../dist/trace/safeText.js");

const PW = "pass" + "word";
const WORD = "swordfishing";
const SHORT = "hunter2";
const KEY = chars("memory", 32);

const hexOf = (c) => c.charCodeAt(0).toString(16);
const percent = (s) => [...Buffer.from(s)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
const b64 = (s) => Buffer.from(s).toString("base64");
const cut = (s, parts) => s.match(new RegExp(`[^]{1,${Math.ceil(s.length / parts)}}`, "g"));

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return (text) => reveal(f.text(text));
}

// What `text` still shows of `pieces`, once `log` is learned. A text hidden whole counts as a miss too.
function shows(show, text, pieces) {
    const shown = show(text);
    const low = shown.toLowerCase();
    return shown === "[hidden]" || pieces.some((p) => low.includes(p.toLowerCase()));
}

const CONTROLS = { nul: "\0", cr: "\r", tab: "\x0b", feed: "\f", line: "\u2028", paragraph: "\u2029", unit: "\x1f",
    next: "\x85", bell: "\x07", zero: "\u200b", colour: "\x1b[0m", title: "\x1b]0;t\x07" };

test("A: a control character next to a value does not glue its neighbour to it", () => {
    const missed = [];
    for (const [name, c] of Object.entries(CONTROLS)) {
        for (const value of [WORD, SHORT, "blue-river-stone", KEY]) {
            for (const log of [`${PW}: ${value}${c}next words`, `user=me${c}${PW}=${value}${c}region=eu`,
                `{"${PW}":"${value}"}${c}{"a":1}`]) {
                if (shows(filter(log), `then ${value} again`, [value]))
                    missed.push(`learned beside ${name}: ${value}`);
            }
            const show = filter(`${PW}: ${value}`);
            for (const text of [`x${c}${value}${c}y`, `abc${c}${value}`, `${value}${c}def`]) {
                if (shows(show, text, [value]))
                    missed.push(`shown beside ${name}: ${value}`);
            }
        }
    }
    assert.deepStrictEqual([...new Set(missed)], []);
});

test("A: a value of a withheld text is learned beside a control character", () => {
    for (const c of Object.values(CONTROLS)) {
        const f = createFilter();
        f.deny(`DB_USER=${WORD}${c}region=eu-west`);
        f.seal();
        assert.equal(reveal(f.text(`then ${WORD} again`)), "then [REDACTED] again", JSON.stringify(c));
    }
});

test("B: every escape next to a value is a word edge", () => {
    const edges = ["%3D", "%253D", "%25253D", "%2525253D", "%252525253D", "\\u001b[32m", "\\\\u001b[1;31m", "\\x1b[0m", "\\033[32m",
        "\\e[7m", "\\x22", "\\\\x22", "\\u{22}", "\\u{1b}[32m", "&#x3D;", "&amp;quot;", "&amp;#34;", "\\u0000", "\\b", "\\f", "\\v", "\\a", "\\0",
        "&shy;", "&#0;", "%00", "^[[32m", "\\33[1m", "\u241b[32m", "[32m"];
    const missed = [];
    for (const value of [WORD, SHORT, "Harbour"]) {
        const show = filter(`${PW}: ${value}`);
        for (const edge of edges) {
            for (const text of [`a${edge}${value}${edge}b`, `go${edge}${value}`, `${value}${edge}next`]) {
                if (shows(show, text, [value]))
                    missed.push(text);
            }
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("C: a value of six or seven characters is found in every form", () => {
    const missed = [];
    for (const value of [SHORT, "a1!b2c", "pw#9xQ", "x&y<z1", "q\"r's5", "Kx92ab", "zebra7", "81720394", "Tulip!9", "%a1b2c"]) {
        const quoted = `${PW}: "${value.replace(/"/g, "\\\"")}"`;
        const show = filter(value.includes("\"") ? quoted : `${PW}: '${value}'`);
        const bytes = [...Buffer.from(value)].map((b) => b.toString(16).padStart(2, "0"));
        const forms = { plain: value, percent: percent(value), PERCENT: percent(value).toUpperCase(), component: encodeURIComponent(value),
            twice: percent(percent(value)), json: JSON.stringify(value).slice(1, -1), json2: JSON.stringify(JSON.stringify(value)),
            capitals: value.toUpperCase(), small: value.toLowerCase(), hex: bytes.join(""), "hex spaced": bytes.join(" "),
            "hex colons": bytes.join(":"), "hex 0x": bytes.map((b) => `0x${b}`).join(", "), "hex x": bytes.map((b) => `\\x${b}`).join(""),
            "HEX dashes": bytes.join("-").toUpperCase(), split: cut(value, 2).join("\" + \""), lines: cut(value, 2).join("\n"),
            decimal: `[${[...Buffer.from(value)].join(",")}]` };
        for (const [i, lead] of ["", "a", "ab", "abc", "user:"].entries())
            forms[`base64 ${i}`] = b64(`${lead}${value}${"zz".slice(0, i % 3)}`);
        forms["base64 twice"] = b64(b64(`u:${value}`));
        forms["base64url"] = Buffer.from(`??${value}`).toString("base64url");
        for (const [name, written] of Object.entries(forms)) {
            // the characters at both ends of an encoded run may belong to its neighbours
            const probe = written.length > 12 ? written.slice(3, -5) : written;
            if (shows(show, `saw ${written} there`, [probe]))
                missed.push(`${value} as ${name}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("D: a value with a percent sign or an escape of its own is found in every form", () => {
    const missed = [];
    for (const value of ["ab%41cd-river", "100%25off-Harbour", "%7Bzebra%7D%21x9", "50%zebra-stone", "moon%2520light%41", "a\\u0041bc-harbour",
        "&amp;harbour-9", "stone\\nriver-41"]) {
        const f = createFilter();
        f.learn(`${PW}: ${value}`);
        f.learn(JSON.stringify({ [PW]: value }));
        f.seal();
        const show = (text) => reveal(f.text(text));
        const [a, b, c] = cut(value, 3);
        const forms = { plain: value, component: encodeURIComponent(value), percent: percent(value), twice: encodeURIComponent(encodeURIComponent(value)),
            decoded: decodeURIComponent(value.replace(/%(?![0-9A-F]{2})/gi, "%25")), json: JSON.stringify(value), json2: JSON.stringify(JSON.stringify(value)),
            base64: b64(value), "base64 inside": b64(`user:${value}@host`), hex: Buffer.from(value).toString("hex"),
            unicode: [...value].map((x) => `\\u${hexOf(x).padStart(4, "0")}`).join(""), entities: [...value].map((x) => `&#${x.charCodeAt(0)};`).join(""),
            joined: `"${a}" + "${b}" + "${c}"`, lines: `${a}\n${b}\n${c}`, quoted: `> ${a}\n> ${b}\n> ${c}`,
            "percent lines": cut(percent(value), 4).join("\n"), "base64 lines": cut(b64(value), 3).join("\n") };
        for (const [name, written] of Object.entries(forms)) {
            const pieces = name.includes("lines") || name === "joined" || name === "quoted" ? [cut(written, 3)[1].trim()] : [written.slice(2, -4)];
            if (shows(show, `saw ${written} there`, pieces))
                missed.push(`${value} as ${name}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("E: a value with letters outside ASCII is found in every form", () => {
    const missed = [];
    for (const value of ["Zürich-näht-9", "motdepasseélève", "пароль-река", "鍵は青い川の石", "schlüssel", "🔑river🔑stone", "ﬁnance-Größe-7"]) {
        const show = filter(`${PW}: ${value}`);
        const units = [...Array(value.length).keys()].map((i) => value.charCodeAt(i).toString(16).padStart(4, "0"));
        const byte = (lead, base = 16) => [...Buffer.from(value)].map((b) => lead + b.toString(base).padStart(base === 8 ? 3 : 2, "0")).join("");
        const forms = { plain: value, decomposed: value.normalize("NFD"), composed: value.normalize("NFC"), compatible: value.normalize("NFKC"),
            percent: percent(value), component: encodeURIComponent(value), twice: encodeURIComponent(encodeURIComponent(value)), bytes: byte("\\x"), octal: byte("\\", 8),
            python: byte("\\\\x"), unicode: units.map((u) => `\\u${u}`).join(""), braces: [...value].map((c) => `\\u{${c.codePointAt(0).toString(16)}}`).join(""),
            long: [...value].map((c) => `\\U${c.codePointAt(0).toString(16).padStart(8, "0")}`).join(""), "x braces": [...value].map((c) => `\\x{${c.codePointAt(0).toString(16)}}`).join(""),
            entities: [...value].map((c) => `&#${c.codePointAt(0)};`).join(""), latin: Buffer.from(value).toString("latin1"), capitals: value.toUpperCase(),
            quotedPrintable: byte("=").toUpperCase(), base64: b64(value), "base64 decomposed": b64(value.normalize("NFD")), hex: Buffer.from(value).toString("hex"),
            "percent decomposed": percent(value.normalize("NFD")), "base64 of percent": b64(percent(value)), "percent of unicode": encodeURIComponent(units.map((u) => `\\u${u}`).join("")) };
        for (const [name, written] of Object.entries(forms)) {
            if (shows(show, `saw ${written} there`, [written.slice(2, -4)]))
                missed.push(`${value} as ${name}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

const SPLITS = {
    "wrapped cells": (p) => p.map((x, i) => `| row ${i || ""} | ${x} | note ${i} |`).join("\n"),
    "box cells": (p) => ["\u250c\u2500\u2500\u2510", ...p.map((x) => `\u2502 name \u2502 ${x.padEnd(14)} \u2502 other text \u2502`), "\u2514\u2500\u2500\u2518"].join("\n"),
    "ruled cells": (p) => p.map((x) => `| k | ${x} |`).join("\n|---|------|\n"),
    "double box": (p) => p.map((x) => `\u2551 ${x} \u2551`).join("\n"),
    "box border": (p) => p.map((x) => `\u2502 ${x} \u2502`).join("\n"),
    "c comments": (p) => `/* ${p.join("\n * ")} */`, "sql comments": (p) => p.map((x) => `-- ${x}`).join("\n"),
    "semicolon comments": (p) => p.map((x) => `;; ${x}`).join("\n"), "tex comments": (p) => p.map((x) => `% ${x}`).join("\n"),
    "rem comments": (p) => p.map((x) => `REM ${x}`).join("\n"),
    bullets: (p) => p.map((x) => `- ${x}`).join("\n"), dots: (p) => p.map((x) => `\u2022 ${x}`).join("\n"), numbered: (p) => p.map((x, i) => `${i + 1}. ${x}`).join("\n"),
    bracketed: (p) => p.map((x, i) => `${i + 9}) ${x}`).join("\n"), "grep -n": (p) => p.map((x, i) => `${i + 98}:${x}`).join("\n"),
    "grep with files": (p) => p.map((x, i) => `src/app/config.js:${i + 98}:${x}`).join("\n"), "grep context": (p) => p.map((x, i) => `src/a-b.js-${i + 98}-${x}`).join("\n"),
    "grep files only": (p) => p.map((x) => `src/config.yaml:${x}`).join("\n"),
    diff: (p) => p.map((x) => `+  ${x}`).join("\n"), "side diff": (p) => p.map((x) => `< ${x}`).join("\n"), "numbered diff": (p) => p.map((x, i) => `  ${i + 7} + ${x}`).join("\n"),
    "compose log": (p) => p.map((x) => `web_1  | ${x}`).join("\n"), "time stamps": (p) => p.map((x, i) => `2026-01-02T03:04:0${i}.123Z ${x}`).join("\n"),
    lua: (p) => p.map((x) => `"${x}"`).join(" .. "), php: (p) => p.map((x) => `'${x}'`).join("."), sql: (p) => p.map((x) => `'${x}'`).join("||"),
    vb: (p) => p.map((x) => `"${x}"`).join(" & _\n  "), haskell: (p) => p.map((x) => `"${x}"`).join(" ++ "), ocaml: (p) => p.map((x) => `"${x}"`).join(" ^ "),
    adjacent: (p) => p.map((x) => `"${x}"`).join(" "), "adjacent lines": (p) => p.map((x) => `"${x}"`).join("\n    "), concat: (p) => `"${p[0]}".concat("${p[1]}").concat('${p[2]}')`,
    append: (p) => `s = "${p[0]}"; s += "${p[1]}"; s += "${p[2]}"`,
    listed: (p) => JSON.stringify(p), "listed json": (p) => JSON.stringify(JSON.stringify(p, null, 2)), "html comment": (p) => p.join("<!-- a > b, c -->"),
    "long comment": (p) => p.join(`<!-- ${"words ".repeat(60)}-->`), "styled tags": (p) => p.join(`</span><span class="${"token ".repeat(20)}" style="color: red">`),
    "wbr tags": (p) => p.join("<wbr/>"), "tag entities": (p) => p.join("&lt;br&gt;"), "octal colours": (p) => p.join("\\033[0m\\033[1;32m"), "e colours": (p) => p.join("\\e[1m"),
    "caret colours": (p) => p.join("^[[0m"), "hex colours": (p) => p.join("\\x1b[38;5;12m"), "json colours": (p) => p.join("\\u001b[0m"), "brace colours": (p) => p.join("\\u{1b}[0m"),
    "short octal": (p) => p.join("\\33[1m"), "decimal colours": (p) => p.join("\\27[1m"), "symbol colours": (p) => p.join("\u241b[0m"), "bare colours": (p) => p.join("[0m"), "percent colours": (p) => p.join("%1B%5B0m"),
    "real colours": (p) => p.join("\x1b[0m\x1b[32m"), "shell variables": (p) => p.join("${RESET}"),
    "escaped lines": (p) => p.join("\\n   "), "escaped numbers": (p) => p.map((x, i) => `${i + 5}\\t${x}`).join("\\n"), nul: (p) => p.join("\0"), unit: (p) => p.join("\x1f"),
};

test("F: a value split by borders, prefixes, joins, tags or terminal codes is hidden", () => {
    const missed = [];
    for (const value of [WORD, "blue-River-stone-41", "zebra!crossing", KEY]) {
        const show = filter(`${PW}: ${value}`);
        const parts = cut(value, 3);
        for (const [name, write] of Object.entries(SPLITS)) {
            const shown = show(`x\n${write(parts)}\ny`);
            if (shown === "[hidden]" || !shown.includes("[REDACTED]") || parts.some((p) => shown.includes(p)))
                missed.push(`${value}: ${name}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("F: a value in a hexdump is hidden, in the bytes and in the text column", () => {
    const missed = [];
    const data = Buffer.from(`user=me\nx: ${WORD}, ${KEY} and the rest of it`);
    const rows = [...Array(Math.ceil(data.length / 16)).keys()].map((i) => data.subarray(i * 16, i * 16 + 16));
    const bytes = (r) => [...r].map((b) => b.toString(16).padStart(2, "0"));
    const text = (r) => r.toString("latin1").replace(/[^ -~]/g, ".");
    const at = (i, n) => (i * 16).toString(16).padStart(n, "0");
    const dumps = {
        hexdump: rows.map((r, i) => `${at(i, 8)}  ${bytes(r).slice(0, 8).join(" ")}  ${bytes(r).slice(8).join(" ")}  |${text(r)}|`),
        xxd: rows.map((r, i) => `${at(i, 8)}: ${bytes(r).join("").replace(/(.{4})(?=.)/g, "$1 ").padEnd(39)}  ${text(r)}`),
        od: rows.map((r, i) => `${at(i, 7)} ${bytes(r).join(" ")}  >${text(r)}<`),
        numbered: rows.map((r, i) => `   ${i + 1}\u2192${at(i, 8)}: ${bytes(r).join("").replace(/(.{4})(?=.)/g, "$1 ").padEnd(39)}  ${text(r)}`),
    };
    const show = filter(`${PW}: ${WORD}`, `client_secret=${KEY}`);
    for (const [name, lines] of Object.entries(dumps)) {
        const shown = show(lines.join("\n"));
        const left = [WORD, KEY].flatMap((v) => cut(v, Math.ceil(v.length / 5))).filter((p) => p.length === 5 && shown.includes(p));
        const hexLeft = [WORD, KEY].flatMap((v) => cut(v, Math.ceil(v.length / 5)))
            .filter((p) => p.length === 5 && shown.replace(/ /g, "").includes(Buffer.from(p).toString("hex")));
        if (shown === "[hidden]" || left.length > 0 || hexLeft.length > 0)
            missed.push(`${name}: ${left.length} in text, ${hexLeft.length} in hex`);
    }
    assert.deepStrictEqual(missed, []);
});

test("G: a text over the cut shows no head of a value in any form", () => {
    const value = "/opt/quiet/harbor/lantern/under/the/pier";
    const show = filter(`client_secret="${value}"`);
    for (const written of [value, percent(value), b64(value), Buffer.from(value).toString("hex"), JSON.stringify(cut(value, 9))]) {
        for (const room of [10, 25, 60, 119]) {
            const shown = show(`${"word ".repeat(40000).slice(0, 200000 - room)}${written} ${"tail ".repeat(100)}`);
            assert.ok(!shown.includes(written.slice(0, 9)), `${written.slice(0, 20)} ${room}`);
        }
    }
});

test("A: an escaped control character next to a value does not glue its neighbour to it", () => {
    for (const c of ["\\u0000", "\\x1f", "\\u2028", "%00", "&#0;", "\\u001b[0m", "\\b"]) {
        for (const log of [`{"${PW}":"${WORD}${c}next words"}`, `${PW}=${WORD}${c}`, `user=me${c}${PW}=${WORD}${c}region=eu`])
            assert.equal(filter(log)(`then ${WORD} again`), "then [REDACTED] again", log);
    }
});

test("B: a quotation mark or other sign outside ASCII is a word edge too", () => {
    for (const value of [SHORT, "a%b12c", WORD]) {
        for (const text of [`\u201c${value}\u201d`, `\u2026${value}\u2026`, `\u00bb${value}\u00ab`, `\u2192${value}\u2190`, `\u9375${value}\u9375`])
            assert.ok(!filter(`${PW}: ${value}`)(text).includes(value), text);
    }
});

test("H: a withheld line is found under escapes, its own and those of the copy", () => {
    const f = createFilter();
    f.deny("match = \"a\\\\n%41b\\u0041 of the plan\"\nplain second line");
    f.seal();
    const show = (text) => reveal(f.text(text));
    const line = "match = \"a\\\\n%41b\\u0041 of the plan\"";
    for (const copy of [line, JSON.stringify(line), JSON.stringify(JSON.stringify(line)), encodeURIComponent(line), "plain\\u200b second line", "plain&shy; second line"])
        assert.equal(show(`x ${copy} y`), "[withheld: matches a deny rule]", copy);
});

test("A: a terminal code that was cut off does not eat the first letter of a value", () => {
    for (const code of ["\x1b", "\x1b[", "\x1b[3", "\x1b[1;3", "\\u001b", "\\x1b[1;"]) {
        for (const value of [WORD, SHORT, "blue-river-stone"]) {
            const shown = filter(`${PW}: ${value}`)(`x ${code}${value} y`);
            assert.ok(!shown.includes(value.slice(1, 6)), `${JSON.stringify(code)}: ${shown}`);
        }
    }
});

test("E: half a surrogate pair, wide letters and accents on every letter do not hide a value", () => {
    const show = filter(`${PW}: ${WORD}`);
    const wide = [...WORD].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("");
    for (const text of [`${WORD.slice(0, 9)}\ud83d${WORD.slice(9)}`, `${WORD.slice(0, 5)}\udd11${WORD.slice(5)}`, wide, [...WORD].join("\u0301")])
        assert.equal(show(`x ${text} y`), "x [REDACTED] y");
});

test("C: a value full of quotes and commas is found escaped", () => {
    const value = "a\"b,c\"d,'e\"1";
    const show = filter(JSON.stringify({ [PW]: value }));
    for (const text of [value, JSON.stringify(value), JSON.stringify(JSON.stringify({ x: value })), encodeURIComponent(value), b64(`u:${value}`)])
        assert.ok(show(`x ${text} y`).includes("[REDACTED]") && !show(`x ${text} y`).includes(text.slice(3, -3)), show(`x ${text} y`));
});

test("D: escapes inside an escape are opened in the order that gives the value", () => {
    const show = filter(`${PW}: ${WORD}`);
    // "&#x7%33;" would lose its last digit if the entity went first
    const half = [...WORD].map((c) => c.charCodeAt(0).toString(16)).map((h) => `&#x${h[0]}%${h.charCodeAt(1).toString(16)};`).join("");
    assert.equal(show(`x ${half} y`), "x [REDACTED] y");
});

test("A: the filter's own marks in a text part no value", () => {
    const show = filter(`${PW}: ${WORD}`);
    for (const mark of ["\uE003", "\uE004", "\uE005"])
        assert.ok(!show(`x ${WORD.slice(0, 6)}${mark}${WORD.slice(6)} y`).includes(WORD.slice(6)), JSON.stringify(mark));
});

test("B: an escaped value next to a letter is found", () => {
    for (const value of [WORD, SHORT]) {
        const show = filter(`${PW}: ${value}`);
        assert.ok(!show(`x id${percent(value)}k y`).includes(percent(value).slice(6)), value);
        // one letter of it is enough
        const first = `\\u00${hexOf(value[0])}${value.slice(1)}`;
        assert.ok(!show(`x id${first} y`).includes(value.slice(1)), first);
        const last = `${value.slice(0, -1)}\\x${hexOf(value.at(-1))}`;
        assert.ok(!show(`x ${last}k y`).includes(value.slice(0, -1)), last);
    }
});

test("F: line breaks that are escaped themselves join a value encoded twice", () => {
    const show = filter(`${PW}: ${WORD}`);
    const parts = cut(b64(b64(WORD)), 3);
    assert.ok(!shows(show, `x ${parts.join(encodeURIComponent("\n> "))} y`, parts));
});

test("C: a value encoded more often than the filter decodes is hidden, not shown", () => {
    const spaced = (s) => Buffer.from(s).toString("hex").match(/../g).join(" ");
    const show = filter(`${PW}: ${WORD}`);
    const text = spaced(spaced(spaced(spaced(spaced(WORD)))));
    assert.ok(!show(`x ${text} y`).includes(text.slice(100, 160)));
});

test("E: named entities, and base64 of the decomposed form, are found", () => {
    const value = "Größe-stein";
    for (const learned of [value, value.normalize("NFD")]) {
        const show = filter(`${PW}: ${learned}`);
        for (const text of ["Gr&ouml;&szlig;e-stein", b64(value.normalize("NFD")), b64(value.normalize("NFC"))])
            assert.equal(show(`x ${text} y`), "x [REDACTED] y", JSON.stringify([learned, text]));
    }
});

test("E: base64 of a decomposed value is found with letters in front, where it can't be decoded", () => {
    const show = filter(`${PW}: zörgen`);
    for (const form of ["NFC", "NFD"]) {
        const inside = b64("zörgen".normalize(form)).replace(/=+$/, "");
        assert.ok(!show(`x ab${inside} y`).includes(inside.slice(0, 8)), form);
    }
});

test("F: a value wrapped in a table is hidden cell by cell, and columns are not mixed", () => {
    const show = filter(`${PW}: ${WORD}`);
    const wrapped = show("| first | sword | alpha |\n| second | fishing | beta |");
    assert.ok(!/sword|fishing/.test(wrapped), wrapped);
    assert.ok(["first", "alpha", "second", "beta"].every((w) => wrapped.includes(w)), wrapped);
    const apart = "| one | fishing |\n| sword | two |";
    assert.equal(show(apart), apart);
});

test("C: a short value keeps the brackets that make it long enough", () => {
    const show = filter(`<${PW}>(ab12)</${PW}>`, `<${PW}>[x9y8]</${PW}>`);
    assert.equal(show("then (ab12) and [x9y8] again"), "then [REDACTED] and [REDACTED] again");
});

test("C: hex with a digit too many in front is read from both places", () => {
    const text = `a${Buffer.from(`${PW}=tadpoles and frogs`).toString("hex")}`;
    const shown = filter()(`x ${text} y`);
    assert.ok(shown.startsWith("x [REDACTED]") && shown.length < 18, shown);
});
