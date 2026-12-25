"use strict";
// A secret with quotes in it, written as each language writes it, on each carrier: all of it goes.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict } = require("../dist/trace/sensitive.js");
const { removed } = require("../dist/trace/keyShape.js");

const HEAD = "Zk4" + "mQ";
const TAIL = "rT9" + "xWb2";
const ENCODED = {
    shellSingle: `'${HEAD}'\\''${TAIL}'`,
    shellDouble: `"${HEAD}\\"${TAIL}"`,
    shellGlued: `'${HEAD}'"'"'${TAIL}'`,
    sqlDoubled: `'${HEAD}''${TAIL}'`,
    powershellTick: `"${HEAD}\`"${TAIL}"`,
    powershellDoubled: `"${HEAD}""${TAIL}"`,
    bare: `${HEAD}'${TAIL}`,
};
const CARRIERS = [(v) => `curl -u bob:${v} https://x.invalid`, (v) => `curl -u ${v.replace(/^(['"]?)/, "$1bob:")} https://x.invalid`,
    (v) => `tool --password ${v} --verbose`, (v) => `tool --password=${v}`, (v) => `mysql -u root -p${v} db`, (v) => `sshpass -p ${v} ssh host`,
    (v) => `redis-cli -a ${v} ping`, (v) => `docker login -u bob -p ${v}`, (v) => `openssl rsa -passin pass:${v} -in k`,
    (v) => `keytool -list -storepass ${v} -v`, (v) => `kubectl create secret generic s --from-literal=password=${v}`,
    (v) => `New-Thing -Password ${v} -Force`, (v) => `machine h login bob password ${v}`, (v) => `ALTER USER bob IDENTIFIED BY ${v};`,
    (v) => `password: ${v}`, (v) => `DB_PASSWORD=${v}`];

const shown = (text) => [HEAD, TAIL].some((part) => scrubStrict(text).includes(part));

test("a value that holds quotes is read to its true end", () => {
    const bad = [];
    for (const [dialect, value] of Object.entries(ENCODED))
        for (const carrier of CARRIERS) {
            const text = carrier(value);
            const twice = JSON.stringify({ command: JSON.stringify({ command: text }) });
            for (const form of [text, twice]) {
                if (shown(form))
                    bad.push(`${dialect}: ${form} -> ${scrubStrict(form)}`);
                removed(form, scrubStrict(form));
            }
        }
    assert.deepEqual(bad, []);
});

test("what follows the closing quote stays", () => {
    for (const text of [`tool --password '${HEAD}' --verbose`, `tool --password="${HEAD}" file.txt`, `{"password":"${HEAD}","user":"bob"}`,
        `<add password="${HEAD}"/>`, `f(password='${HEAD}').run()`, `password: "${HEAD}" # set`])
        assert.equal(scrubStrict(text), text.replace(HEAD, "[REDACTED]"), text);
});
