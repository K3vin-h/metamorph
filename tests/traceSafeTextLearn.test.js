"use strict";
// What safeText learns and what it leaves alone, so that real sessions stay readable.
const test = require("node:test");
const assert = require("node:assert");
const { createHash } = require("node:crypto");
const { chars, leaks } = require("./_secrets.js");
const { cpuTimed } = require("./_setup.js");
const { createFilter, output } = require("../dist/trace/safeText.js");

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return f;
}

const out = (f, value) => JSON.parse(output({ v: f.text(value) })).v;

const ORDINARY_SETTINGS = [
    "NODE_ENV=production",
    "HOME=/home/dev",
    "PROJECT_ROOT=$(git rev-parse --show-toplevel)",
    'BUILD_DIR="${PROJECT_ROOT}/dist/client"',
    "DATABASE_HOST=db.internal.example.com",
    "APP_VERSION=2.14.0-beta.1",
    "REQUEST_TIMEOUT_MS=30000000",
    "PUBLIC_URL=https://app.example.com/dashboard",
    "GREETING=\"Hello there my friend\"",
    "COMMIT_SHA=776ed4e55f96c4666b96ea91d01ceafdad398de9",
    "SESSION_ID=550e8400-e29b-41d4-a716-446655440000",
    "RUNNER=node_modules/.bin/vitest",
    "const handler=createServerHandler(options)",
    "password: string",
    "token: undefined",
    "TOKEN_FILE=$(mktemp -t tokens.XXXXXX)",
];
const AFTERWARDS = [
    "The production build runs under /home/dev and git rev-parse --show-toplevel finds the root.",
    "Set it in dist/client, then check db.internal.example.com and https://app.example.com/dashboard.",
    "Version 2.14.0-beta.1 shipped from 776ed4e55f96c4666b96ea91d01ceafdad398de9 after 30000000 ms.",
    "Hello there, run node_modules/.bin/vitest: createServerHandler takes a string of options.",
    "Session 550e8400-e29b-41d4-a716-446655440000 left it undefined, and mktemp -t made the file.",
];

test("ordinary settings in a log leave later prose readable", () => {
    const f = filter(...ORDINARY_SETTINGS, ORDINARY_SETTINGS.join("\n"));
    for (const text of AFTERWARDS)
        assert.equal(out(f, text), text);
});

test("words of a phrase under a secret name are not learned one by one", () => {
    const f = filter(`pass${"word"}: ask Margaret before changing anything`);
    const text = "Margaret said changing anything before Friday is fine.";
    assert.equal(out(f, text), text);
    assert.equal(out(f, "it said: ask Margaret before changing anything"), "it said: [REDACTED]");
    const g = filter(`client_secret="the key is Zx81kQp4 for now"`);
    assert.equal(out(g, "typed Zx81kQp4 again"), "typed [REDACTED] again");
});

test("an ordinary name still gives away a value that looks like a key", () => {
    const value = chars("plain-name", 24);
    for (const setting of [`DEPLOY_VALUE=${value}`, `export DEPLOY_VALUE="${value}"`, "DEPLOY_VALUE=Zebra!Crossing9x"]) {
        const secret = setting.includes(value) ? value : "Zebra!Crossing9x";
        const shown = out(filter(setting), `then ${secret.slice(0, 12)} again`);
        assert.ok(!shown.includes(secret.slice(0, 8)), `${setting}: ${shown}`);
    }
});

test("a password inside a value under an ordinary name is still learned", () => {
    const word = "swordfishing";
    for (const setting of [`DATABASE_URL=postgres://admin:${word}@db.internal/app`, `CLIENT_ARGS=--pass${"word"}=${word}`,
        `REMOTE="https://deploy:${word}@git.example.com/x.git"`, `DB_PW=${word}`]) {
        const shown = out(filter(setting), `then ${word} again`);
        assert.equal(shown, "then [REDACTED] again", setting);
    }
});

test("a 40 character key with slashes is hidden, long paths are not", () => {
    const f = filter();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 50; i++) {
        const c = chars(`aws${i}`, 38, alphabet);
        const key = `${c.slice(0, 7)}/${c.slice(7, 20)}+${c.slice(20)}`;
        assert.ok(!leaks(out(f, `the key ${key} leaked`), key), key);
    }
    const paths = [
        "/home/dev/Projects/MyApp2/src/components/Button",
        "android/app/src/main/java/com/Example/myapp2/MainActivity",
        "node_modules/typescript4/lib/protocolTypes/sessionHandlers",
        "Library/Developer/Xcode/DerivedData/Runner/Build/Products/Debug",
        "src/app/api/v2/organizations/members/InviteUserDialog",
        ".git/objects/7a/3f9c1b2d4e5f60718293a4b5c6d7e8f901234567",
        "https://github.com/SomeOrg/SomeRepo2/blob/main/docs/GettingStarted",
    ];
    for (const path of paths)
        assert.equal(out(f, `see ${path} now`), `see ${path} now`);
});

test("a programming word or a label after \"password:\" is not learned", () => {
    const f = filter(`pass${"word"}: "required"`, `pass${"word"}: "optional"`, `client_secret="password"`);
    const text = "The password field is required, not optional.";
    assert.equal(out(f, text), text);
});

test("a value under a secret name is not read as NAME=value of its own", () => {
    const f = filter(`client_secret: "ab=swordfishing"`);
    assert.equal(out(f, "then ab=swordfishing again"), "then [REDACTED] again");
});

test("a long chain of names is not scrubbed once per name", () => {
    cpuTimed(5000, () => filter(`A_VALUE=${"a=".repeat(200000)}end`));
});

test("a long value that overlaps one before it is remembered to its own end", () => {
    const { createMemory } = require("../dist/trace/learned.js");
    const M = "[REDACTED]";
    const random = (n, seed) => Array.from({ length: n }, (_, i) => createHash("sha256").update(`${seed}${i}`).digest("base64url")).join("").slice(0, n);
    const one = random(36000, "a");
    // the same without its start, without its end, with another middle, with more behind it
    for (const other of [one.slice(9), one.slice(0, -20), one.slice(0, -5000), one.slice(0, 15000) + random(6000, "b") + one.slice(21000), one.slice(500) + random(15000, "c")]) {
        const memory = createMemory();
        for (const value of [one, other])
            memory.learn(`API_SECRET=${value}`, `API_SECRET=${M}`);
        for (const value of [one, other]) {
            // every eighth piece is remembered, so up to seven characters may be left at an edge
            for (let at = 0; at + 40 <= value.length; at += 977) {
                const left = memory.redact(value.slice(at, at + 40), () => false, M).split(M);
                assert.ok(left.length > 1 && left.every((rest) => rest.length < 8), `${other.length} ${at}`);
            }
        }
    }
});
