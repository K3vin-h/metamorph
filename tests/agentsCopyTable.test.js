// Holds the copy table in docs/contracts.md and the places of the fixture to each other.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const f = require("./_agentsCopies.js");

// The rows of the two copy tables: their row types and the field names in the second column.
function copyTable() {
    const doc = fs.readFileSync(path.join(__dirname, "..", "docs", "contracts.md"), "utf8");
    const section = doc.split("## Excluded agents: copied text")[1].split("\n## ")[0];
    const ticked = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    return section.split("\n").filter((line) => line.startsWith("| `")).map((line) => {
        const [, row, where] = line.split("|");
        const types = ticked(row);
        const at = types.includes("attachment") ? types.indexOf("attachment") : types.length;
        const fields = ticked(where).flatMap((token) => {
            const [, head, list, tail] = /^(.*)\{(.*)\}(.*)$/.exec(token) ?? [];
            return list ? list.split(",").map((part) => head + part + tail) : [token.replace(/^<([\w-]+).*>$/, "$1")];
        });
        return { kinds: [...types.slice(0, at), ...types.slice(at + 1).map((t) => `attachment:${t}`)], fields };
    });
}

test("the copy table and the fixture name the same places", () => {
    const table = copyTable();
    assert.ok(table.length > 10);
    const kind = (copy) => copy.place.split(" ")[0];
    // A tool name or a notice tag is in a place's note; every other field is a key path.
    const inNote = ["Agent", "SendMessage", "task-notification", "agent-message"];
    const has = (copy, field) => {
        const [, at, note = ""] = /^\S+ (\S+)(.*)$/.exec(copy.place);
        const text = inNote.includes(field) ? note : ` ${at}`;
        const word = field.replace(/[.[\]]/g, "\\$&");
        return new RegExp(`[ .(]${word}($|[.[ )])`).test(text);
    };
    for (const { kinds, fields } of table) {
        assert.ok(kinds.length && fields.length, `${kinds} ${fields}`);
        const places = f.COPIES.filter((c) => kinds.includes(kind(c)));
        for (const one of kinds)
            assert.ok(places.some((c) => kind(c) === one), `no place of ${one}`);
        for (const field of fields) {
            // Claude Code writes these on every row type of their table row.
            const each = field === "rendered[]" || field.startsWith("origin.") ? kinds : [null];
            // A place of `toolUseResult.x` is not also the place of `x`, when the row names both.
            const longer = fields.filter((other) => other.endsWith(`.${field}`));
            const own = (c) => has(c, field) && !longer.some((other) => has(c, other));
            for (const one of each)
                assert.ok(places.some((c) => (!one || kind(c) === one) && own(c)), `no place: ${one ?? kinds} ${field}`);
        }
    }
    for (const copy of f.COPIES) {
        assert.ok(table.some((r) => r.kinds.includes(kind(copy))
            && r.fields.some((field) => !inNote.includes(field) && has(copy, field))), `not in the table: ${copy.place}`);
    }
});
