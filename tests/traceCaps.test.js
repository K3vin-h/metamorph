"use strict";
// The caps on what one log may hold, apart from the other tests because these logs take long to write and read.
const test = require("node:test");
const assert = require("assert");
const { readLog } = require("../dist/trace/factsLog.js");
const { world } = require("./_traceFixture.js");

// Rows that hold no call: steps are what is kept of them, and hashes of the rows.
for (const [what, most, row] of [
    ["steps", 200000, (i) => `{"type":"user","message":{"content":"${i}"}}`],
    ["rows", 500000, (i) => `{"type":"system","uuid":"${i}"}`]]) {
    test(`a log with too many ${what} and no calls is not read in full`, () => world(async (w) => {
        const read = (count) => readLog(w.log(w.main, Array.from({ length: count }, (_, i) => row(i))), { isMain: true });
        // The row after the last that is kept says it: the steps of a row are counted before the next one.
        assert.strictEqual((await read(most + 1)).isOver, true);
        // Half a million rows take long to read twice.
        if (what === "steps")
            assert.strictEqual((await read(most)).isOver, false);
    }));
}
