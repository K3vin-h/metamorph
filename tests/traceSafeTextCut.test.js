"use strict";
// Copies of a remembered value that were cut: its first, its last, and any other eight characters in a row.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets.js");
const { createFilter, reveal } = require("../dist/trace/safeText.js");

const PW = "pass" + "word";
const LETTERS = "abcdefghijkmnopqrstuvwxyz";
const SETS = { alnum: `${LETTERS.toUpperCase()}${LETTERS}23456789`, symbols: `${LETTERS.toUpperCase()}${LETTERS}23456789!@#$%^&*`,
    lowdigit: `${LETTERS}23456789`, manySymbols: `${LETTERS}23456789!@#$%^&*?+=~;:,.|_-(){}[]<>/`, hex: "0123456789abcdef" };
const VALUES = 200;

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return (text) => reveal(f.text(text));
}

// How many of the texts that `write` makes of each value still show the cut, as shares per row.
function shares(cutsOf, lengths = [10, 12, 16, 24, 40]) {
    const rows = {};
    for (const [name, set] of Object.entries(SETS)) {
        for (const length of lengths) {
            let shown = 0;
            let tried = 0;
            for (let k = 0; k < VALUES; k++) {
                const value = chars(`cut-${name}-${length}-${k}`, length, set);
                // digits only: its pieces would hide ordinary numbers
                if (!/\D/.test(value))
                    continue;
                const show = filter(JSON.stringify({ [PW]: value }));
                for (const [cut, text] of cutsOf(value)) {
                    tried += 1;
                    shown += show(text).includes(cut) ? 1 : 0;
                }
            }
            if (shown / tried >= 0.01)
                rows[`${name} ${length}`] = `${shown} of ${tried}`;
        }
    }
    return rows;
}

const SIZES = [8, 9, 12, 14, 20, 30];

test("the start and the end of a random value are hidden", () => {
    assert.deepStrictEqual(shares((value) => SIZES.filter((n) => n < value.length).flatMap((n) => {
        const [start, end] = [value.slice(0, n), value.slice(-n)];
        const dots = n % 4 === 0 ? "\u2026" : "...";
        return [[start, `Copied: ${start} ok`], [start, `Copied: ${start}${dots}`], [end, `ends in ${dots}${end}`]];
    })), {});
});

test("any eight characters in a row of a random value are hidden", () => {
    assert.deepStrictEqual(shares((value) => Array.from({ length: value.length - 7 }, (_, i) => [value.slice(i, i + 8), `then ${value.slice(i, i + 8)} again`]), [10, 16, 40]), {});
});

test("a copy in base64 or in a URL that was cut is hidden", () => {
    const b64 = (s) => Buffer.from(s).toString("base64");
    const cuts = (value) => {
        const forms = [b64(value), b64(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), encodeURIComponent(value)];
        return forms.flatMap((form) => [form.slice(0, 8), form.slice(0, 11), form.slice(0, 14), form.replace(/=+$/, "").slice(-8), form.slice(-12)].map((cut) => [cut, `x ${cut} y`]));
    };
    assert.deepStrictEqual(shares(cuts, [12, 16, 24, 40]), {});
});

test("a symbol at any place of a value does not open a gap", () => {
    const missed = [];
    for (const symbol of "!@#$%^&*?+=~;:,.|_-(){}[]<>/'") {
        for (let at = 0; at < 12; at++) {
            const value = chars("symbol", 12, SETS.lowdigit).split("").map((c, i) => i === at ? symbol : c).join("");
            const show = filter(JSON.stringify({ [PW]: value }));
            for (const cut of [value.slice(0, 8), value.slice(-8)]) {
                if (show(`then ${cut} again`).includes(cut))
                    missed[missed.length] = cut;
            }
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("a value made of words does not hide parts of other words", () => {
    const text = "The production database sits by the river, an internal connection to the harbour master with getUser and node_modules, on 2026-12-31T09:00 at 10.0.12.99, 1766570077, ********* with the api-key-name of aws-eu-db in /srv/x1/other or https://h.io/docs.";
    for (const value of ["Production-2024!", "river-connection", "internal_database_7", "getUserDataToken", "harbour-master.internal", "node_modules/express", "postgres-production-1",
        "2026-12-24T10:00", "10.0.12.7:5432", "**********", "1766570000", "/srv/x1/y2", "/srv/x1:/data", "api-key-id", "aws-eu-db-key-name", "BASE+\"/srv/node_modules/.bin", "https://h.io/v1/a2"])
        assert.equal(filter(JSON.stringify({ [PW]: value }))(text), text, value);
    const call = "call (\"node_nr\", 5)";
    assert.equal(filter(`DB_PASS=("node_name",)`)(call), call);
});

test("a date or a ruler inside a random value stays readable elsewhere", () => {
    for (const value of ["qz-20241012-x7k9", "x7k9========q2w8z", "q7z2026-12-24k9x"]) {
        const show = filter(JSON.stringify({ [PW]: value }));
        const text = "on 20241012 and 2026-12-24\n========\nend";
        assert.equal(show(text), text, value);
        assert.equal(show(`then ${value} again`), "then [REDACTED] again");
    }
});

test("a random value that starts like shell code, or holds few letters, is hidden cut as well", () => {
    for (const value of ["$(h9d2tgfp7w", "${7x!q9d2t", "(|/-[.pmfd", "/=[~|pwqxk"]) {
        const show = filter(JSON.stringify({ [PW]: value }));
        assert.ok(!show(`then ${value.slice(0, 8)} again`).includes(value.slice(0, 8)), value);
        assert.ok(!show(`then ${value.slice(-8)} again`).includes(value.slice(-8)), value);
    }
    const code = "then mktemp and $HOME or mktemp -d";
    assert.equal(filter(`${PW}: $(mktemp)`, `${PW}: \${HOME}/x`)(code), code);
});
