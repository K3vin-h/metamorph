"use strict";
// Logins known by their position in a call or a command, programs with short flags, and filled form fields.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict } = require("../dist/trace/sensitive.js");
const { removed } = require("../dist/trace/keyShape.js");

const W = "sword" + "fishing";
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

test("a call that logs in: the string beside a host or a user", () => {
    hidden([
        [`$db = new PDO('mysql:host=db;dbname=x', 'bob', '${W}');`], [`mysqli_connect("localhost", "root", "${W}", "shop");`],
        [`DriverManager.getConnection("jdbc:postgresql://db/x", "bob", "${W}")`], [`pymysql.connect("db.example.test", "bob", "${W}")`],
        [`Net::FTP.start('ftp.example.test', 'bob', '${W}')`], [`Net::SSH.start("h.example.test", "bob", password_or: "${W}")`],
        [`client.Login("bob", "${W}")`], [`smtp.login("bob@example.test", "${W}")`], [`server.authenticate(user, "${W}")`],
        [`new NetworkCredential("bob", "${W}")`], [`sql.Open("mysql", "bob", "${W}")`], [`DBI->connect("dbi:mysql:shop", "bob", "${W}")`],
        [`local c = ftp.login("10.0.0.5", "bob", "${W}")`], [`ldap.simple_bind_s("cn=admin,dc=x", "${W}")`], [`redis.auth("${W}")`],
        [`connect_to_broker(host, "bob", "${W}", "/vh")`], [`ssh.connect(hostname="h.example.test", username="bob", passwd_b="${W}")`],
        [`mqtt.connect("broker.local", 1883, "bob", "${W}")`],
    ]);
    kept([`connect("localhost", 5432)`, `client.get("https://example.test/users", "utf-8")`, `userService.find("bob", "active")`,
        `session.set("theme", "dark")`, `auth.require("admin")`, `logger.info("user connected", "ok")`, `http.createServer("x")`]);
});

test("a command that makes or logs in a user", () => {
    hidden([
        [`rabbitmqctl add_user bob ${W}`], [`mosquitto_passwd -b /etc/m/pw bob ${W}`], [`ACL SETUSER bob on >${W} ~* +@all`],
        [`sqlplus scott/${W}@orcl`], [`rman target sys/${W}@db`], [`CONNECT scott/${W}@//db:1521/x`], [`mytool user add name bob ${W}`],
        [`influx user create -n bob -p ${W}`], [`mongo-tool -u bob ${W}`], [`net user bob ${W} /add`], [`useradd -m -p ${W} bob`],
        [JSON.stringify(["mysql", "-h", "db.example.test", "-u", "bob", W])], [`ftp.exe open h.example.test && user bob ${W}`],
        [`lftp -u bob,${W} sftp://h.example.test`], [`smbclient //h/share ${W} -U bob`],
    ]);
    kept(["git -u origin main", "sort -u names.txt", "docker run -u node img npm test", "user add name bob", "sqlplus /nolog", "cp a/b@2x.png out/"]);
});

test("a program that takes its password by a short flag", () => {
    hidden([
        [`ssh-keygen -t ed25519 -N "${W}" -f k`], [`ssh-keygen -p -P '${W}' -N 'x' -f k`], [`qpdf --encrypt ${W}x9 ${W}x9 256 -- a.pdf b.pdf`, W],
        [`zip -r -P ${W} a.zip dir`], [`7z a -p${W} a.7z dir`], [`openssl enc -aes-256-cbc -k ${W} -in f`], [`pdftk a.pdf output b.pdf user_pw ${W}`],
        [`gpg --batch --passphrase ${W} -c f`], [`veracrypt -t -c --password=${W} v.hc`], [`rar a -hp${W} a.rar dir`], [`ldappasswd -x -w ${W} -S uid=x`],
    ]);
    kept([`ssh-keygen -t ed25519 -f ~/.ssh/id_new`, `zip -r a.zip src/`, `openssl x509 -in cert.pem -noout -text`, `gpg --verify f.sig f`]);
});

test("a test step that fills a password field", () => {
    hidden([
        [`Input Password    id:pw    ${W}`], [`Input Text        id=password        ${W}`], [`Fill Text    css=#passwd    ${W}`],
        [`When I fill "Password" with "${W}"`], [`And I enter "${W}" into the password field`], [`composeTestRule.onNodeWithTag("password").performTextInput("${W}")`],
        [`onView(withId(R.id.password)).perform(typeText("${W}"), closeSoftKeyboard());`], [`app.secureTextFields["Password"].typeText("${W}")`],
        [`await element(by.id('password')).typeText('${W}');`], [`fill_in "Password", with: "${W}"`], [`I.fillField('Password', '${W}');`],
        [`await t.typeText('#password', '${W}')`], [`| password | ${W} |`], [`page.FillAsync("#password", "${W}")`],
    ]);
    kept([`fill_in "Search", with: "swordfishing"`, `Input Text    id=name    swordfishing`, `expect(passwordField).toBeVisible()`]);
});

test("forms found by the last check: set to, a pair after a login, reset commands, here-strings", () => {
    const X = "Jj7" + "!pQr4T";
    hidden([
        [`pw ${W}`], [`The admin password was changed to ${W} today.`], [`login: deploy, password ${W}`], [`ssh root@box7 / ${X}`, X],
        [`app-cli users reset-admin-password ${X}`, X], [`tool -U svc ${X}`, X], [`unlocker --key-file=- v <<< x; cryptsetup open d v <<< ${X}`, X],
        [`Then the user types "${W}" as password`], [`| enter text | password_input | ${W} |`], [`Keys:\nRECOVERY CODES:\n[1] 7031-4586`, "7031-4586"],
        [`PASSWD = ("abc"\n        "${W}")`], [`http --auth 'svc:ab"${X}' example.test`, X],
    ]);
    kept(["The password reset link was sent to anna.", "set the password field to be required", "git branch -U main", `x = ["abc",\n    "def"]`]);
});

test("a value that looks harmless where a password is named", () => {
    const D = "58" + "204917";
    const phrase = "quiet " + "river " + "stone";
    hidden([
        [`Passwords:\n- ${W}\n`], [`## Database passwords:\n\n1. ${D}\n2. 10.20.30.40\n`, "10.20.30.40"], [`curl -u 'svc:${D}' https://h.test`, D],
        [`client.login("svc", "10.20.30.40")`, "10.20.30.40"], [`db.connect("db.example.test", "svc", "river.txt")`, "river.txt"],
        [`client.login("svc", "${phrase}")`, phrase], [`"${phrase}" is the password`, phrase], [`use "${phrase}" as the password`, phrase],
        [`What is the password?\n${phrase}`, phrase], [`Password for the staging database: "${phrase}"`, phrase],
    ]);
    kept(["docker run -u 1000:1000 img", `connect("db.example.test", 5432)`, "cwd: /usr/Ab1!x", "Passwords:\nRotate them every 90 days.\n"]);
});

test("how far the new rules reach", () => {
    hidden([["password: river.txt", "river.txt"], ["password: river.example", "river.example"], ["--password river.txt", "river.txt"]]);
    kept(["password = config.password", "password_path: conf/pw.txt", '<input type="password" className="w-full" placeholder="Enter password">',
        'session.get("https://api.example.test/v1/users", "application/json")', "The secrets get rotated, see vault read docs.\na\nb\nc\n  return;\n"]);
});

test("pw in a command line, and a query beside a host stays", () => {
    hidden([["ssh pw Tr0ub4!x", "Tr0ub4!x"]]);
    kept([`db.connect("db.example.test", "SELECT * FROM t")`, `db.connect("db.example.test", "replica.example.test")`]);
});

test("a call that looks something up spells out no value", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    for (const line of [
        'const passwordField = form.querySelector("textarea");', 'const tokenList = document.getElementById("items");', 'let secretBox = $("#box")',
        'password_input = driver.find_element(By.ID, "login-field")', 'WebElement passwordInput = driver.findElement(By.id("login-field"));',
        '$passwordNode = $dom->getElementById("content");', 'var tokenLabel = panel.FindName("Header");', 'String secretKey = config.getProperty("app.name");',
        'const apiKeyHeader = req.headers.get("x-request-id");', 'const passwordRules = t("signup.rules");', 'const secretPath = path.join(__dirname, "conf/app.json");',
        "const passwordCheckbox = $('input.show-password');", "passwordLabel = driver.find_element_by_css_selector('label.required')",
        'const passwordEl = document.querySelector<HTMLInputElement>("input[type=text]")!;', 'const tokenNode = await page.$("#meta");',
        '$secretFile = file_get_contents("config/app.json");', 'const passwordBox = screen.getByLabelText("Username");',
        'const tokenValue = sessionData.get("session.user")?.value ?? "";', 'TextBox passwordBox = (TextBox)FindName("LoginBox");',
    ])
        assert.equal(scrubStrict(line), line);
    for (const line of ['password = getpass.getpass("Enter it: ")', 'String password = console.readLine("Type it here: ");'])
        assert.equal(scrubStrict(line), line);
});

test("only the first argument of a lookup is taken for a name", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    for (const [line, value] of [
        ['password = os.environ.get(KEY, "letmein1")', "letmein1"], ['String password = props.getProperty(NAME, "tangerine-hill");', "tangerine-hill"],
        ['const password = prompt("Enter password:", "tangerine hill")', "tangerine hill"],
        ['const password = t(key, "Tangerine hill")', "Tangerine hill"], ['const password = querySelector(other, "letmein1")', "letmein1"],
        ['const password = path.join(dir, "letmein1")', "letmein1"], ['const password = open("open/sesame9")', "open/sesame9"],
        ['const password = t("letmein1")', "letmein1"], ['password = input("tangerine hill")', "tangerine hill"], ['const password = _("tangerine hill")', "tangerine hill"],
    ])
        assert.ok(!scrubStrict(line).includes(value), line);
});

test("a call that is handed a value hides it", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    const P = "Zq8" + "vLm2xPqq";
    for (const line of [
        `setPassword("${P}")`, `const passwordHash = hash("${P}")`, `password = os.environ.get("DB_PASSWORD", "${P}")`, `password = config.get("password", "${P}")`,
        `$appKey = env('APP_KEY','${P}');`, `String password = props.getProperty("db.password", "${P}");`, `const password = String("${P}")`,
        `const secretKey = Buffer.from("${P}")`, `byte[] secretKey = "${P}".getBytes();`, `const passwordHash = bcrypt.hashSync("${P}", 10)`,
        `$passwordHash = password_hash("${P}", PASSWORD_DEFAULT);`, `const password = decrypt("${P}")`, `const passwordField = "${P}"`,
        `const password = get("${P}")`, `const password = vault.read(path, "${P}")`, `const tokenSecret = data.get("kind", "${P}")`,
        `const password = open("${P}")`, `const password = path.join(dir, "${P}")`, `password = prompt("${P}")`, `const password = t("${P}")`,
        `const password = querySelector(decode("${P}"))`, `$password = $this->make("${P}");`,
    ])
        assert.ok(!scrubStrict(line).includes(P), line);
    // a second string that reads as a name may still be the value used when there is none
    assert.ok(!scrubStrict('const tokenSecret = data.get("kind", "tangerine")').includes("tangerine"));
    // with a fallback behind it, the call is no longer only a lookup
    assert.ok(!scrubStrict(`$password = $cfg->get("prefix") ?: "${P}";`).includes(P));
});

test("a string shaped like a password is no selector, key, path or prompt", () => {
    const name = "pass" + "word";
    for (const value of ["Tang!rine#9", "k7Qm2xW9pLr4", "Marmot-3071!"]) {
        for (const call of [`document.querySelector("${value}")`, `$("${value}")`, `require("${value}")`, `config.get("${value}")`,
            `t("${value}")`, `prompt("${value}:")`]) {
            const text = `const ${name} = ${call};`;
            assert.ok(!scrubStrict(text).includes(value), text);
        }
    }
    for (const call of [`form.querySelector("textarea")`, `$("#box")`, `document.querySelector("#login input[type=text]")`,
        `config.get("db.main")`, `prompt("Enter it: ")`])
        assert.equal(scrubStrict(`const ${name}Field = ${call};`), `const ${name}Field = ${call};`);
});
