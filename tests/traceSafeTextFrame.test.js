"use strict";
// What the scrubber removes is remembered; the user, the host, the words and the names around it are not.
const test = require("node:test");
const assert = require("node:assert");
const { chars } = require("./_secrets.js");
const { createFilter, reveal } = require("../dist/trace/safeText.js");
const { scrubStrict } = require("../dist/trace/sensitive.js");
const { createMemory } = require("../dist/trace/learned.js");

const PW = "pass" + "word";
const WORD = "swordfishing";

function filter(...logs) {
    const f = createFilter();
    for (const log of logs)
        f.learn(log);
    f.seal();
    return (text) => reveal(f.text(text));
}

const all = (list) => assert.deepStrictEqual(list.filter(Boolean), []);

test("a value that its context gives away is remembered, whatever name stands before it", () => {
    all([WORD, "marble-lantern-7", "blue river stone"].flatMap((value) => [`<add key="Db${PW}" value="${value}"/>`, `<property name='${PW}' content='${value}' />`,
        `<input type="${PW}" id="x" value="${value}">`, `Field(name='${PW}', value='${value}')`, `{ name: "${PW}", value: "${value}" }`, `<entry key="api-secret" default="${value}"/>`].map((log) => {
        // what is not recognised can't be remembered
        if (scrubStrict(log).includes(value))
            return "";
        const shown = filter(log)(`then ${value} again`);
        return shown === "then [REDACTED] again" ? "" : `${log} -> ${shown}`;
    })));
});

test("the name of the secret can stand lines before its value, and is no name of its neighbours", () => {
    const long = `class="${"wide field ".repeat(20)}"`;
    all([`<input\n  type="${PW}"\n  id="x"\n  value="${WORD}"\n>`, `<add\n  key="Db${PW}"\n  value="${WORD}"/>`, `Field(\n  name='${PW}',\n  value='${WORD}')`, `<input type="${PW}" ${long} value="${WORD}">`,
        `<input name="city" value="${WORD}">\n<input type="${PW}" name="city" value="${WORD}">`].map((log) => {
        assert.ok(!scrubStrict(log).endsWith(`"${PW}" name="city" value="${WORD}">`), log);
        const shown = filter(log)(`then ${WORD} again`);
        return shown === "then [REDACTED] again" ? "" : `${log} -> ${shown}`;
    }));
    // the same words before the same value, and only once the name of a secret in front of them
    const same = `node ${"--steps ".repeat(10)}VALUE="${WORD}"`;
    assert.equal(filter(`${same}\nAUTH_METHOD=${PW} ${same}`)(`then ${WORD} again`), "then [REDACTED] again");
    const text = "db.internal.example.com answered harbour_app from Amsterdam";
    for (const log of [`PG${PW.toUpperCase()}=${WORD} PGHOST=db.internal.example.com PGUSER=harbour_app psql`, `docker run -e DB_${PW.toUpperCase()}=${WORD} -e DB_HOST=db.internal.example.com app`,
        `<input type="${PW}" value="${WORD}">\n<input name="city" value="Amsterdam">`, `x="${WORD}"\nHOST=db.internal.example.com`, `y=1 X="harbour_app"`])
        assert.equal(filter(log)(text), text, log);
});

test("settings beside the word for a password, and the other attributes of its field, are not remembered", () => {
    const text = "app.example.com/dashboard in Amsterdam-Noord uses rounded-md, /assets/harbour.png and outlined-large";
    for (const log of [`DB_${PW.toUpperCase()}=${WORD}\nBANNER_TEXT="Amsterdam-Noord"`, `GRANT_TYPE=${PW}\nAPP_URL=https://app.example.com/dashboard\nCITY="Amsterdam-Noord"`, `AUTH_METHOD=${PW} APP_URL=app.example.com/dashboard CITY="Amsterdam-Noord" node app`,
        `<Input\ntype="${PW}"\nclassName="rounded-md"\nsrc="/assets/harbour.png"\nvariant="outlined-large"\n/>`])
        assert.equal(filter(log)(text), text, log);
    assert.equal(filter(`<input\ntype="${PW}"\nvalue="${WORD}"\n>`)(`${text} ${WORD}`), `${text} [REDACTED]`);
});

test("a value in joined strings or in JSON inside JSON is remembered whole", () => {
    for (const log of [`${PW} = "marble-lan" +\n    "tern-7x"`, `$${PW} = 'marble-lan' .\n 'tern-7x';`, `${PW} := "marble-lan" + "tern-7x"`, `local ${PW} = "marble-lan" ..\n  "tern-7x"`, `${PW} = "marble-lan" & _\n  "tern-7x"`, `${PW} = 'marble-lan' // \n 'tern-7x'`, `${PW} = 'marble-lan' \\\n    'tern-7x'`]) {
        const show = filter(log);
        assert.equal(show("then marble-lantern-7x again"), "then [REDACTED] again", log);
        assert.ok(!show(log).includes("tern-7x"), show(log));
    }
    for (const log of [`${PW}: "sword\\\n  fishing"`, `${PW}="sword\\\r\n\tfishing"`])
        assert.equal(filter(log)("then swordfishing again"), "then [REDACTED] again", log);
    // a long chain of them, deep in a text; in syllables, so that it does not look random by itself
    const long = chars("chain", 3000, "bdfgklmnprstvz").replace(/./g, (c, i) => c + "aeiou"[(i * 7 + (i >> 3)) % 5]);
    const chain = `${"x = '/';\n".repeat(900)}client_secret = "${long.match(/.{60}/g).join("\" +\n    \"")}"`;
    const cut = filter(chain);
    for (const from of [30, 2950, 5790])
        assert.ok(!cut(`then ${long.slice(from, from + 200)} again`).includes(long.slice(from + 80, from + 120)), `${from}`);
    const value = "a\"b,c\"d,'e\"1";
    let log = JSON.stringify({ [PW]: value });
    for (let i = 0; i < 3; i++, log = JSON.stringify(log)) {
        const show = filter(log);
        assert.equal(show(`then ${value} again`), "then [REDACTED] again", log);
        assert.ok(!show(log).includes("c\\"), show(log));
    }
});

test("in an object removed as a whole only what stands beside the password in the same braces stays readable", () => {
    const text = "marta.jansen, harbour_production, db1.internal, 2026-11-03 and Maria-Lopez";
    const pairs = [["user", "marta.jansen"], [PW, "Pepper-1963"], ["host", "db1.internal"], ["database", "harbour_production"], ["created", "2026-11-03"], ["owner", "Maria-Lopez"]];
    const inner = pairs.map(([k, v]) => `"${k}": "${v}"`).join(", ");
    for (const log of [`{"auth":{${inner}}}`, `{"credentials": {${inner}}}`, `{\n  "secret": {\n    ${inner.replaceAll(", ", ",\n    ")}\n  }\n}`, `const credentials = {${inner.replace(/"(\w+)":/g, "$1:")}}`,
        `auth: {${inner.replaceAll("\"", "'")}}`, `{"credentials":{"main":{${inner}},"spare":{${inner}}}}`,
        `{"auth":{"${PW}":"Pepper-1963","ports":{"first":"5432"},"user":"marta.jansen","owner":"Maria-Lopez"}}`]) {
        const show = filter(log);
        assert.equal(show(text), text, log);
        assert.equal(show("then Pepper-1963 again"), "then [REDACTED] again", log);
    }
    const hosts = "kafka-0.kafka.svc, warehouse.eu.example.org, crm_mirror and Maria-Lopez";
    for (const log of [`{"dbAuth":{"account":"etl_worker","passwd":"Badger@5731","node":"kafka-0.kafka.svc","store":"crm_mirror"}}`, `{\n  "auth": {\n    "${PW}":"Pepper-1963",\n    "owner":"Maria-Lopez"\n  }\n}`,
        "https_proxy=http://bot:HKbGfFvNzTTmuG@warehouse.eu.example.org:3128", `${PW}=HKbGfFvNzTTmuG@warehouse.eu.example.org`])
        assert.equal(filter(log)(hosts), hosts, log);
    assert.equal(filter(`${PW}=HKbGfFvNzTTmuG@warehouse.eu.example.org`)("then HKbGfFvNz again"), "then [REDACTED] again");
    const key = chars("beside", 18);
    assert.equal(filter(`{"auth":{"${PW}":"Pepper-1963","note":"${key}"}}`)(`then ${key} again`), "then [REDACTED] again");
    assert.equal(filter("Cookie: auth_token=Zx81kQp4Lm20VbnR; sid=quietmarble; theme=dark")("then quietmarble again"), "then [REDACTED] again");
    // these are no neighbours of a password but passwords themselves
    for (const log of [`{"credentials":{"${PW}":{"current":"Pepper-1963","since":"May"}}}`, `{"credentials":{"${PW}":{"value":"Pepper-1963","key_id":"7"}}}`, `{"secret":{"first":"Pepper-1963","second":"x"}}`,
        `{"credentials":{"user":"x","${PW}":["Pepper-1963","Marble"]}}`, `Cookie: auth_token=Zx81kQp4Lm20VbnR; sid=Pepper-1963; theme=dark`, `{"headers":{"cookie":"auth_token=Zx81kQp4Lm20VbnR; sid=Pepper-1963"}}`])
        assert.equal(filter(log)("then Pepper-1963 again"), "then [REDACTED] again", log);
});

test("a string of one sign, an escaped quote and a line that goes on are no joined strings", () => {
    const text = "the morning ferry leaves early, bring warm clothes and check every cabin twice before sailing";
    const [one, two] = [text.slice(0, 30), text.slice(32)];
    const logs = [`const parts = line.split("/"); say("${PW}: " + "/"); const note = "${one}", more = "${two}";`, `echo '${PW}='\\'' and '\\''${one}' '${two}'`, `if (c === "+" || c === "|") fail("${PW}: "); log("${one}"); log("${two}")`,
        `${PW} = "blue"; cfg.note = "${one}"; cfg.more = "${two}"`, `grep "${PW}=" "${one}" "${two}"`, `run --${PW}= \\\n  ${one} \\\n  ${two}`,
        `grep -c "${PW}=" \\\n  "${one}" \\\n  "${two}"`, `const Q = '"'; const ${PW} = Q + '"' + "/"; t("${one}"); t("${two}")`, `sep = '.'\n${PW} = '|'\nfirst = '${one}'\nsecond = '${two}'`];
    for (const log of logs)
        assert.equal(filter(log)(text), text, log);
});

test("what follows an at sign is only a host when it reads like one, and cuts across the sign are hidden", () => {
    const BASE = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let shown = 0;
    for (let i = 0; i < 200; i++) {
        const value = `${chars(`at${i}`, 5, BASE)}@${chars(`dot${i}`, 6, BASE)}.${chars(`end${i}`, 4, BASE)}`;
        const memory = createMemory();
        memory.learn(`${PW}=${value}`, scrubStrict(`${PW}=${value}`));
        for (const cut of [value.slice(0, 8), value.slice(-8), value.slice(4, 14), value.slice(-10)])
            shown += memory.redact(`x ${cut} y`, () => false, "[REDACTED]").includes(cut) ? 1 : 0;
    }
    assert.ok(shown <= 8, `${shown} of 800 shown`);
    // the memory alone: the filter would hide some of these by their looks
    const memory = createMemory();
    for (const log of [`${PW}: Kettle@marble.tower`, `DB_URL=postgres://app:HKbGfFvNzTTmuG@warehouse.eu.example.org/x`])
        memory.learn(log, scrubStrict(log));
    const show = (text) => memory.redact(text, () => false, "[REDACTED]");
    for (const cut of ["Kettle@mar", "ttle@marble.tower", "TTmuG@wareho"])
        assert.equal(show(`x ${cut} y`), "x [REDACTED] y", cut);
    assert.equal(show("at marble.tower and warehouse.eu.example.org"), "at marble.tower and warehouse.eu.example.org");
});

test("a second secret beside the password is remembered", () => {
    for (const value of ["Bridge-2024x", "Lantern77!", "tango#Marble", "tango^walrus!", "k3y-of-Doors", "Marble7Kettle"]) {
        for (const log of [`{"auth":{"${PW}":"Pepper-1963","hint":"${value}"}}`, `credentials = {${PW}: Pepper-1963, hint: ${value}}`]) {
            const memory = createMemory();
            memory.learn(log, scrubStrict(log));
            assert.equal(memory.redact(`x ${value} y`, () => false, "[REDACTED]"), "x [REDACTED] y", log);
        }
    }
    for (const name of ["old", "new", "previous", "current", "next", "confirm", "confirmation", "repeat", "backup", "recovery", "answer"]) {
        for (const log of [`{"auth":{"${PW}":"Pepper-1963","${name}":"${WORD}"}}`, `credentials = {${PW}: Pepper-1963, ${name}: ${WORD}}`])
            assert.equal(filter(log)(`x ${WORD} y`), "x [REDACTED] y", log);
    }
});

test("a value with backslashes of its own is hidden to its end where it stands", () => {
    for (const [value, end] of [["\\/[98\\'8aX] ", "8aX"], ["ab\\\"cd\\'e9Z", "e9Z"]]) {
        const log = JSON.stringify(JSON.stringify({ token: value, next: "plain" }));
        assert.ok(!filter(log)(log).includes(end), filter(log)(log));
    }
});

test("the user, the host and the date beside a password stay readable", () => {
    const key = chars("frame", 18);
    const text = "marta.jansen of harbour_app opened harbour_production on db1.internal and cache-1.eu-west-2.compute.internal on 2026-11-03";
    for (const log of [`{"user":"marta.jansen","${PW}":"Bridge-2024x","host":"db1.internal","database":"harbour_production","created":"2026-11-03"}`,
        `DATABASE_URL=postgres://harbour_app:${key}@db1.internal:5432/harbour_production`, `REDIS_URL="redis://:${key}@cache-1.eu-west-2.compute.internal:6379/0"`,
        `curl -u marta.jansen:${key} https://db1.internal/`, `credentials = {user: harbour_app, ${PW}: ${key}, host: db1.internal, since: 2026-11-03}`]) {
        const show = filter(log);
        assert.equal(show(text), text, log);
        const value = log.includes(key) ? key : "Bridge-2024x";
        assert.equal(show(`then ${value} again`), "then [REDACTED] again", log);
    }
    for (const user of ["svc_reporting", "ops-reader", "marta.jansen"]) {
        const code = Buffer.from(`${user}:Pepper-1963`).toString("base64");
        for (const log of [`Authorization: Basic ${code}`, `{"auths":{"r.example.com":{"auth":"${code}"}}}`]) {
            const show = filter(log);
            assert.equal(show(`${user} typed Pepper-1963`), `${user} typed [REDACTED]`, log);
            assert.equal(show(`sent ${code.slice(0, -2)} and ${user}:Pepper-1963`), `sent [REDACTED] and ${show(`${user}:Pepper-1963`)}`, log);
            assert.ok(!show(`${user}:Pepper-1963`).includes("Pepper"), log);
        }
    }
    for (const log of [`{"login":"marta.jansen","${PW}":"Pepper-1963"}`, `login=marta.jansen`, `account={login:marta.jansen,${PW}:Pepper-1963}`, `{"auth":{"login": "marta.jansen", "${PW}": "Pepper-1963"}}`])
        assert.equal(filter(log)("marta.jansen here"), "marta.jansen here", log);
    // a login that is a pair is remembered whether the scrubber marks it, only its password, or nothing
    for (const log of [`{"login":"marta.jansen:Pepper-1963"}`, `login=marta.jansen:Pepper-1963`, `{\\"login\\": \\"marta.jansen:Pepper-1963\\"}`]) {
        const show = filter(log);
        assert.equal(show("then Pepper-1963 again, marta.jansen"), "then [REDACTED] again, marta.jansen", log);
        assert.ok(!show(log).includes("Pepper"), show(log));
    }
    const times = "at 00:00Z on 3000/login and 5432";
    for (const log of ["last login: 2026-12-24T10:00:00Z", "login: localhost:3000/login", "login=db:5432"])
        assert.equal(filter(log)(times), times, log);
    assert.equal(filter(`{"login":"${key}"}`)(`then ${key} again`), "then [REDACTED] again");
    // a login or a password that reads like an address
    assert.equal(filter(JSON.stringify({ [PW]: "marta.jansen@corp.example.com" }))("marta.jansen, marta.jansen@corp.example.com"), "marta.jansen, [REDACTED]");
    assert.equal(filter(JSON.stringify({ [PW]: "k4@marble.tower" }))("then k4@marble.tower at marble.tower"), "then [REDACTED] at marble.tower");
    // beside the password another field can hold a secret of its own
    const show = filter(`credentials={user:harbour_app,${PW}:Bridge-2024x,note:${key}}`);
    assert.equal(show(`harbour_app typed Bridge-2024x and then ${key} again`), "harbour_app typed [REDACTED] and then [REDACTED] again");
});

test("ordinary words inside a remembered value stay readable elsewhere", () => {
    const show = filter(`token: "deploy-preview-${chars("tail", 8)}"`, `admin_${PW} = "Welcome2Harbour!"`, `${PW}: "Thistle23Harbour!"`, `${PW}: "x7Q2-Harbour!-9kPz"`, `${PW}: "Harbour-backups-9kPz4T"`, `${PW}: "Quarterly-Report-Q4"`, `${PW}: background-worker-2`, `${PW}: tls-renewal-2025`);
    const text = "A deploy preview (deploy-preview-env) welcomes: Welcome to Harbour! See nightly-backups, quarterly-report.md, background-worker.ts and tls-renewal.service.";
    assert.equal(show(text), text);
});

test("a cut copy of a password made of words is hidden when no ordinary word looks like it", () => {
    const cases = { "Production-2024!": ["Production-2", "Production-20", "Production-2024", "uction-2024!", "tion-2024!"], "Welcome2Harbour!": ["Welcome2", "Welcome2Harb", "2Harbour!", "me2Harbour!"],
        "Harbour-Bridge-Tower": ["Harbour-Bridge", "Bridge-Tower", "Harbour-Bridge-To"], "lantern#marble": ["lantern#mar", "tern#marble"], "Thistle23Canyon": ["Thistle2", "Thistle23", "23Canyon"], "Pepper52Thistle": ["2Thistle"], "glacier$Tunnel1": ["$Tunnel1", "glacier$T"], "Gazelle/blanket123": ["anket123", "/blanket123", "Gazelle/bl"], "riverStoneGarden": ["riverStone", "StoneGarden", "riverStoneGa"] };
    for (const [value, cuts] of Object.entries(cases)) {
        const show = filter(JSON.stringify({ [PW]: value }));
        all(cuts.flatMap((cut) => [`saw ${cut} there`, `saw ${cut}...`, `saw "${cut}\u2026"`].map((text) => show(text).includes(cut.slice(0, 8)) ? `${value}: ${show(text)}` : "")));
    }
    const show = filter(...Object.keys(cases).map((v) => JSON.stringify({ [PW]: v })));
    const text = "The Production build of the harbour-bridge project welcomes the river, stone by stone, a lantern and a marble tower.";
    assert.equal(show(text), text);
});

test("a value of 30,000 characters is found by short cuts of its ends and long ones of its middle", () => {
    const long = chars("long", 30000);
    // the memory alone: the filter would hide these by their looks
    const memory = createMemory();
    memory.learn(`client_secret=${long}`, scrubStrict(`client_secret=${long}`));
    const show = (text) => memory.redact(text, () => false, "[REDACTED]");
    for (const [from, to] of [[0, 12], [13, 22], [9900, 9912], [20100, 20112], [29977, 29989], [-12, undefined], [9950, 10050], [19940, 20040], [15000, 15100]])
        assert.equal(show(`saw ${long.slice(from, to)} there`), "saw [REDACTED] there", `${from}`);
    // in cut base64 across the place where two parts of it meet
    assert.equal(show(`saw ${Buffer.from(long.slice(9964, 10022)).toString("base64").slice(1, -3)} there`), "saw [REDACTED] there");
});

test("a cut of a random value that holds a word is hidden too", () => {
    const show = filter(JSON.stringify({ [PW]: "kT9mQ2Harbour7xW4pLz8vN3bRj6Yt5" }));
    for (const cut of ["Harbour7", "2Harbour", "Q2Harbour7"])
        assert.equal(show(`saw ${cut} there`), "saw [REDACTED] there", cut);
});

test("three words in a row of a passphrase are hidden", () => {
    const show = filter(`${PW}: correct lantern battery harbour bridge`, `${PW}: "please do not use this one again for the marble garden"`);
    for (const cut of ["correct lantern battery", "lantern battery harbour", "battery harbour bridge", "correct lantern battery harbour", "correct-lantern-battery", "Lantern Battery Harbour"])
        assert.equal(show(`saw ${cut} there`), "saw [REDACTED] there", cut);
    const command = `${PW}: "psql --host harbour --file lantern marble"`;
    assert.equal(filter(command)("a harbour file lantern"), "a harbour file lantern");
    const text = "The correct battery for the lantern: please do not use this one again. The harbour bridge is open, use this one for the garden.";
    assert.equal(show(text), text);
});

test("a secret of four or five characters is a whole word everywhere", () => {
    all(["ab1!", "x-7q", "P@ss", "pa$$", "a1b2c", "k_9z", "#a1b", "q.7x"].flatMap((value) => [JSON.stringify({ [PW]: value }), `${PW}=${value}`].map((log) => {
        if (scrubStrict(log).includes(value))
            return "";
        const shown = filter(log)(`then ${value}, and "${value}"`);
        return shown.includes(value) ? `${log} -> ${shown}` : "";
    })));
    for (const word of ["1234", "blue", "yes!", "okay!", "10px", "utf8"])
        assert.equal(filter(JSON.stringify({ [PW]: word }))(`then ${word} again`), `then ${word} again`, word);
});

test("a secret of five characters is also remembered from an object removed as a whole", () => {
    for (const log of [`{"auth":{"user":"bram","${PW}":"ab7cx"}}`, `const credentials = {user: "bram", ${PW}: "ab7cx"}`, `auth: {user: bram, ${PW}: ab7cx}`])
        assert.equal(filter(log)("then ab7cx again, and bram"), "then [REDACTED] again, and bram", log);
    assert.equal(filter(`{"auth":{"user":"bram","${PW}":"blue"}}`)("then blue again"), "then blue again");
});

test("a word in front of a password stays, though it ends like the user name", () => {
    const M = "[REDACTED]";
    const show = (value) => {
        const memory = createMemory();
        memory.learn(`${PW}="${value}"`, `${PW}="${M}"`);
        return (text) => memory.redact(text, () => false, M);
    };
    for (const [user, password] of [["marta.jansen", "Pepper-1963"], ["deploy-bot", "Walrus!4821"], ["web01", "kR7vQ2mZx9LpT4wB"]]) {
        const text = show(`${user}:${password}`);
        for (const word of ["then", "Hansen", "robot", "x01", user])
            assert.equal(text(`${word} ${password} again`), `${word} ${M} again`, user);
        assert.equal(text(`x ${user}:${password} y`), `x ${M} y`);
        assert.equal(text(`x ${user.slice(-3)}:${password.slice(0, 8)} y`).includes(password.slice(0, 8)), false);
    }
    // under an ordinary name as well, but not a region
    assert.equal(filter("account={marta.jansen:Pepper-1963}")("then Pepper-1963 again"), `then ${M} again`);
    assert.equal(filter("account={region:eu-west-1}")("in eu-west-1 again"), "in eu-west-1 again");
    // a sign inside any other value
    assert.equal(show("Harbour-Pepper1963x")("for Pepper1963x again"), `for ${M} again`);
    assert.equal(show("kR7vQ2mZx.9LpT4wBn")("max 9LpT4wBn again"), `max ${M} again`);
    // letters and signs at random are no user name: a cut across the sign is hidden
    assert.equal(show("kR7v:Q2mZx9LpT4wB")("x R7v:Q2mZx9 y"), `x ${M} y`);
});

test("a name the scrubber took for a value hides itself, not its word", () => {
    const M = "[REDACTED]";
    const show = (gap, before = "x ") => {
        const memory = createMemory();
        memory.learn(`${before}${gap} y`, `${before}${M} y`);
        return (text) => memory.redact(text, () => false, M);
    };
    // a structure cut off at its first space, a member, a name with nothing behind it
    for (const [gap, word] of [[`{"lanterns":`, "lanterns"], ["{lanterns:", "lanterns"], [`{\\"lanterns\\":`, "lanterns"], [".lanterns", "lanterns"], ["LANTERNS=", "LANTERNS"], ["HARBOUR_LANTERNS=", "HARBOUR_LANTERNS"]]) {
        const text = show(gap);
        assert.equal(text(`the ${word} here`), `the ${word} here`, gap);
        assert.ok(!text(`the ${gap} here`).includes(gap), gap);
    }
    // the number of a version, but not under the name of a secret
    assert.equal(show("LANTERN_RELEASE=10.24.31", "`")("since 10.24.31 it runs"), "since 10.24.31 it runs");
    assert.equal(show(`LANTERN_${PW.toUpperCase()}=10.24.31`, "`")("since 10.24.31 it runs"), `since ${M} it runs`);
    // one word that is the whole value, and values that only begin alike
    for (const value of ["lanterns", ".lantern7", "{lantern:s", "LANTERNSx=", `{"lanterns":"tango7marble`])
        assert.ok(!show(value)(`the ${value} here`).includes(value), value);
    assert.equal(show("lanterns")("the lanterns here"), `the ${M} here`);
    assert.ok(!show(`{"lanterns":"tango7marble"}`)("a tango7marble b").includes("tango7marble"));
});

test("a value is remembered however much around it the scrubber takes out", () => {
    const M = "[REDACTED]";
    for (const value of ["ab7cx", WORD, "Lantern-2041!", "blue river stone garden"]) {
        for (const [before, name, after] of [[`{"user":"bram",`, `"${PW}":`, `,"port":1}`], ["DB_USER=bram\n", `DB_${PW.toUpperCase()}=`, "\nDB_PORT=1"], [`<add key="${PW}" `, "value=", "/>"], ["Item(name='" + PW + "', ", "value=", ")"]]) {
            const quoted = `"${value}"`;
            const log = before + name + quoted + after;
            for (const scrubbed of [`${before}${name}"${M}"${after}`, before + name + M + after, before + M + after, M]) {
                const memory = createMemory();
                memory.learn(log, scrubbed);
                assert.equal(memory.redact(`x ${value} y`, () => false, M), `x ${M} y`, `${log} -> ${scrubbed}`);
            }
        }
    }
});

test("a short value encoded twice is hidden, in a file name too", () => {
    const b64 = (s) => Buffer.from(s).toString("base64");
    const url = (s) => Buffer.from(s).toString("base64url");
    all(["ab1!xy", "zebra7", "a\"b,c'1", "k9?>x~"].flatMap((value) => {
        const show = filter(JSON.stringify({ [PW]: value }));
        return [b64(b64(value)), url(b64(value)), b64(url(value)), url(url(value)), url(value), b64(value)].flatMap((code) => {
            const bare = code.replace(/=+$/, "");
            return [`x ${code} y`, `see export-${bare}.json`, `see ${bare}_backup.tar`, `/tmp/dump_${bare}-old/a`, `?state=${encodeURIComponent(code)}&x=1`]
                .map((text) => show(text).includes(bare.slice(0, 7)) ? `${value}: ${text} -> ${show(text)}` : "");
        });
    }));
});
