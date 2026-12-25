"use strict";
// Codes listed under a heading, values of a Kubernetes Secret, output of a command that prints a secret, and
// ordinary text near such things that stays.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict, scrubValueStrict } = require("../dist/trace/sensitive.js");
const { removed } = require("../dist/trace/keyShape.js");

const W = "sword" + "fishing";
const C = "48" + "21-99" + "07";
const D = "Q7KD" + "-M2PX";
const hidden = (cases) => {
    const bad = [];
    for (const [text, secret = W] of cases) {
        const got = scrubStrict(text);
        if (got.includes(secret))
            bad.push(`${text} -> ${got}`);
        removed(text, got);
    }
    assert.deepEqual(bad, []);
};
const kept = (texts) => assert.deepEqual(texts.filter((t) => scrubStrict(t) !== t).map((t) => `${t} -> ${scrubStrict(t)}`), []);

test("recovery, backup, alarm, door and SIM codes", () => {
    hidden([
        [`Recovery codes:\n${C}\n${D}\n`, C], [`Backup codes\n\n1. ${C}\n2. ${D}\n`, D], [`## 2FA backup codes\n- ${C}\n- ${D}`, D],
        [`recovery codes: ${D} ${C}`, C], [`Your one-time codes:\n${D}    ${C}\n`, C], [`Alarm code: ${"73" + "91"}`, "73" + "91"],
        [`Door PIN ${"55" + "02"}`, "55" + "02"], [`SIM PUK: ${"1029" + "3847"}`, "1029" + "3847"], [`alarm:\n  code: ${"73" + "91"}\n`, "73" + "91"],
        [`front_door:\n  keypad:\n    code: "${"73" + "91"}"\n`, "73" + "91"], [`safe:\n  combination: ${"12-" + "34-56"}`, "12-" + "34-56"],
        [`Wiederherstellungscodes:\n${C}\n`, C], [`Коды восстановления:\n${C}\n`, C],
    ]);
    kept(["exit code: 1", "status code: 4821", "error:\n  code: 4821\n", "Backup completed\n2026-12-24\n", "recovery code paths are tested\nsee recovery.js"]);
});

test("every value of a Kubernetes Secret", () => {
    hidden([
        [`apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  host: db1\n  anything: ${W}\n`],
        [`kind: Secret\ndata:\n  x: ${"c3dvcmRm" + "aXNo"}\ntype: Opaque\n`, "c3dvcmRm" + "aXNo"],
        [`{"apiVersion":"v1","kind":"Secret","data":{"blob":"${W}"}}`], [JSON.stringify({ kind: "Secret", stringData: { n: W } }, null, 2)],
    ]);
    assert.ok(!JSON.stringify(scrubValueStrict({ kind: "Secret", stringData: { n: W } })).includes(W));
    kept(["kind: ConfigMap\ndata:\n  anything: swordfishing\n"]);
});

test("names ending in AUTH, a key of several words, a string that goes on, and printed secrets", () => {
    hidden([
        [`SMTPAUTH: ${W}`], [`service role key: ${W}`], [`password = "abc" +\n  "${W}"`], [`secret: 'abc' . '${W}'`],
        [`password:\n  # from the vault\n  # rotated\n  ${W}\n`], [`gcloud secrets versions access latest --secret=db\n${W}\n`],
        [`$ vault kv get -field=value secret/db\n${W}`], [`kubectl get secret db -o jsonpath='{.data.p}' | base64 -d\n${W}\n`],
        [`aws secretsmanager get-secret-value --secret-id db --query SecretString --output text\n${W}\n`],
    ]);
});

test("ordinary text near secrets stays", () => {
    kept(['{"login": "anna", "id": 4}', "Login: anna", "authenticationMiddleware: requireAuth",
        "const authenticationMiddleware = require('./mw');", "tokenExpirationSeconds: 3600", "AccessKeyId: AKIDEXAMPLE",
        "API_KEY=your-api-key-here", "SECRET_KEY=xxx", "DATABASE_URL=postgres://localhost:5432/app",
        "AUTH_URL=http://localhost:3000"]);
    hidden([[`{"login": "bob", "password": "x1", "note": 1}`, `"bob"`], [`login: ${"Xq7" + "!mLp9Rk2"}`, "Xq7" + "!mLp9Rk2"]]);
});
