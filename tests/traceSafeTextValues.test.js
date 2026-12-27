"use strict";
// Which part of a removed stretch is remembered as the secret, and in which short or numeric forms.
const test = require("node:test");
const assert = require("node:assert");
const { createFilter, reveal } = require("../dist/trace/safeText.js");
const { scrubStrict } = require("../dist/trace/sensitive.js");

const PW = "pass" + "word";
const WORD = "swordfishing";
const SHORT = "hunter2";

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return (text) => reveal(f.text(text));
}

test("a value hidden in an attribute or a form field is remembered", () => {
    for (const log of [`<user name="bob" ${PW}="${WORD}"/>`, `<db pwd='${WORD}'>`, `POST /login?user=a&${PW}=${WORD}&x=1`, `grant_type=a&client_secret=${WORD}&scope=b`])
        assert.equal(filter(log)(`then ${WORD} again`), "then [REDACTED] again", log);
});

test("only the value is remembered, not the command or text around it", () => {
    for (const log of [`deploy --${PW} ${WORD} --host db1.internal --region eu2west && run4 tests`, `${PW}: ${WORD} --host db1.internal --region eu2west`,
        `DB_PASS=${WORD} # db1.internal in eu2west`, `${PW} = "${WORD}", "db1.internal", eu2west`]) {
        const show = filter(log);
        assert.equal(show(`then ${WORD} again`), "then [REDACTED] again", log);
        assert.equal(show("see db1.internal in eu2west and run4"), "see db1.internal in eu2west and run4", log);
    }
});

test("a passphrase that holds a flag, an operator or a quote is remembered whole", () => {
    const missed = [];
    const [head, tail] = ["marble7lantern", "granite4harbour"];
    for (const sep of [" -river ", " --river ", " # ", " > ", " | ", " && ", " ; ", " // ", "\" ", "\", "]) {
        const value = `${head}${sep}${tail}`;
        for (const log of [`<${PW}>${value}</${PW}>`, JSON.stringify({ [PW]: value }), `${PW}: ${value}`, `DB_PASSWORD=${value}`]) {
            // where the scrubber itself stops early there is nothing to remember
            if (scrubStrict(log).includes(tail))
                continue;
            const show = filter(log);
            if (show(`then ${value} again`).includes(tail))
                missed.push(log);
            // a part alone too, where quotes or a tag say how far the value goes
            if (/^[<{]/.test(log) && show(`then ${tail} again`).includes(tail))
                missed.push(`${log}: tail`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("C: a value printed as a list of byte numbers is found", () => {
    for (const value of [WORD, SHORT, "blue river stone"]) {
        const show = filter(`${PW}: ${value}`);
        const bytes = [...Buffer.from(value)];
        const hexed = bytes.map((b) => `0x${b.toString(16)}`);
        const texts = { buffer: JSON.stringify(Buffer.from(value)), lines: JSON.stringify(Buffer.from(value), null, 2), nested: JSON.stringify(JSON.stringify(Buffer.from(value))),
            python: `bytes([${bytes.join(", ")}])`, array: `Uint8Array(${bytes.length}) [\n  ${bytes.map((b) => String(b).padStart(3)).join(", ")}\n]`,
            c: `{ ${hexed.join(", ")} }`, java: `{(byte)${hexed.join(", (byte)")}}`, go: `[]byte{\n\t${hexed.join(",\n\t")},\n}` };
        for (const [name, text] of Object.entries(texts)) {
            const shown = show(`x ${text} y`);
            const middle = /(?:0x)?\w+,\s*(?:\(byte\))?(?:0x)?\w+/.exec(shown);
            assert.ok(shown.includes("[REDACTED]") && !middle, `${name}: ${shown}`);
        }
    }
    const numbers = "sizes 12, 40, 7, 99, 101, 32, 15, 8 and [1, 2, 3, 4, 5, 6, 7]";
    assert.equal(filter(`${PW}: ${WORD}`)(numbers), numbers);
});

test("C: a secret of four or five characters is remembered as a whole word", () => {
    for (const value of ["ab12", "a!7b", "x9Y2z", "A7#q", "k9?Lm"]) {
        for (const log of [`${PW}: ${value}`, JSON.stringify({ [PW]: value }), `DB_PASS="${value}"`]) {
            if (scrubStrict(log).includes(value))
                continue;
            const show = filter(log);
            assert.equal(show(`then ${value}, again (${value})`), "then [REDACTED], again ([REDACTED])", log);
            // "4f-a!7b-77" and "my_x9Y2z" are hidden by their shape alone, so what counts is that remembering adds nothing
            const other = `see x${value} ${value}z 4f-${value}-77 and my_${value}`;
            assert.equal(show(other), filter()(other), log);
            const plain = `see x${value} and ${value}z`;
            assert.equal(show(plain), plain, log);
        }
    }
    // a PIN and a plain word would blank ordinary text
    for (const value of ["1234", "blue", "Blue", "yes!", "10px", "utf8", "arm64", "v1.2"])
        assert.equal(filter(JSON.stringify({ [PW]: value }))(`then ${value} again`), `then ${value} again`, value);
});

test("both sides of a plan are remembered", () => {
    for (const log of [`~ ${PW} = "lantern-old" -> "marble-new"`, `~ ${PW} = "lantern-old" => "marble-new"`, `${PW}: lantern-old -> marble-new`, `~ ${PW}: 'lantern-old' \u2192 'marble-new'`]) {
        const show = filter(log);
        assert.equal(show("then marble-new or lantern-old again"), "then [REDACTED] or [REDACTED] again", log);
    }
});
