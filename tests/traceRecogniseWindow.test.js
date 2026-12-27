"use strict";
// Around a password word, labels of parts, one-time codes, and values known by the structure around them.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict } = require("../dist/trace/sensitive.js");
const { removed } = require("../dist/trace/keyShape.js");

const W = "tange" + "rine";
const M = "Maple" + "Syrup";
const hidden = (cases) => {
    const bad = [];
    for (const [text, secret = M] of cases) {
        const got = scrubStrict(text);
        if (got.includes(secret))
            bad.push(`${text} -> ${got}`);
        removed(text, got);
    }
    assert.deepEqual(bad, []);
};
const kept = (texts) => assert.deepEqual(texts.filter((t) => scrubStrict(t) !== t).map((t) => `${t} -> ${scrubStrict(t)}`), []);

test("what is no ordinary part of a sentence with a password word", () => {
    hidden([
        [`Their new password, ${W} boat, expires Friday`, W], [`It's ${M} (that's the password)`], [`For the passcode we took "${W}" again`, W],
        [`Use ${M} as your PIN`], [`the passphrase is ${W} river stone boat`, "river stone"], [`## Passwords\n\n- ${M}\n`], [`Wifi password\n77-41-09\n`, "77-41-09"],
        [`**Password**\n${M}\n`], [`| host | password |\n|---|---|\n| nas | ${W} |\n`, W], [`Das Kennwort für den NAS: bitte ${M} nehmen`],
    ]);
});

test("text that only talks about passwords stays", () => {
    kept([
        "the password field is empty", "reset the password", "password must have 8 characters", "forgot your password?", "then the token is renewed",
        "the password was accepted", "your key is ready", "Basic rules apply; the secret of a good soup", "the key to success",
        "onChange: (password: string) => void", "def login(token: str):", "const seed = makeSeed(42);", "token = nextToken()", "| token renewal | done | 3 h |",
        "Password authentication is disabled; use SSH keys instead.", "Passwords are stored in the `users` table (see `schema.sql`).",
        "Run `npm test` to check the password validator.", "Fixed: password reset email was sent twice (PR #1423).", "  password: z.string().min(8),",
        "✓ rejects an empty password (3 ms)", "error: password authentication failed for user \"app\"", "Enter passphrase for key '/home/dev/.ssh/id_ed25519':",
        "exit code: 1", "error code 4821 while connecting", "[\"password\",\"username\"]", "the password is required (rotate it)",
    ]);
});

test("a label made of parts, the thing's name alone, and a code from a message", () => {
    hidden([
        [`Door code: 4821`, "4821"], [`Türcode: ${W}`, W], [`code de la porte : ${W}`, W], [`Safe combination is ${W}`, W], [`Recovery answer: ${W}`, W],
        [`WLAN is ${W}`, W], [`Wi-Fi: ${W}`, W], [`your code is 123456`, "123456"], [`394786 is your Acme verification code`, "394786"],
        [`Use 482913 to verify your account`, "482913"], [`Ihr Code lautet 556677`, "556677"],
        [`alarm:\n  user_code: 4821\n`, "4821"], [`{"alarm":{"code":"4821"}}`, "4821"], [`[alarm]\ncode = 4821\n`, "4821"],
    ]);
});

test("values known by the structure around them", () => {
    hidden([
        [`npmAuthIdent: "bob:${W}"`, W], [`{"login":"ann:Marmot-3071"}`, "Marmot"], [`["-u","bob:${W}"]`, W], [`["config","set","password","${W}"]`, W],
        [`["vault","login","-token","${W}"]`, W], [`<env-entry key='SMTP_PASSWORD' data='${W}'/>`, W], [`password = ("abc"\n"${W}")`, W],
        [`password <- paste0("${W}", "x")`, W], [`password = str("${W}")`, W], [`{"password": "${W}1", "previous": "${W}"}`, W],
        [`{User:x Password:quiet river stone}`, "river"], [`Login(user=x, password=quiet river stone)`, "river"],
    ]);
    kept([`["password","username"]`, `<input type="password" name="pw" autocomplete="current-password">`, `password = os.getenv("DB_HOST_VALUE")`]);
});

test("a tool's or a hook's name is no value of a label", () => {
    kept(["PreToolUse:mcp__auth__list_all_user_sessions", "PreToolUse:mcp__passwords__check_password_strength"]);
    const { presentName } = require("../dist/trace/privacy.js");
    for (const name of ["PreToolUse:mcp__passwords__check_password_strength", "PostToolUse:mcp__auth__x", "mcp__vault__get_secret"])
        assert.equal(presentName(name), name);
});

test("pictures in data addresses and named digests stay; the same letters elsewhere do not", () => {
    const blob = ["x", "y"].map((s) => require("node:crypto").createHash("sha512").update(s).digest("base64").replace(/=/g, "")).join("");
    const hex = "9f3a7c1e5b8d2046".repeat(2);
    kept([`src="data:image/png;base64,iVBORw0KGgo${blob}"`, `href=data:application/pdf;base64,JVBERi${blob}`, `md5:${hex}`]);
    hidden([[`src="data:text/plain;base64,${blob}"`, blob], [`password: ${hex}`, hex]]);
    const { scrubSecrets } = require("../dist/security.js");
    const named = `SECRET_KEY=data:image/png;base64,iVBORw0KGgo${blob}`;
    assert.ok(!scrubSecrets(named).includes(blob) && !scrubStrict(named).includes(blob));
    assert.ok(scrubSecrets(`IMG=data:image/png;base64,iVBORw0KGgo${blob}`).includes(blob));
});

test("a value stated after a verb of being, or beside an item's name", () => {
    hidden([
        [`Das Passwort für den Drucker lautet ${W}-hill`, W], [`Le code du portail est désormais ${W}`, W], [`Hasło do drukarki to ${W}`, W], [`Пароль от сервера теперь ${W}`, W],
        [`O PIN do cofre é ${W}`, W], [`The password ${W} no longer works`, W], [`Type ${W} when it asks for the password`, W], [`| admin password | ${W} |`, W],
        [`front_door:\n  keypad_code: ${W}\n`, W], [`val password: String = "four ${W} words"`, W],
    ]);
});

test("test results, switches, search patterns and mentioned names are no passwords", () => {
    kept([
        "PASS config loads: /srv/x/run.sh", "PASS: src/app.test.js", "Type the name in `profile-form`; the password hint stays in `side-panel`.",
        "systemctl --user list-units 'lantern-relay-*'", "pip install --user a numpyextras", "mysql -u root shopdatabase", "sudo -u postgres createdatabase",
        'grep "password=" "one two" "three"', "| password | string |",
    ]);
    const { presentName } = require("../dist/trace/privacy.js");
    for (const name of ["auth:login-flow", "wifi:setup-guide", "password:reset-flow"])
        assert.equal(presentName(name), name);
    assert.notEqual(presentName("password:Marmot-3071"), "password:Marmot-3071");
});

test("what is kept between texts holds no text and gives the same result again", () => {
    const { remember } = require("../dist/trace/secretKept.js");
    let calls = 0;
    const scrub = remember((t) => (calls += 1, t.replace(/x+/g, "[REDACTED]")));
    for (let i = 0; i < 2; i++)
        assert.equal(scrub("a xxx b xx"), "a [REDACTED] b [REDACTED]");
    assert.equal(calls, 1);
});

test("the item may be named before its head word, and a clause may stand before the verb", () => {
    hidden([
        [`The wifi password in the office is ${W}-hill`, W], [`Das WLAN-Passwort im Büro lautet ${W}-hill`, W], [`The password we use at home is ${W}-hill`, W],
        [`Das Passwort, das wir zu Hause benutzen, lautet ${W}-hill`, W], [`Le mot de passe que nous utilisons au bureau est ${W}-hill`, W], [`The WPA2 key behind the desk is ${W}-hill`, W],
    ]);
});

test("a function type and the steps under a heading stay", () => {
    kept([
        "onLogin?: (user: string, password: string) => void;", "type Props = { onLogin: (user: string, password: string) => void };", "const seed = makeSeed(1);",
        "## Password reset\n\n1. Open settings\n2. Click Reset\n3. Check your inbox.\n4. Choose something long\n5. Sign in again\n", "Password reset:\n- Restart services\n- Verify login works\n",
    ]);
});

test("a plain or joined word is hidden wherever it stands near a password word", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    for (const [line, value] of [
        ["Root password, in case you need it, amber-hill, keep it private", "amber-hill"], ["The server password is on file and `amberHill` too", "amberHill"],
        ["Passwords\n\n(amber42hill)\n", "amber42hill"], ["| Token | amberhill |", "amberhill"], ["**Auth:** amberHill", "amberHill"],
        ["Alarm at the back door, the password note says 48213 on it", "48213"], ["user bob Tr0ub4dor9 account1", "Tr0ub4dor9"],
    ])
        assert.ok(!scrubStrict(line).includes(value), line);
});

test("a value behind a comma, \"changed to\" or \"log in with\" is hidden whatever its shape", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    for (const [line, value] of [
        ["I changed the root password yesterday to Summer2024@", "Summer2024@"], ["The login password, 4711, is on the note.", "4711"], ["The login password \u2014 rk7q \u2014 is on the note.", "rk7q"],
        ["We rotated the admin password, so log in with blue42sky from now on.", "blue42sky"], ["The admin password was reset, log in with `amber-hill`", "amber-hill"],
        ["password for jenkins -> (amber-hill)", "amber-hill"], ["The login password, `amber-hill`, is on the note.", "amber-hill"],
    ])
        assert.ok(!scrubStrict(line).includes(value), line);
});
