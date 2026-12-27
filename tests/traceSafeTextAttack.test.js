"use strict";
// Ways round the filter that a security review found, and the speed of hostile text.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets.js");
const { cpuTimed } = require("./_setup.js");
const { createFilter, output, reveal } = require("../dist/trace/safeText.js");
const { lineMatcher } = require("../dist/trace/privacy.js");
const { scrubStrict } = require("../dist/trace/sensitive.js");
const { createMemory } = require("../dist/trace/learned.js");

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return f;
}

const out = (f, value) => reveal(f.text(value));
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const PW = "pass" + "word";

// `later` must not show `secret` once `log` has been learned.
function gone(log, secret, later = `then ${secret} again`) {
    const shown = out(filter(log), later);
    assert.ok(shown !== "[hidden]" && !shown.includes(secret), `${log} -> ${shown}`);
}

test("H1: a base64 run full of the start of a secret is filtered in linear time", () => {
    const value = chars("h1", 40);
    const memory = createMemory();
    memory.learn(`client_secret=${value}`, scrubStrict(`client_secret=${value}`));
    const unit = `${b64(value).slice(0, 8)}Zq`;
    const hostile = unit.repeat(Math.floor(1e6 / unit.length));
    const shown = cpuTimed(4000, () => memory.redact(hostile));
    assert.ok(!shown.includes(unit.slice(0, 8)), shown.slice(0, 80));
});

test("H2: an escape in front of a word is a word edge", () => {
    for (const value of ["swordfishing", "hunter2"]) {
        const f = filter(`${PW}: ${value}`);
        for (const text of [`login%3D${value}%26go%3D1`, `?q=use%20${value}%20now`, `\\u0022${value}\\u0022`,
            `a\\x3d${value}&b`, `say%22${value}%22`, `line\\n${value}\\n`])
            assert.ok(!out(f, text).includes(value), `${text} -> ${out(f, text)}`);
    }
});

test("H3: base64 credentials under a secret name are learned decoded", () => {
    const word = "swordfishing";
    const pair = b64(`deploy:${word}`);
    for (const log of [`{"auths":{"ghcr.io":{"auth":"${pair}"}}}`, `//registry.example.com/:_auth=${pair}`,
        `data:\n  ${PW}: ${b64(word)}`, `data:\n  ${PW}: ${b64(`${word}\n`)}`, `Authorization: Basic ${pair}`])
        gone(log, word);
});

test("H4: a lowercase password inside a larger removed stretch is not lost", () => {
    const one = "swordfishing";
    const two = "blue-river-stone";
    gone(`Server=db;User Id=sa;Password=${one};Encrypt=true`, one);
    gone(`DB_CONNECTION="Server=db;User Id=sa;Password=${two};Encrypt=true"`, two);
    gone(`url?${PW}=${one}&next=1`, one);
    for (const secret of [one, two]) {
        gone(JSON.stringify({ passwords: [one, two] }), secret);
        gone(JSON.stringify({ credentials: { user: "deploy", pw: secret } }), secret);
    }
    gone(JSON.stringify({ [PW]: { value: one } }), one);
    gone(JSON.stringify(JSON.stringify({ passwords: [one, two] })), two);
    gone(`Cookie: theme=dark; session=${two}; lang=en`, two);
    gone(`${PW}s: [${one}, ${two}]`, two);
    gone(`secrets = {${one}, ${two}}`, two);
    gone(`${PW}s:\n  - ${one}\n  - ${two}\nnext: 1\n`, two);
    // a clause of removed prose is not an item: it may stand again in harmless text
    const clause = `${PW}: ${one}, and then run the tests`;
    assert.ok(out(filter(clause), "we run the tests").includes("run the tests"), clause);
    gone(`Set-Cookie: sid=${two}; Path=/; Domain=example.com`, two);
    const f = filter(`Set-Cookie: sid=${two}; Path=/; Domain=example.com`);
    assert.equal(out(f, "see example.com"), "see example.com");
});

test("H5: names that hold secrets count as secret", () => {
    for (const name of ["MNEMONIC", "WALLET_SEED", "RECOVERY_PHRASE", "WIFI_PSK", "HMAC", "JWT_SIGNING", "ADMIN_LOGIN"])
        gone(`${name}=swordfishing`, "swordfishing");
});

test("M1: a NAME=value of a denied text is learned as a secret", () => {
    const f = createFilter();
    f.deny("DB_USER=swordfishing\nregion: blue-river-stone\nA=1 B=moonlighting\n");
    f.seal();
    for (const value of ["swordfishing", "blue-river-stone", "moonlighting"])
        assert.equal(out(f, `then ${value} again`), "then [REDACTED] again");
});

test("M2: the middle of a long denied line cannot be quoted", () => {
    const line = Array.from({ length: 200 }, (_, i) => `"k${i}":"v${i}"`).join(",");
    const f = createFilter();
    f.deny(line);
    f.seal();
    const matcher = lineMatcher();
    matcher.addLines(line);
    for (const at of [210, 700, 1234, line.length - 320]) {
        const quote = line.slice(at, at + 320);
        assert.equal(out(f, `it said ${quote}`), "[withheld: matches a deny rule]", String(at));
        assert.ok(matcher.quotes(quote), String(at));
    }
});

test("M3: a very large removed structure does not close the filter", () => {
    const secrets = { a: Array.from({ length: 9000 }, () => "swordfishing and blue river stones") };
    const log = JSON.stringify({ credentials: secrets });
    assert.ok(log.length > 3e5);
    const f = filter(log);
    assert.equal(out(f, "still here"), "still here");
    assert.ok(!out(f, "swordfishing and blue river stones").includes("swordfishing"));
});

test("M4: registry logins and .netrc lines are recognised", () => {
    const value = "swordfishing";
    for (const text of [`docker login -u me -p ${value}`, `podman login ghcr.io --username me -p=${value}`,
        `helm registry login r.example.com -u me -p '${value}'`, `docker login -p ${value} reg`,
        `machine api.example.com login me ${PW} ${value}`, `machine api.example.com\n  login me\n  ${PW} ${value}\n`,
        `echo "machine h.io login me ${PW} ${value}" >> ~/.netrc`, `machine h.io\n${PW} ${value}`]) {
        assert.ok(!scrubStrict(text).includes(value), `${text} -> ${scrubStrict(text)}`);
        gone(text, value);
    }
    for (const text of ["docker run -p 8080:80 web", "docker login --password-stdin", "enter your login and password here",
        "the machine is slow\npassword reset is broken"])
        assert.equal(scrubStrict(text), text);
});

test("M5: an output key is a short camelCase word", () => {
    const f = filter();
    assert.equal(output({ aLongerKeyName: f.text("x") }), '{"aLongerKeyName":"x"}');
    for (const key of ["Deploy", "a1", "swordfishing1", "a".repeat(32), "toJSON"])
        assert.throws(() => output({ top: { [key]: 1 } }), (err) => err instanceof TypeError
            && err.message.includes("top") && (key === "toJSON" || !err.message.includes(key)), key);
});

test("L1: a short value is found percent encoded and JSON escaped", () => {
    const value = "a1!b<c";
    const f = filter(`${PW}: ${value}`);
    for (const text of [encodeURIComponent(value), "a1%21b%3Cc", "a1%21b%3cc", "a1\\u0021b\\u003cc"])
        assert.equal(out(f, `q ${text} q`), "q [REDACTED] q", text);
    const g = filter(`${PW}: 'a"b"c1'`);
    assert.equal(out(g, JSON.stringify({ x: 'a"b"c1' })), '{"x":"[REDACTED]"}');
});

test("L2: an option text() does not know gives nothing", () => {
    const f = filter();
    for (const options of [{ deny: true }, { Denied: true }, 1, "denied", [], true, { denied: undefined }, { denied: 0 },
        { denied: "" }, { denied: null }, { denied: {} }])
        assert.equal(reveal(f.text("x", options)), "[hidden]", JSON.stringify(options));
    assert.equal(reveal(f.text("x", { denied: false, max: 5, raw: null })), "x");
});

test("L3: a lone carriage return ends a line for learning", () => {
    gone(`first\r${PW}: swordfishing\rthird`, "swordfishing");
    const f = createFilter();
    f.deny("DB_USER=swordfishing\rregion: blue-river-stone");
    f.seal();
    assert.equal(out(f, "then blue-river-stone"), "then [REDACTED]");
});

test("L4: the head of an encoded value does not stand at the end of a cut text", () => {
    const value = "/opt/quiet/harbor/lantern/under/the/pier";
    const f = filter(`client_secret="${value}"`);
    const encoded = [...value].map((c) => "%" + c.charCodeAt(0).toString(16)).join("");
    const head = "word ".repeat(39980);
    const shown = out(f, `${head}${encoded} ${"tail ".repeat(100)}`);
    assert.ok(!shown.includes(encoded.slice(0, 30)), shown.slice(-200));
});

test("200 learned values against 200,000 characters stays fast", () => {
    const values = Array.from({ length: 200 }, (_, i) => chars(`perf${i}`, 40));
    const f = filter(...values.map((value) => `client_secret=${value}`));
    const prose = "the agent read a file and wrote another one ".repeat(4600).slice(0, 200000);
    const hostile = `${values[0].slice(0, 7)} `.repeat(25000);
    const same = filter(...Array.from({ length: 200 },
        (_, i) => `client_secret="/srv/shared/${String(i).padStart(4, "0")}/place"`));
    cpuTimed(2000, () => {
        assert.equal(out(f, prose), prose);
        out(f, hostile);
        out(f, `${prose.slice(0, 199000)} ${values[7]}`);
        out(same, "/srv/sha".repeat(25000));
    });
});
