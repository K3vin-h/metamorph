"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { cpuTimed } = require("./_setup.js");
const { passwordShaped, hidePasswords } = require("../dist/trace/passwordShape.js");

// Made-up values, joined at run time so no scanner takes them for real ones.
const j = (...parts) => parts.join("");

const SECRETS = {
    "symbols": [j("Kx9#mP", "2qL!vR"), j("t7$wz", "&q1*ne"), j("hN4^", "bQ?8s~Ld"), j("zq8+kf=3", "vx.pt"), j("Wm!2", "rT@9y"), j("tower<&", "|lamp"), j("/Kx9#mP", "2qL!vR"), j("Kx9#mP\\d", "2qL!vR"), j("%aKx-9", "#P2+qL!"), j("k82w@65br", ".n9"), j("xT*my0)", "eDYuk|)Q"), j("密码是Kx9#mP", "2qL")],
    "letters and digits": [j("k3J9fQ2m", "XaTz"), j("q7hzk2rt", "mw9pvx4d"), j("Zr8vN1qw", "Ke5T"), j("qhzkrt", "mw7pvx"), j("auF1jX", "souubL")],
    "people": [j("Summer", "2024!"), j("P@ssw", "0rd"), j("Tr0ub4", "dor&3"), j("Пароль", "2024!"), j("Frühling-sonne", "-1672!"), j("monkey%", "1304"), j("tiger-lamp", "-42"), j("Berlin", "_386"), j("café*", "261"), j("Москва&", "Frühling791"), j("Cloud", "1363*"), j("F4lc", "0n_9"), j("zamek@", "7976"), j("ouragan.ñandú", ".370"), j("Berlin", "2024?")],
    "blocks": [j("a8f3k-", "92jd1"), j("QW4R-MG7H-", "J5C2-ODY0"), j("by0o-v1ix-", "k2m9-zz4t")],
};

const PLAIN = ["getUserById2", "int32Array", "base64url", "sha256sum", "MAX_RETRIES_3", "node-v18.20.8-linux-arm64", "claude-opus-4",
    "2026-12-24", "11:13:19Z", "^18.2.0", "lodash@4.17.21", "@types/node@20.1.0", "1920x1080", "./src/v2/index.ts", "https://example.com/a?b=2",
    "user.name+tag@example.co", "192.168.0.1:8080", "fix/trace-low-risk", "owner/repo#123", "707e4b1", "#ff8800", "a+b2", "x*2", "i++",
    "$var1", "#anchor2", "@scope/pkg2", "!important", "items[i+1]", "value??0", "%-5.2f", "en_US.UTF-8", "test_parses_v2_config",
    "postgres16?", "python3!", "AES-256-GCM", "3f2b8c1e-9d4a-4f6b-8a2c-1e5d7b9f0a3c", "a0123456789abcdef", "\\d{4}-\\d{2}", "[REDACTED]",
    "**kwargs2", "text-gray-500", "session\\n550e8400-e29b-41d4-a716-446655440000", "getX2", "OAuth2Client", "py3-none-any", "/tmp/mm-home-Xa9fQ2rT/agents", "0xedb88320;", "react@18.3.1", "k8s@1.29", "#!/usr/bin/env", "/^xterm-(ghostty|kitty)$/.test(x)", "%Y-%m-%dT%H:%M:%S", "/usr/lib/python3.12"];

for (const [name, secrets] of Object.entries(SECRETS)) {
    test(`hides passwords: ${name}`, () => {
        for (const secret of secrets) {
            assert.ok(passwordShaped(secret), secret);
            for (const line of [`use ${secret} for it`, `"${secret}"`, `\`${secret}\`.`, `**${secret}**`, `(${secret})?`, `f(${secret}, 2)`,
                `[1, ${secret}]`, `--pin=${secret}`, `1. ${secret}\n2. next`])
                assert.ok(!hidePasswords(line).includes(secret), line);
        }
    });
}

test("leaves developer text alone", () => {
    for (const word of PLAIN)
        assert.strictEqual(hidePasswords(`see ${word} here`), `see ${word} here`);
});

test("punctuation behind a password goes with it", () => {
    assert.strictEqual(hidePasswords(`It is ${j("Kx9#mP2q", "LvR")}.`), "It is [REDACTED]");
});

test("hides codes set side by side or in a column", () => {
    for (const text of [j("X7K2 9QMP ", "4LD1 8ZRT"), j("4f7a9c2e\n8b1d3e5f\n", "9a0c7b2d"), j("1) 4f7a9c2e\n2) 8b1d3e5f\n3) ", "9a0c7b2d")])
        assert.ok(!/[0-9]/.test(hidePasswords(text).replace(/^\d\) /gm, "")), text);
});

test("hiding twice changes nothing", () => {
    const once = hidePasswords(`a ${j("Kx9#mP2q", "LvR")} b`);
    assert.strictEqual(hidePasswords(once), once);
});

test("stays linear", () => {
    for (const size of [1e5, 1e6]) {
        for (const unit of ["a1!", "(", "\"", "a-1-", "x9,", "a=", "f(", "aB3#", "ab12 ", "abc123\n", "!", "a@"]) {
            const text = unit.repeat(Math.ceil(size / unit.length));
            cpuTimed(size / 100, () => hidePasswords(text), `${unit} x ${size}`);
        }
    }
});

test("finds a password standing against a sentence in a script without spaces", () => {
    const secret = j("a8f3k-", "92jd1");
    for (const line of [`密码是postgres的${secret}`, `パスワードは${secret}です`, `รหัสคือ${secret}`])
        assert.ok(!hidePasswords(line).includes(secret), line);
});

test("a sign glued to a password does not keep it readable", () => {
    for (const sign of [">", "<", "=", ":", "|", "@", "(", "«", "【", "->", "~", "→"])
        for (const value of [j("Marmot", "3071"), j("marmot", "3071"), j("gecko", "3071")])
            for (const line of [`on ${sign}${value}? ~*`, `on ${sign}${value}! x`, `on ${value}?${sign} x`, `on ${sign}${value}* x`, `on %${value}? x`])
                assert.ok(!hidePasswords(line).includes(value), line);
});

test("a word with three digits before ? or * goes, a product with its year or port stays", () => {
    for (const value of [j("marmot", "3071?"), j("marmot", "3071*")])
        assert.ok(!hidePasswords(`is it ${value}`).includes("3071"), value);
    for (const word of ["postgres16?", "windows2019?", "postgres5432?", "uint256?", "server2022*"])
        assert.strictEqual(hidePasswords(`is it ${word}`), `is it ${word}`);
});

test("hides recovery codes in blocks of digits and hex", () => {
    const codes = [j("48213", "-90517"), j("11873", "-22954"), j("66120", "-00931")];
    for (const text of [j("x 48213", "-cd915 y"), j("x 46742", "-519cc y"), codes.join(", "), codes.join("\n"), `- ${codes.join("\n- ")}`, `1. ${codes.join("\n2. ")}`,
        j("4821 9051 ", "1187"), j("48219051\n11872295\n", "66120931")])
        assert.ok(!/\d{4}/.test(hidePasswords(text)), text);
    for (const text of ["2024-12-24", "1000-2000", "555-123-4567", "cafe-face", "pages 48213-90517 only"])
        assert.strictEqual(hidePasswords(text), text);
});

test("leaves pod names, integrity hashes and checksums readable", () => {
    const { createFilter, reveal } = require("../dist/trace/safeText.js");
    const filter = createFilter();
    filter.seal();
    const hex = (n) => "9f3a7c1e5b8d2046".repeat(8).slice(0, n);
    const base64 = (n) => "Qm9a+Zk3/Lp7XcVb2NwRt9".repeat(8).slice(0, n);
    for (const line of ["api-7d9f8b6c5-x2kqp", "payment-service-7d9f8b6c5-x2kqp 1/1", "pod/payment-gateway-worker-5b8c9d7f6b-zq4tn",
        "replicaset.apps/checkout-api-6d4f9c7b8d", `"integrity": "sha512-${base64(86)}==",`, `sha256-${base64(43)}=`,
        `golang.org/x/text v0.3.0 h1:${base64(43)}=`, `${hex(64)}  tool-1.2.3.tar.gz`, `${hex(32)} *setup.exe`,
        `SHA256 (disk.img) = ${hex(64)}`, `release.zip: ${hex(64)}`])
        assert.strictEqual(reveal(filter.text(line)), line);
    // the same letters and digits with nothing to vouch for them
    for (const line of [`token ${hex(64)} here`, `sha512-${base64(50)}`])
        assert.notStrictEqual(reveal(filter.text(line)), line);
});

const through = () => {
    const { createFilter, reveal } = require("../dist/trace/safeText.js");
    const filter = createFilter();
    filter.seal();
    return (text) => reveal(filter.text(text));
};
const b64 = (text) => Buffer.from(text).toString("base64");

test("markup glued to ordinary words is no password", () => {
    for (const line of ["see [the setup guide](docs/setup-2.md) first", "![Fig. 2](assets/fig-2_v3.png)", "as shown[^1] and[^note-2].",
        "**bold**text and **Step2**: run", "__Note__2 ~~old-v2~~new", "&lt;ann@example.org&gt;", "&quot;v2&quot; &amp;&amp; &lt;div&gt;",
        "<br/><hr/><h2>Step2</h2>", "<Button2 variant=\"primary\"/>", "\\textbf{Theorem2}: see \\ref{eq:energy2}", "and $x_{i+1}^2$",
        "[32m✓[0m built in 420ms", "@@ -1 +1 @@\n+items[i+1]\n-`v2`"])
        assert.strictEqual(hidePasswords(line), line);
});

test("a password inside markup is still hidden", () => {
    const secret = j("Marmot", "-3071!");
    for (const line of [`**${secret}**`, `**pw**${secret}`, `~~${secret}~~`, `[${secret}](docs/a.md)`, `[x](${secret})`, `![${secret}](a.png)`,
        `&quot;${secret}&quot;`, `&lt;${secret}&gt;`, `<b>${secret}</b>`, `<${secret}>`, `\\texttt{${secret}}`, `\\x1b[1m${secret}\\x1b[0m`,
        `@@ -1 +1 @@\n+${secret}`, `[^1]: ${secret}`, `<x9>${secret}</x9>`])
        assert.ok(!hidePasswords(line).includes(secret), line);
    for (const tagged of [j("a8f3k-", "92jd1"), j("k3J9fQ", "2mXaTz")])
        assert.ok(!hidePasswords(`<${tagged}>`).includes(tagged), tagged);
});

test("data URLs of a known type, digests with a name and base64 of plain words stay readable", () => {
    const full = through();
    const hex = (n) => "9f3a7c1e5b8d2046".repeat(8).slice(0, n);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    for (const line of [`<img src="data:image/png;base64,${png}"/>`, `![dot](data:image/png;base64,${png})`,
        "url(data:font/woff2;base64,d09GMgABAAAAAAcUAA4AAAAADHwAAAbBAAEAAAAAAAAAAAAA)", `sha256:${hex(64)}`, `node:20@sha256:${hex(64)}`,
        `ghcr.io/org/app@sha256:${hex(64)}`, `digest: sha512:${hex(128)}`,
        `payload: ${b64("Hello world, this is a plain message about the build")}`])
        assert.strictEqual(full(line), line);
    // no known file starts like this, the decoded words speak of a secret, or they are no words
    for (const line of [`data:image/png;base64,${b64(j("Kx9#mP2qL!vR", "7hzk2rtmw9"))}`, b64("the admin password is horse battery staple"),
        b64(`use ${j("Kx9#mP", "2qL!vR")} for the staging box`), b64(j("qhzk7rtmw2pv", "Xa9fQ2rTLm"))])
        assert.notStrictEqual(full(line), line);
});
