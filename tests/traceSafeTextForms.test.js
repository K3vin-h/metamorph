"use strict";
// Every way of writing a learned value, not single examples: encodings, pairs of them, splits and names.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets");
const { cpuTimed } = require("./_setup.js");
const { createFilter, reveal } = require("../dist/trace/safeText.js");

const b64 = (s) => Buffer.from(s).toString("base64");
const hex = (s) => Buffer.from(s).toString("hex");
const percent = (s) => [...Buffer.from(s)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
const uni = (s) => [...s].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
const hexEscape = (s) => [...s].map((c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
const decimal = (s) => [...s].map((c) => `&#${c.charCodeAt(0)};`).join("");
const hexEntity = (s) => [...s].map((c) => `&#x${c.charCodeAt(0).toString(16)};`).join("");

const ENCODINGS = { plain: (s) => s, percent, uni, hexEscape, decimal, hexEntity, base64: b64, hex };
const value = chars("forms", 28);
const word = "swordfishing";

function filterWith(secret) {
    const filter = createFilter();
    filter.learn(`client_secret=${secret}`);
    filter.seal();
    return (s) => reveal(filter.text(s));
}

const pieces = (s, n) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, "g"));
const leaks = (shown, secret) => [secret, ...Object.values(ENCODINGS).map((f) => f(secret))]
    .some((form) => form.length >= 8 && pieces(form, Math.max(8, Math.floor(form.length / 3))).some((p) => p.length >= 8 && shown.includes(p)));

test("a value written in one or two encodings is hidden", () => {
    const show = filterWith(value);
    const missed = [];
    for (const [a, f] of Object.entries(ENCODINGS)) {
        for (const [b, g] of Object.entries(ENCODINGS)) {
            const written = g(f(value));
            const shown = show(`before ${written} after`);
            const middle = written.slice(Math.floor(written.length / 2) - 12, Math.floor(written.length / 2) + 12);
            if (leaks(shown, value) || [written.slice(0, 24), middle, written.slice(-24)].some((p) => shown.includes(p)))
                missed.push(`${a} then ${b}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("base64 of JSON and JSON inside JSON are opened", () => {
    const show = filterWith(value);
    for (const written of [b64(JSON.stringify({ a: value })), b64(b64(JSON.stringify({ a: value }))), percent(b64(JSON.stringify([value]))),
        JSON.stringify(JSON.stringify(JSON.stringify({ a: value })))]) {
        const shown = show(`got ${written} ok`);
        assert.ok(!shown.includes(written.slice(4, 40)), written.slice(0, 40));
    }
});

test("a value split across text is hidden", () => {
    for (const secret of [value, word]) {
        const show = filterWith(secret);
        const [a, b, c] = pieces(secret, Math.ceil(secret.length / 3));
        const splits = {
            lines: `${a}\n${b}\n${c}`, indented: `${a}\n    ${b}\n    ${c}`, joined: `"${a}" + "${b}" + "${c}"`,
            continued: `"${a}" \\\n  "${b}${c}"`, bold: `${a}**${b}**${c}`, br: `${a}<br>${b}<br/>${c}`,
            tags: `<b>${a}</b><i>${b}</i>${c}`, zero: `${a}\u200b${b}\u200d${c}`, diff: `+${a}\n+${b}\n+${c}`,
            minus: `-${a}\n-${b}\n-${c}`, quoted: `> ${a}\n> ${b}\n> ${c}`, numbered: `1\t${a}\n2\t${b}\n3\t${c}`,
            entity: `${a}&#8203;${b}&#x200b;${c}`, shy: `${a}&shy;${b}&zwj;${c}`,
            comments: `// ${a}\n// ${b}\n// ${c}`, hashes: `# ${a}\n# ${b}\n# ${c}`, sql: `'${a}' || '${b}' || '${c}'`,
            dots: `"${a}" . "${b}" . "${c}"`, stars: `${a}*${b}*${c}`, table: `| ${a}\n| ${b}\n| ${c}`, array: `["${a}", "${b}", "${c}"]`, ansi: `${a}\x1b[1m${b}\x1b[0m${c}`,
        };
        for (const [name, written] of Object.entries(splits)) {
            const shown = show(`x ${written} y`);
            assert.ok(shown.includes("[REDACTED]") && !shown.includes(b) && !shown.includes(a), `${name} of ${secret}: ${shown}`);
        }
    }
});

test("a value with symbols written as named entities is hidden", () => {
    const secret = `${value.slice(0, 6)}@${value.slice(6, 12)}$${value.slice(12, 18)}_!${value.slice(18)}`;
    const written = secret.replace("@", "&commat;").replace("$", "&dollar;").replace("_", "&lowbar;").replace("!", "&excl;");
    const shown = filterWith(secret)(`before ${written} after`);
    assert.ok(shown.startsWith("before ") && shown.endsWith(" after") && !shown.includes(value.slice(6, 12)), shown);
});

test("a short word next to an escape of any kind is hidden", () => {
    const show = filterWith(word);
    for (const edge of ["%3D", "%2522", "\\u0022", "\\\\u003d", "\\x3d", "&#34;", "&#x22;", "&quot;", "&amp;", "\\n", "\\t"])
        assert.ok(!show(`a${edge}${word}${edge}b`).includes(word), edge);
});

test("names that hold secrets are recognised by their words, in any case style", () => {
    const names = ["walletMnemonic", "WALLET_SEED", "recovery-phrase", "wifiPsk", "HMAC", "sessionJwt", "admin.login", "dbPass",
        "userPw", "PIN", "otpSeed", "signingSalt", "APIKey", "clientSecretValue", "ghToken", "private_key_id"];
    for (const name of names) {
        for (const written of [`${name}=${word}`, `"${name}": "${word}"`, `${name}: ${word}`]) {
            const filter = createFilter();
            filter.learn(written);
            filter.seal();
            const shown = reveal(filter.text(`then ${word} again`));
            assert.strictEqual(shown, "then [REDACTED] again", written);
        }
    }
});

test("a login in base64 is learned wherever it stands", () => {
    const login = `deploy:${word}`;
    for (const source of [`{"auths":{"ghcr.io":{"auth":"${b64(login)}"}}}`, `//registry.example/:_auth=${b64(login)}`,
        `apiVersion: v1\nkind: Secret\ndata:\n  value: ${b64(word)}\n`, `echo ${b64(login)}`, `seen ${b64(b64(login))}`,
        `data:\n  .dockerconfigjson: ${b64(`{"auths":{"x":{"auth":"${b64(login)}"}}}`)}`]) {
        const filter = createFilter();
        filter.learn(source);
        filter.seal();
        assert.strictEqual(reveal(filter.text(`then ${word} again`)), "then [REDACTED] again", source);
        assert.ok(!reveal(filter.text(source)).includes(b64(login)), source);
    }
});

test("hostile text of 100,000 and 1,000,000 characters stays quick", () => {
    const show = filterWith(value);
    for (const unit of ["%25", "\\\\", "&amp;", "<a ", "** ", "+\n", "0x41 ", "QUJD", "a:", "key=", "\"k\": \"", "-p ", "machine a login b "]) {
        for (const size of [1e5, 1e6]) {
            const text = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
            const filter = createFilter();
            cpuTimed(size / 1e6 * 20000 + 3000, () => {
                filter.learn(text);
                filter.deny(text);
                filter.seal();
                reveal(filter.text(text));
                show(text);
            }, `${unit} ${size}`);
        }
    }
});

test("an encoded value that is split as well is hidden", () => {
    const half = (s) => [...Buffer.from(s)].map((b, i) => i % 2 ? String.fromCharCode(b) : `%${b.toString(16)}`).join("");
    const encodings = { percent, "percent twice": (s) => percent(percent(s)), uni, UNI: (s) => uni(s).toUpperCase(), decimal, "html entity": (s) => decimal(s).replace(/&/g, "&amp;"),
        "capitals in base64": (s) => b64(s.toUpperCase()), "base64 twice": (s) => b64(b64(s)), "spaced hex of base64": (s) => hex(b64(s)).match(/../g).join("-"),
        "0x bytes": (s) => hex(s).match(/../g).map((b) => `0X${b}`).join(","), "half percent of octal": (s) => half([...Buffer.from(s)].map((b) => `\\${b.toString(8).padStart(3, "0")}`).join("")) };
    const lines = (lead, end = "") => (parts) => parts.map((p, i) => `${typeof lead === "function" ? lead(i) : lead}${p}${end}`).join("\n");
    const splits = { lines: lines(""), indented: lines("    "), diff: lines("+"), quoted: lines("> "), hashes: lines("# "), numbered: lines((i) => `${i + 1}\u2192`), grep: lines((i) => `lib/x.py:${i + 40}:`),
        cells: lines("| name | ", " | note |"), box: lines("\u2502 ", " \u2502"), joined: (p) => p.map((x) => `"${x}"`).join(" + "), "joined lines": (p) => p.map((x) => `'${x}'`).join(" +\n  "),
        continued: (p) => p.join("\\\n"), octal: (p) => p.join("\\033[0m"), json: (p) => JSON.stringify(p.join("\n> ")) };
    const missed = [];
    for (const secret of [word, "zebra7", "blue-River-41", "Größe-stein"]) {
        const show = filterWith(`"${secret}"`);
        for (const [encoding, encode] of Object.entries(encodings)) {
            const parts = pieces(encode(secret), Math.ceil(encode(secret).length / 3));
            for (const [split, write] of Object.entries(splits)) {
                const shown = show(`saw\n${write(parts)}\nthere`);
                if (shown === "[hidden]" || shown.includes(parts[1]))
                    missed.push(`${secret}: ${encoding}, ${split}`);
            }
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("a text with escapes left after the last layer is hidden whole", () => {
    let text = "%41";
    for (let i = 0; i < 12; i++)
        text = `x ${encodeURIComponent(text)}`;
    assert.equal(filterWith(value)(text), "[hidden]");
});
