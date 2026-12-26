"use strict";
// sessionFolders passes over lines without parsing them. These folders decide which rules apply, so the answer must be
// the one that parsing every line gives.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { sessionFolders } = require("../dist/trace/findSession.js");
const { openSession, linesOf } = require("../dist/trace/readSession.js");

const MAX_FOLDERS = 501;
const TOO_LONG = 50 * 1024 * 1024 + 1;

// What sessionFolders did before: every line is parsed.
async function parsedFolders(mainFile) {
    const found = new Set();
    let isFirstUnknown = false;
    const handle = await openSession(mainFile);
    try {
        for await (const line of linesOf(handle)) {
            if (!line.trim())
                continue;
            let row;
            try {
                row = JSON.parse(line);
            }
            catch {
                row = null;
            }
            const isRow = typeof row === "object" && row !== null && !Array.isArray(row);
            const cwd = isRow ? row.cwd : undefined;
            if (typeof cwd === "string" && path.isAbsolute(cwd)) {
                if (found.size < MAX_FOLDERS)
                    found.add(cwd);
            }
            else
                isFirstUnknown ||= found.size === 0 && (!isRow || cwd !== undefined);
        }
    }
    finally {
        await handle.close();
    }
    return isFirstUnknown ? [undefined, ...found] : [...found];
}

// mulberry32: the same rows on every run.
function dice(seed) {
    let state = seed;
    const next = () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { chance: (p) => next() < p, pick: (list) => list[Math.floor(next() * list.length)], below: (n) => Math.floor(next() * n) };
}

const FOLDERS = ["/a", "/ab", "/a/b", "/a\"b", "/a\\", "/a\\\"", "/é/日本", "/\ud800", "/u", "/a,\"cwd\":\"/b", "/", "/a ", "/\n", "/\u2028", "/a:", "/cwd"];
const KEYS = ['"cwd"', '"cwd"', '"cwd"', '"cwd"', '"cwd"', '"cwd"', '"\\u0063wd"', '"cw\\u0064"', '"CWD"', '"cwd "', '"\\"cwd"', '"x\\"cwd\\""', '"__proto__"'];
const COLONS = [":", ":", ":", ":", ":", " :", ": ", "\t:\t", "", "::"];
const ODD = ['"a"', '""', "null", "7", "{}", '["/a"]', "true", '"cwd"', '"\\"cwd\\":\\"/z\\""', '"cwd\\":\\"/z"'];

function hostileLog(d) {
    // Few of them, so that most rows name one that was seen before.
    const own = Array.from({ length: 1 + d.below(3) }, () => d.pick(FOLDERS));
    const folder = () => {
        const text = JSON.stringify(d.chance(0.85) ? d.pick(own) : d.pick(FOLDERS));
        return d.chance(0.9) ? text : d.pick([text.replace("/", "\\/"), text.replace("/", "\\u002f"), text.slice(0, -1), `${text}x`, `${text}"`]);
    };
    const value = (depth) => d.chance(0.75) ? folder()
        : depth < 2 && d.chance(0.5) ? d.pick([object(depth + 1), `[${object(depth + 1)}]`]) : d.pick(ODD);
    const member = (depth) => d.chance(0.3) ? `"text":${value(depth)}` : d.pick(KEYS) + d.pick(COLONS) + value(depth);
    const object = (depth) => `{${Array.from({ length: d.below(4) }, () => member(depth)).join(d.pick([",", ",", ",", " , ", ",,"]))}}`;
    const line = () => {
        const text = d.chance(0.93) ? object(0) : d.pick(["", "  ", "null", "[]", '"cwd":"/a"', `[${object(0)}]`, "\ufeff{}", '{"cwd":"/a"', '"cwd"']);
        return d.chance(0.92) ? text
            : d.pick([text.slice(0, d.below(text.length + 1)), text.slice(d.below(text.length + 1)), `\ufeff${text}`, `${text}\r`, `${text}}`, ` ${text} `, text + text]);
    };
    // Mostly a sound first row, since the lines after it are the ones that can be passed over.
    const first = d.chance(0.8) ? [`{"cwd":${JSON.stringify(own[0])}}`] : [];
    return [...first, ...Array.from({ length: 1 + d.below(20) }, line)].join("\n");
}

const inFile = async (run) => {
    const top = mkTemp("mm-folders-");
    const file = path.join(top, "log.jsonl");
    try {
        return await run((content) => {
            fs.writeFileSync(file, content);
            return file;
        });
    }
    finally {
        rmTemp(top);
    }
};
const outcome = (run, file) => run(file).then((folders) => ({ folders }), (err) => ({ error: err.message }));
const same = async (file, what) => {
    const expected = await outcome(parsedFolders, file);
    assert.deepStrictEqual(await outcome(sessionFolders, file), expected, what);
    return expected;
};

test("sessionFolders gives what parsing every line gives, over 1,000 hostile logs", { timeout: 120000 }, () => inFile(async (write) => {
    const d = dice(20261226);
    const seen = { several: 0, unknown: 0 };
    for (let i = 0; i < 1000; i++) {
        const log = hostileLog(d);
        const { folders } = await same(write(log), JSON.stringify(log));
        seen.several += folders.filter(Boolean).length > 1;
        seen.unknown += folders.length > 0 && folders[0] === undefined;
    }
    // The logs are worth something only when they reach both answers often.
    assert.ok(seen.several > 300 && seen.unknown > 100, JSON.stringify(seen));
}));

test("each way to name another folder after the first one is seen", () => inFile(async (write) => {
    const first = '{"cwd":"/a"}\n';
    for (const [line, folders] of [
        ['{"cwd":"/b"}', ["/a", "/b"]],
        ['{"cwd" : "/b"}', ["/a", "/b"]],
        ['{"\\u0063wd":"/b"}', ["/a", "/b"]],
        ['{"cwd":"/a","\\u0063wd":"/b"}', ["/a", "/b"]],
        ['{"cwd":"/a","cwd":"/b"}', ["/a", "/b"]],
        ['{"cwd":"/b","cwd":"/a"}', ["/a"]],
        ['{"cwd":"/ab"}', ["/a", "/ab"]],
        ['{"cwd":"\\/b"}', ["/a", "/b"]],
        ['{"cwd":"/a\\"b"}', ["/a", '/a"b']],
        ['{"x":{"cwd":"/a"},"cwd":"/b"}', ["/a", "/b"]],
        ['{"x":{"cwd":"/b"},"cwd":"/a"}', ["/a"]],
        ['{"x":"cwd","cwd":"/b"}', ["/a", "/b"]],
        ['{"cwd":"/b"', ["/a"]],
        ['{"cwd":"/b"}\r', ["/a", "/b"]],
    ]) {
        const file = write(first + line);
        assert.deepStrictEqual(await sessionFolders(file), folders, line);
        await same(file, line);
    }
}));

test("many folders, text across two reads and a line that is too long end the same way", { timeout: 60000 }, () => inFile(async (write) => {
    const many = Array.from({ length: 1100 }, (_, i) => `{"cwd":"/f${i % 550}"}`).join("\n");
    await assert.rejects(sessionFolders(write(many)), { reason: "blocked" });
    const most = Array.from({ length: 1100 }, (_, i) => `{"cwd":"/f${i % MAX_FOLDERS}"}`).join("\n");
    assert.strictEqual((await same(write(most), "most")).folders.length, MAX_FOLDERS);
    // The reads are 1 MiB each: a two-byte letter, and the key, at every place around that edge.
    for (let i = 0; i < 24; i++) {
        const head = '{"cwd":"/é"}\n{"text":"';
        const fill = "x".repeat(1024 * 1024 - Buffer.byteLength(head) - i);
        for (const name of ["/é", "/éé"])
            await same(write(`${head}${fill}","cwd":"${name}"}`), `${i} ${name}`);
    }
    const { error } = await same(write(`{"cwd":"/a"}\n${"x".repeat(TOO_LONG)}`), "too long");
    assert.match(error, /over 50 MB/);
}));

test("nothing is read past the first excluded folder, an unknown one too", () => inFile(async (write) => {
    const until = async (log, excluded) => {
        const asked = [];
        const isExcluded = (folder) => {
            asked.push(folder);
            return excluded.includes(folder);
        };
        return [await sessionFolders(write(log), isExcluded), asked];
    };
    const log = '{"cwd":"/a"}\n{"cwd":"/b"}\n{"cwd":"\\/a"}\n{"cwd":"/c"}\n';
    assert.deepStrictEqual(await until(log, ["/a"]), [["/a"], ["/a"]]);
    assert.deepStrictEqual(await until(log, ["/b"]), [["/a", "/b"], ["/a", "/b"]]);
    assert.deepStrictEqual(await until(log, []), [["/a", "/b", "/c"], ["/a", "/b", "/c"]]);
    // A damaged row first: that folder is asked about as undefined, once.
    assert.deepStrictEqual(await until(`{"cwd\n{"cwd\n${log}`, [undefined]), [[undefined], [undefined]]);
    assert.deepStrictEqual(await until(`{"cwd\n{"cwd\n${log}`, ["/b"]), [[undefined, "/a", "/b"], [undefined, "/a", "/b"]]);
}));

test("a line that names no other folder is not parsed", (t) => inFile(async (write) => {
    const file = write('{"cwd":"/a","text":"no \\"cwd\\" here"}\n'.repeat(500) + '{"cwd":"/b"}\n' + '{"x":1}\n{"cwd":"/b"}\n'.repeat(500));
    const parse = t.mock.method(JSON, "parse");
    assert.deepStrictEqual(await sessionFolders(file), ["/a", "/b"]);
    assert.strictEqual(parse.mock.callCount(), 2);
}));
