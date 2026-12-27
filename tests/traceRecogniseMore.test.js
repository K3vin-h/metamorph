"use strict";
// Secrets recognised by how they stand, not by a list of names: labels in any language, sentences, calls, programs.
const test = require("node:test");
const assert = require("node:assert");
const { scrubStrict, scrubValueStrict } = require("../dist/trace/sensitive.js");
const { removed } = require("../dist/trace/keyShape.js");

const W = "sword" + "fishing";
const V = "Xq7" + "!mLp9Rk2";

// every case must lose its secret and stay readable to learning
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

test("labels in other languages and scripts", () => {
    const labels = ["Hasło", "heslo", "Lösenord", "adgangskode", "passord", "salasana", "jelszó", "lozinka", "geslo", "parolă", "şifre",
        "kata sandi", "mật khẩu", "nenosiri", "Пароль", "пароля", "пин-код", "лозинка", "гасло", "Κωδικός", "συνθηματικό", "كلمة المرور",
        "كلمة السر", "סיסמה", "पासवर्ड", "পাসওয়ার্ড", "கடவுச்சொல்", "รหัสผ่าน", "密码", "密碼", "口令", "パスワード", "暗証番号", "비밀번호", "암호",
        "პაროლი", "գաղտնաբառ", "گذرواژه", "Zugangsdaten", "code d'accès", "código de recuperación", "Wiederherstellungscode"];
    hidden(labels.flatMap((l) => [[`${l}: ${W}`], [`${l} = ${W}`], [`{"${l}": "${W}"}`], [`${l}：${W}`]]));
    hidden([["密码是" + W], ["パスワードは" + W], ["비밀번호는 " + W], [`das Passwort ist ${W}`], [`mot de passe est ${W}`], [`пароль это ${W}`],
        [`Пароль: три ${W} слона`], [`密码： ${W}。`]]);
    assert.ok(!JSON.stringify(scrubValueStrict({ "пароль": W, "密码": W })).includes(W));
});

test("any short label before a value that reads like a password", () => {
    hidden(["Accès", "Zugang", "for the router", "wifi guest", "the printer", "Entry", "入口", "вход"].flatMap((l) => [[`${l}: ${V}`, V], [`${l} = ${V}`, V]]));
    kept(["commit: 3a9f57a1b2c4d5e6", "version: 2.14.0-rc.1", "path: src/App2/Main.tsx", "url: https://example.test/a?b=1",
        "Model: iPhone15Pro", "runtime: Node18", "Date: 2026-12-24T10:00:00Z", "size: 1024KB", "name: Utf8Decoder", "owner: anna@example.test",
        "integrity: sha512-Xq7mLp9Rk2vTzAbC==", "status: ok", "Wrong password: try again later"]);
});

test("a password stated in a sentence, whatever it looks like", () => {
    hidden([
        [`${W} is the password`], [`${W} is our admin password.`], [`use ${W} as the password`], [`use ${W} for the login`],
        [`admin / ${W}`], [`root/admin user / ${W}`], [`https://box.example.test / ${W}`], [`anna@example.test / ${W}`], [`pw ${W}`], [`PW: ${W}`],
        [`the password is ${W}`], [`the passphrase is correct horse ${W}`], [`The passphrase: "three green ${W} frogs"`],
        [`passphrase "three green ${W} frogs"`], [`What is the database password?\n${W}\n`], [`"What is the Wi-Fi password?"="${W}"`],
        [`"Welches Passwort?"="${W}"`], [`"Какой пароль?"="${W}"`],
    ]);
    kept(["the password is required", "the password is stored in the vault", "the token is valid for 24h", "the secret is not set",
        "this is the password", "use it as the password", "src / components", "and / or", "read / write", "the token is a JWT"]);
});
