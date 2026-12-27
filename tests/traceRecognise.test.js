"use strict";
// What scrubStrict recognises where it stands: names, forms that part a name from its value, odd values.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict, scrubValueStrict } = require("../dist/trace/sensitive.js");
const { createFilter, output } = require("../dist/trace/safeText.js");
const { removed } = require("../dist/trace/keyShape.js");

const P = "pass" + "word";
const W = "swordfishing";
const PH = "blue river stone";

// each case is [text, what must not survive]; all are checked so one run names every miss
function hidden(cases) {
    const shown = cases.filter(([text, secret]) => scrubStrict(text).includes(secret ?? W))
        .map(([text]) => `${text} -> ${scrubStrict(text)}`);
    assert.deepEqual(shown, []);
    // learning finds the removed stretches by the text kept around them; if it cannot, the page goes blank
    for (const [text] of cases)
        assert.doesNotThrow(() => removed(text, scrubStrict(text)), text);
}

function kept(texts) {
    const changed = texts.filter((t) => scrubStrict(t) !== t).map((t) => `${t} -> ${scrubStrict(t)}`);
    assert.deepEqual(changed, []);
}

test("names are judged by the meaning of their words, in any case style and format", () => {
    const names = ["signing_key", "encryptionKey", "MasterKey", "private-key", "Deploy-Key", "webhook.signing.key",
        "recovery_code", "backupCodes", "access-code", "passcode", "security_answer", "secretAnswer", "recovery_phrase",
        "seed-phrase", "db_passwd", "userPwd", "pswd", "signingkey2", "prod_unlock_code", "mfaRecoveryCode", "licenseKey"];
    hidden(names.flatMap((n) => [[`${n}: ${W}`], [`{"${n}": "${W}"}`], [`${n} = "${W}"`], [`<${n}>${W}</${n}>`]]));
    hidden([[`"recovery code": "${W}"`], [`Security Answer: ${W}`], [`signing key = ${W}`]]);
});

test("a word that only starts with or holds a secret word stays readable", () => {
    kept(["tokenizer: wordpiece", "secretary: Margaret", "compass: northward", "bypass: enabled", "monkey: banana",
        "keyboard: mechanical", "phrase: hello there", "sort_key: created", "primary_key: identifier", "max_tokens: 4096",
        "exit code: nonzero", "status_code: accepted", "country-code: nl", "passenger: adult", "public_key_id: main"]);
});

test("a name and its value in separate places", () => {
    hidden([
        [`<add key="Db${P}" value="${W}"/>`], [`<input type="${P}" name="pw" value="${W}">`],
        [`<meta content="${W}" name="api-secret">`], [`<property><name>${P}</name><value>${W}</value></property>`],
        [`Content-Disposition: form-data; name="${P}"\r\n\r\n${W}\r\n--x--`],
        [`variable "db_${P}" {\n  type = string\n  default = "${W}"\n}`], [`\${DB_${P.toUpperCase()}:-${W}}`],
        [`DECLARE @${P} varchar(50) = '${W}'`], [`os.getenv("DB_${P.toUpperCase()}", "${W}")`],
        [`parser.add_argument("--${P}", default="${W}")`], [`env.fetch('API_SECRET', '${W}')`],
        [`os.environ.setdefault("DB_PASS", "${W}")`], [`process.env.DB_PASS || "${W}"`, W], [`ENV.fetch("DB_PASS") { "${W}" }`],
        [`git config --global user.${P} ${W}`], [`npm config set //registry.npmjs.org/:_authToken ${W}`],
        [`aws configure set aws_secret_access_key ${W}`], [`redis-cli config set requirepass ${W}`],
        [`set -x DB_${P.toUpperCase()} ${W}`], [`setx API_SECRET "${W}"`], [`gh secret set API_TOKEN --body ${W}`],
        [`| Host | ${P} |\n|---|---|\n| db1 | ${W} |`], [`user,${P}\nadmin,${W}`],
        [`user,${P},host\nadmin,${W},db\n`], [`| ${P} |\n|---|\n|${W}|`],
        [`env:\n- value: ${W}\n  name: DB_PASS\n`],
    ]);
});

test("tool inputs whose name and value are separate fields", () => {
    for (const [name, value] of [["name", "value"], ["key", "val"], ["field", "text"], ["selector", "value"],
        ["label", "input"], ["element", "text"], ["variable", "content"], ["id", "data"]]) {
        hidden([
            [JSON.stringify({ [name]: `${P}`, [value]: W })],
            [JSON.stringify({ [value]: W, [name]: "#login-" + P })],
            [JSON.stringify(JSON.stringify({ [name]: "API_SECRET", [value]: W }))],
            [JSON.stringify({ fields: [{ [name]: P, type: "textbox", [value]: W }] })],
        ]);
    }
    hidden([
        [JSON.stringify(["login", "--user", "a", `--${P}`, W])], [JSON.stringify(["sshpass", "-p", W, "ssh"])],
        [JSON.stringify(["redis-cli", "-a", W])], [JSON.stringify({ command: "mysql", args: ["-u", "a", `-p${W}`] })],
        [`browser_type {"element": "${P} field", "ref": "e12", "text": "${W}"}`],
    ]);
});

test("statements, short flags, cookies and password files", () => {
    hidden([
        [`ALTER USER bob WITH PASSWORD '${W}';`], [`CREATE USER bob IDENTIFIED BY '${W}';`],
        [`SET PASSWORD FOR bob = PASSWORD('${W}');`], [`redis-cli -h db -a ${W} ping`], [`htpasswd -b .htpasswd bob ${W}`],
        [`htpasswd -nbB bob ${W}`], [`zip -r -P ${W} out.zip dir`], [`ldapsearch -D cn=admin -w ${W}`],
        [`smbclient //h/s -U bob%${W}`], [`curl -b "sid=${W}; theme=dark" https://x.invalid`],
        [`openssl enc -passin pass:${W}`], [`keytool -list -storepass ${W}`],
        [`echo "db:5432:app:bob:${W}" >> ~/.pgpass`], [`cat ~/.pgpass\ndb:*:app:bob:${W}`],
        [`docker login -u bob \\\n  -p ${W} ghcr.io`], [`mytool --${P} \\\n    ${W}`], [`sshpass -p \\\n${W} ssh h`],
    ]);
});

test("a whole value with spaces, quotes or brackets in it", () => {
    hidden([
        [`DB_${P.toUpperCase()}=${PH}`, "river"], [`${P}=${PH}`, "river"], [`${P}: ${PH} # the database`, "river"],
        [`${P} = ${PH} ; note`, "river"], [`app.db.${P}=${PH}`, "river"], [`${P}: blue (river) stone`, "stone"],
        [`my ${P}: ${PH}`, "river"], [`Recovery phrase: ${PH}`, "river"], [`export ${P.toUpperCase()}="${PH}"`, "river"],
        [`Environment="DB_PASS=${PH}"`, "river"], [`Server=db;Pwd={blue;river};Encrypt=true`, "river"],
        [`Server=db;${P}=${PH};Encrypt=true`, "river"], [`{"db":{"${P}":"blue \\"river\\" stone"}}`, "stone"],
        [`HOME=/root\nDB_PASS=${PH}\nSHELL=/bin/sh`, "river"],
        ["passphrase: to be or not to be", "not to"], [`${P} = the quick brown fox`, "quick"],
    ]);
});

test("a prefix or a wrapper in front of the value does not leave the value", () => {
    const wrapped = [`b"${W}"`, `r'${W}'`, `f"${W}"`, `rb"${W}"`, `u'${W}'`, `@"${W}"`, `$"${W}"`, `"""${W}"""`,
        `'''${W}'''`, `SecretStr("${W}")`, `str('${W}')`, `Buffer.from("${W}")`, `new String("${W}")`, `String::from("${W}")`,
        `[]byte("${W}")`, `wrap(other("${W}"))`, `E'${W}'`, `N'${W}'`, `R"(${W})"`, `%q(${W})`];
    hidden(wrapped.flatMap((v) => [[`${P} = ${v}`], [`const apiSecret = ${v};`]]));
});

test("the second value of a pair", () => {
    hidden([
        [`changed ${P} from oldpassvalue to ${W}`], [`${P}: oldpassvalue -> ${W}`], [`${P}: oldpassvalue => ${W}`],
        [`${P} = "old" + "${W}"`], [`${P}: "oldpassvalue" → "${W}"`], [`${P} = "a" "${W}"`], [`token = prefix || "${W}"`],
        [`UPDATE users SET ${P} = 'x' WHERE ${P} = '${W}'`],
    ]);
});

test("a value that starts like code is hidden when unsure", () => {
    const odd = [`<${W}`, `>${W}`, `%${W}`, `[${W}`, `{${W}`, `(${W}`, `|${W}`, `=${W}`, `:${W}`, `[-old-]{+${W}+}`, `%${W}%x`];
    hidden(odd.flatMap((v) => [[`DB_PASS=${v}`], [`${P}: "${v}"`], [`--${P} ${v}`]]));
});

test("slashes in a URL password, long quoted values, key headers", () => {
    const long = `${"a1 ".repeat(2000)}${W}`;
    hidden([
        [`postgres://bob:ab/${W}@db/app`], [`redis://:x/y/${W}@h:6379`], [`${P} = "${long}"`], [`{"${P}":"${long}"}`],
        [`${P}='-----BEGIN PRIVATE KEY----- ${W}'`], [`DB_PASS=-----BEGIN-PRIVATE-KEY-${W}`], [`${P}: "${W} -----BEGIN PRIVATE KEY"`],
    ]);
});

test("hostile shapes grow in line with their length", () => {
    const rep = (u, n) => u.repeat(Math.ceil(n / u.length)).slice(0, n);
    const shapes = [
        (n) => rep(`${P}="$(\n`, n), (n) => rep(`${P}=\\"$( `, n), (n) => `${P}="$(` + rep(" a", n),
        (n) => `value: x${" ".repeat(n)}name: ${P}`, (n) => rep(`value: x${" ".repeat(3000)}name: ${P}\n`, n),
        (n) => rep(`| ${P} | ${"a".repeat(600)} |\n`, n), (n) => rep(`|${" ".repeat(200)}`, n),
        (n) => `{"a":"` + "\\".repeat(n), (n) => rep(`{"name":"${P}",`, n), (n) => `${P} = a` + rep(" -> a", n),
        (n) => `user,${P}\n` + rep("a,b\n", n),
        (n) => rep("xkey=", n), (n) => rep("a:", n), (n) => rep("A  B\n", n), (n) => rep("echo a | ", n),
        (n) => rep('<input type=password ', n), (n) => rep('"a?": "', n), (n) => rep('echo "a\\n', n),
        (n) => rep(`the ${P} is `, n), (n) => rep(`${P} for a b c d `, n), (n) => rep("with x as a b ", n), (n) => rep(`${P}\tx\t`, n),
        (n) => `the ${P} is A1b2` + rep(" a", n), (n) => rep("a\tb\n", n), (n) => rep("XY_HOST=localhost\n", n),
        (n) => `${P}: zz${" ".repeat(n)}x`, (n) => rep(`${P}: zz${" ".repeat(3000)}x\n`, n),
    ];
    for (const [i, shape] of shapes.entries()) {
        // processor time: a busy machine slows the clock, not the work
        const text = shape(1e6);
        const start = process.cpuUsage();
        scrubStrict(text);
        const used = process.cpuUsage(start);
        const ms = (used.user + used.system) / 1000;
        assert.ok(ms < 8000, `shape ${i}: ${ms} ms`);
    }
});

test("ordinary text beside a secret word stays readable", () => {
    kept(["backup_code_form: overview", `${P} = os.getenv("DB_HOST_VALUE")`,
        "run `docker login -p` first,\nthen read the guide under `docs`"]);
    assert.match(scrubStrict("DB_PASS=abcdefgh ./deploy.sh prod"), /\.\/deploy\.sh prod/);
});

const V = "Xq7" + "mLp9Rk2vTz";

test("keys of any kind and short password forms joined to a store", () => {
    const names = ["symmetric_key", "preSharedKey", "presharedkey", "unsealKey", "unseal-key", "role_key", "wpa_key",
        "wireguardKey", "kms_key", "transit_key", "keystorepass", "truststore_pw", "ldappw", "bindpw", "rootpw",
        "kspass", "dirpassphrase", "keystorepw", "sudopwd", "AES_KEY", "service_role_key"];
    hidden(names.flatMap((n) => [[`${n}: ${W}`], [`{"${n}": "${W}"}`]]));
    // a key nobody listed is judged by its value
    hidden(["banana_key", "zigbeeKey", "relay-key", "bananakey"].flatMap((n) => [[`${n}: ${V}`, V], [`${n} = "${V}"`, V]]));
    kept([`primary_key: ${V}`, `cacheKey: "${V}"`, `sort_key = ${V}`, `publicKey: ${V}`, `partition_key: ${V}`,
        "banana_key: yellow", "dataKey: \"revenue\"", "groupKey: \"by-month\"", "compass: north", "bypass: cache"]);
});

test("names in other European languages", () => {
    const names = ["passwort", "Kennwort", "db_passwort", "datenbankkennwort", "contraseña", "contrasena_db", "clave_api",
        "clave_secreta", "mot_de_passe", "mdp", "cle_secrete", "chiave_segreta", "segreto", "senha", "senhaBanco",
        "chave_secreta", "wachtwoord", "geheime_sleutel", "api_sleutel", "apischluessel", "api_schlüssel", "geheimnis"];
    hidden(names.flatMap((n) => [[`${n}: ${W}`], [`${n} = "${W}"`], [`{"${n}": "${W}"}`]]));
    hidden([[`Mot de passe : ${W}`], [`parola d'ordine: ${W}`], [`palavra-passe: ${W}`], [`Passwort: ${W}`]]);
    kept(["schlüssel: primär", "clave_primaria: identificador", "chave: valor", "sleutel = naam"]);
});

test("tables aligned by spaces, expanded rows, name and value around spaced equals signs", () => {
    hidden([
        [`USER      PASSWORD        HOST\nbob       ${W}    db1\n`], [`id  api_secret\n--  ----------\n1   ${W}\n`],
        [`DB_PASSWORD    ${W}\nDB_HOST        db1\n`], [`-[ RECORD 1 ]---\nusername | bob\npassword | ${W}\n`],
        [`name = "DB_PASSWORD"\nvalue = "${W}"`], [`value = "${W}"\nname = "DB_PASSWORD"`], [`key = "api_secret", value = "${W}"`],
    ]);
    kept(["NAME      STATUS      AGE\nweb       Running     4d\n"]);
});

test("a space instead of a sign, and a comment between name and value", () => {
    hidden([
        [`requirepass ${W}`], [`masterauth ${W}\n`], [`ENV DB_PASSWORD ${W}`], [`ARG API_SECRET "${W}"`],
        [`    db_password   ${W}\n`], [`password ${W}`], [`password:\n  # the database one\n  ${W}\n`],
        [`- name: DB_PASSWORD\n  # from the vault\n  value: ${W}\n`], [`secret:\n# rotate yearly\n  ${W}`],
    ]);
    kept(["password required", "password reset", "secret manager", "token expired\n", "password authentication"]);
});

test("secrets typed, converted and piped on a command line", () => {
    hidden([
        [`ConvertTo-SecureString "${W}" -AsPlainText -Force`], [`ConvertTo-SecureString -String '${W}' -AsPlainText`],
        [`"${W}" | ConvertTo-SecureString -AsPlainText -Force`], [`echo ${W} | sudo -S apt update`],
        [`printf '${W}\\n' | sudo -S -k id`], [`echo "${W}" | passwd --stdin bob`], [`echo '${W}' | kinit bob`],
        [`echo "bob:${W}" | chpasswd`], [`echo bob:${W} | sudo chpasswd -e`], [`sudo -S id <<< "${W}"`],
        [`echo ${W} | gpg --batch --passphrase-fd 0 -d f`], [`echo ${W} | gh auth login --with-token`],
        [`[sudo] password for bob: ${W}\n`], [`bob@db's password: ${W}\n`], [`Enter passphrase for key '/h/.ssh/id': ${W}\n`],
        [`expect "assword:"\nsend "${W}\\r"`, W], [`child.expect("Password:")\nchild.sendline("${W}")`],
        [JSON.stringify(["curl", "-u", `bob:${W}`, "https://x.invalid"])],
        [JSON.stringify({ command: "wget", args: ["--user", `bob:${W}`] })],
    ]);
    kept(["echo hello | sudo -S id".replace("hello", "-n"), "echo start | tee log", "the password for bob: ask the admin team"]);
});

test("an address whose host is in a driver's own notation", () => {
    hidden([
        [`bob:${W}@tcp(db:3306)/app`], [`bob:${W}@unix(/tmp/x.sock)/app`], [`jdbc:oracle:thin:scott/${W}@db:1521:orcl`],
        [`scott/${W}@(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)))`], [`sqlplus scott/${W}@//db:1521/svc`],
        [`bob:${W}@tcp:[::1]:1433`], [`amqp://bob:${W}@[fe80::1]:5672`],
    ]);
});

test("browser automation that fills a field picked by a selector", () => {
    hidden([
        [`await page.fill('#password', '${W}')`], [`page.type("input[name=passwd]", "${W}")`],
        [`await page.locator('#api-secret').fill("${W}")`], [`page.getByLabel('Password').fill('${W}')`],
        [`cy.get('[data-testid=password]').type('${W}')`], [`driver.find_element(By.ID, "password").send_keys("${W}")`],
        [`driver.findElement(By.name("pwd")).sendKeys("${W}");`], [`document.querySelector('#password').value = '${W}'`],
        [`passwordInput.fill("${W}")`], [`{"code": "await page.fill(\\"#password\\", \\"${W}\\")"}`],
        [`fill({ selector: '#password', value: '${W}' })`],
    ]);
    kept(["await page.fill('#search', 'swordfishing')", "page.locator('#title').fill('hello there')"]);
});

test("field and new value, header pairs, columns and rows, question and answer", () => {
    const cases = [
        { field: "password", new_value: W }, { field: "apiSecret", newValue: W }, { header: "Authorization", value: W },
        { header: "X-Api-Key", value: W }, { question: "What is the password?", answer: W },
        { prompt: "Enter the passphrase", answer: W }, { headers: [["X-Api-Key", W], ["Accept", "text/html"]] },
        { columns: ["user", "password"], rows: [["bob", W]] }, { headers: ["password", "user"], values: [[W, "bob"]] },
    ];
    hidden(cases.map((c) => [JSON.stringify(c)]));
    const open = cases.filter((c) => JSON.stringify(scrubValueStrict(c)).includes(W));
    assert.deepEqual(open, []);
    kept([JSON.stringify({ columns: ["user", "host"], rows: [["bob", W]] }), JSON.stringify(["password", "username"])]);
});

test("a password file line is known by its shape", () => {
    hidden([[`db.local:5432:app:bob:${W}\n`], [`localhost:5432:*:bob:${W}`], [`*:*:app:bob:${W}`], [`10.0.0.1:3306:app:bob:${W}`]]);
    kept(["src/a.ts:12:34:error:unexpected", "app.log:1024:warn:retry:later"]);
});

test("ordinary text beside the newest rules stays readable", () => {
    kept(["Note the password: it is reset on the first visit", "the token from the cache to the disk",
        "copy the secret from staging to production", "msbuild app.sln /p:Configuration=Release /p:Platform=x64"]);
});

test("only the secret is replaced beside the newest rules", () => {
    const exact = (text, secret = W) => assert.equal(scrubStrict(text), text.split(secret).join("[REDACTED]"));
    exact(`amqp://bob:${W}@[fe80::1]:5672`);
    exact(`mysql://bob:${W}@tcp(db:3306)/app`);
    exact(`bob:p@${W}@tcp(db:3306)/app`, `p@${W}`);
    exact(`DB_PASSWORD    ${W}\nDB_HOST        db1\n`);
    exact(`printf '${W}\\n' | sudo -S -k id`);
    exact(`send "${W}\\r"  # assword`.replace(/^/, 'expect "assword:"\n'));
    exact(JSON.stringify({ field: "password", new_value: W }));
    hidden(["0f9a8b7c" + "6d5e4f3a2b1c", "Xq7mLp9/" + "Rk2vTz+Q"].map((k) => [`banana_key: ${k}`, k]));
    const made = "Xq7" + "mLp9Rk2vTz";
    assert.equal(scrubValueStrict({ banana_key: made }).banana_key, "[REDACTED]");
    kept(["ssh://git@[::1]:22", "ssh://git@//db/x", "see http://localhost:3000/@[scope]/x", "echo x | git hash-object --stdin",
        "echo src | prettier --stdin-filepath a.ts", "echo root | grep /etc/passwd", "echo done | tee passwd.log", 'storeKey: "cart"',
        "key_vault: kv-prod", "Change the password.  Then restart.\nweb  running",
        "token budget", "password visibility", "secret santa", "token count",
        '{"prompt": "Explain how password hashing works", "text": "hello"}', '{"header": "Password", "to": "the next page"}',
        "banana_key: src/App2/Main.tsx"]);
});

test("values in XML elements named by an attribute, or wrapped in CDATA", () => {
    hidden([[`<entry key="db.password">${W}</entry>`], [`<string name="api_key">${W}</string>`], [`<password><![CDATA[${W}]]></password>`],
        [`<entry key="apiSecret"><![CDATA[${W}]]></entry>`]]);
    kept(['<entry key="colour">swordfishing</entry>', "<title><![CDATA[swordfishing]]></title>"]);
});

test("a user, a slug and words between the parts of a foreign name", () => {
    assert.equal(scrubStrict(`echo "bob:${W}" | chpasswd`), 'echo "bob:[REDACTED]" | chpasswd');
    hidden([[`clave_de_acceso: ${W}`], [`cle_d_acces = "${W}"`]]);
    kept(["store_key: read-only-access", "network_key: team.shared.default"]);
});

test("the same names on other carriers, and forms found by a second look", () => {
    const k = "Xq7" + "mLp9Rk2vTz";
    hidden([[`--role-key ${k}`], [`--banana-key=${k}`], [`| role_key |\n|---|\n| ${k} |\n`], [`id  vault_key\n1   ${k}\n`], [`ENV VAULT_KEY ${k}`],
        [`name: role_key\nvalue: ${k}`], [`<add key="role_key" value="${k}" />`]].map(([t]) => [t, k]));
    hidden([[`change the password from ${W} to marlinspike`], [`UserName  Password\n--------  --------\nbob       ${W}\n`],
        [`secret "${W}";`], [`requirepass ${W};`], [`echo ${W} | htpasswd -i f bob`], [`echo ${W} | openconnect --passwd-on-stdin h`],
        [`bob:${W}@cloudsql(proj:inst)/db`], [`bob:${W}@tcp4(db:3306)/app`], [`await page.locator('#password')\n  .fill('${W}')`],
        [JSON.stringify({ answers: { "What is the DB password?": W } })], [`prive_sleutel: ${W}`], [`zugangscode: ${W}`], [`jeton_acces: ${W}`],
        [`<input type=password value=${W}>`], [`echo -e "${W}\\n${W}" | passwd bob`]]);
    hidden([["the password: to be or not " + "2b", "to be or not " + "2b"]]);
    assert.equal(scrubValueStrict({ "What is the DB password?": W })["What is the DB password?"], "[REDACTED]");
    kept(['{"Rotate the password?": "yes"}', "  password string;", "--sort-key CreatedAt", "--primary-key Id", "<input type=text value=swordfishing>"]);
});

test("a value inside word-diff marks or an echo stays remembered", () => {
    const k = "Xq7" + "mLp9Rk2vTz";
    for (const text of [`[-password: ${k}-]{+password: n3w${"Value99"}+}`, `echo -e "${k}\\n${k}" | passwd bob`,
        `password = corr ${k} (old) [x]`, `<entry key="db.password">${k}</entry>`]) {
        const filter = createFilter();
        filter.learn(text);
        filter.seal();
        assert.ok(!output({ v: filter.text(`the run printed ${k} and stopped`) }).includes(k), text);
        assert.ok(!scrubStrict(text).includes("n3w" + "Value99"), text);
    }
});

test("a password stated in a sentence", () => {
    const k = "Xq7" + "mLp9Rk2vTz";
    hidden([[`the password is ${k}`], [`The admin password is ${k}.`], [`use the database password ${k} to connect`],
        [`log in with ${k} as password`], [`log in with ${k} as the root password`], [`the passphrase for the key is ${k} and it expires`],
        [`the api key is ${k}, keep it`]].map(([t]) => [t, k]));
    for (const value of ["hunter" + 2, "s3cr" + "#t", "open" + "Sesame", "p@ss" + "word", "Sword" + "fish", "SWORD" + "FISH", "blue-horse" + "_battery"])
        hidden([[`the password is ${value}`, value]]);
    assert.equal(scrubStrict(`the password is ${k} horse battery. Next line`), "the password is [REDACTED]. Next line");
    kept(["the password is required", "the password is stored in the vault", "The token is expired.", "the secret is case-sensitive",
        "the password is user's choice", "the password is in `.env`", "the token is $API_TOKEN", "use the password field to sign in",
        "the password is hashed, see below", "the token is GitHub's", "the token is getToken() here", "the secret is os.getenvName(key)", "the secret is ({type(value).__name__})", "the token is base64 encoded", "the token is 4096 bits",
        "the secret is HS256-signed", "the token is None.", "the password is Required.", "the password is user_password"]);
    assert.equal(scrubStrict(`the password is ${k} (rotate it)`), "the password is [REDACTED] (rotate it)");
});

test("tab separated tables", () => {
    hidden([[`User\tPassword\tHost\nbob\t${W}\tdb1\n`], [`id\tapi_secret\n1\t${W}\n`], [`Variable_name\tValue\npassword\t${W}\n`],
        [`password\t${W}\tnote\n`], [`DB_PASSWORD\t${W}\n`], [`user\tpassword\tnote\nbob\t${W}\t\n`], [`Host,Name\tPassword\nh1,h2\t${W}\n`], [`\tuser,password\n\tbob,${W}\n`], [`user,password,note\t\nbob,${W},x\t\n`]]);
    kept(["password\tuser\thost\n", "Name\tSize\nweb\t10\n"]);
});

test("plain settings in upper case names stay", () => {
    kept(["APP_ENVIRONMENT=production", "NODE_ENV=development", "DB_HOST=localhost", "REDIS_HOST=localhost:6379", "BIND_ADDR=127.0.0.1",
        "LOG_LEVEL=information", "PUBLIC_URL_HOST=host.docker.internal", "DEPLOY_STAGE=staging", "APP_PORT=8080"]);
    hidden([`DB_PASSWORD=production`, `API_SECRET=localhost`].map((t) => [t, t.split("=")[1]]));
    hidden([[`APP_ENVIRONMENT=${"production" + "-9f3kq1"}`, "production-9f3kq1"], [`BIND_ADDR=${W}`]]);
});

test("tables behind tabs, indents and line numbers keep the cells beside the secret", () => {
    const exact = (text) => assert.equal(scrubStrict(text), text.split(W).join("[REDACTED]"));
    exact(`\tuser,password\n\tbob,${W}`);
    exact(`\tUSER      PASSWORD\n\tbob       ${W}`);
    exact(`1\tUser\tPassword\n2\tbob\t${W}`);
    exact(`1\tuser,password\n2\tbob,${W}`);
    exact(`     1\u2192USER      PASSWORD\n     2\u2192bob       ${W}`);
    exact(`id\tapi_secret\n1\t${W}\n`);
});

test("a secret-sounding name hides a setting word for every caller of the plain scrubber", () => {
    const { scrubSecrets } = require("../dist/security.js");
    for (const name of ["DB_PASSWORD", "API_TOKEN", "AUTH_MODE"])
        assert.ok(!scrubSecrets(`${name}=production`).includes("production"), name);
    assert.equal(scrubSecrets("APP_ENVIRONMENT=production"), "APP_ENVIRONMENT=production");
});

test("a bare word that names a password is read though it is short", () => {
    const { scrubStrict } = require("../dist/trace/sensitive.js");
    assert.equal(scrubStrict("codesecret8"), "[REDACTED]");
    assert.equal(scrubStrict("value123"), "value123");
});
