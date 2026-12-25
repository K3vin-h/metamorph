"use strict";
// "password", "passcode", "PIN", "secret", "access code", "login data" and "recovery code" in other languages.
// Names are compared folded (no accents, lower case), running text as written, with or without accents.

// scripts written with spaces between words, in Latin letters: a word takes a short ending
const LATIN = ["passwort", "kennwort", "zugangscode", "zugriffscode", "zugangsdaten", "anmeldedaten", "wiederherstellungscode",
    "contraseña", "clave de acceso", "código de acceso", "código de recuperación", "datos de acceso", "credenciales",
    "mot de passe", "code d'accès", "code de récupération", "code secret", "identifiants de connexion",
    "parola d'ordine", "codice di accesso", "codice di recupero", "credenziali",
    "senha", "palavra-passe", "palavra-chave", "código de recuperação", "wachtwoord", "toegangscode", "herstelcode", "inloggegevens",
    "lösenord", "lösen", "åtkomstkod", "återställningskod", "adgangskode", "adgangsnøgle", "passord", "salasana", "tunnusluku", "lykilorð",
    "hasło", "kod dostępu", "kod odzyskiwania", "heslo", "přístupový kód", "lozinka", "šifra", "geslo", "jelszó", "jelszava", "parolă",
    "parola", "slaptažodis", "parool", "şifre", "erişim kodu", "kurtarma kodu", "kata sandi", "kata laluan", "kode akses",
    "mật khẩu", "mã truy cập", "nenosiri", "iphasiwedi", "wagwoord", "pasahitza", "contrasinal", "fjalëkalimi", "lozinku", "nywila",
    // further languages, and the short forms people type
    "pswd", "psswd", "mdp", "sandi", "kode sandi", "zaporka", "contrasenya", "parole", "parol", "şifrə", "pasvorto", "cyfrinair",
    "focal faire", "facal-faire", "ger-tremen", "loyniorð", "passwuert", "wachtwurd", "modpas", "fjalëkalim", "fjalëkalimin", "tenimiafina",
    "kupuhipa", "upu faaulu", "kalmar sirri", "okwuntughe", "ọrọ igbaniwọle", "igama lokugqithisa", "lephaswete", "furaha sirta", "ijambobanga",
    "tembung sandhi", "kecap sandi", "hudyat", "mật mã", "lykilorði", "salasanasi", "hasła", "hasłem", "parolă", "heslem"];
// other scripts: found anywhere in a word, so that prefixes, particles and case endings do not hide them
const OTHER = ["пароль", "парол", "пин-код", "пинкод", "секрет", "код доступа", "код восстановления", "кодовое слово", "лозинк",
    "лозинка", "гасло", "нууц үг", "құпия сөз", "сырсөз", "рамз", "κωδικ", "συνθηματικ", "μυστικ",
    "كلمة المرور", "كلمة السر", "الرقم السري", "رمز الدخول", "رمز المرور", "رمز عبور", "گذرواژه", "پاس ورڈ",
    "סיסמה", "סיסמא", "סיסמת", "קוד סודי", "קוד גישה", "पासवर्ड", "कूटशब्द", "गुप्त कोड", "পাসওয়ার্ড", "ਪਾਸਵਰਡ", "પાસવર્ડ",
    "கடவுச்சொல்", "పాస్‌వర్డ్", "ಪಾಸ್‌ವರ್ಡ್", "പാസ്‌വേഡ്", "රහස්පදය", "รหัสผ่าน", "ລະຫັດຜ່ານ", "ពាក្យសម្ងាត់", "စကားဝှက်",
    "密码", "密碼", "口令", "密钥", "密鑰", "秘钥", "验证码", "驗證碼", "授权码", "访问码", "提取码", "恢复代码",
    "パスワード", "パスコード", "暗証番号", "合言葉", "秘密鍵", "認証コード", "비밀번호", "비번", "암호", "인증번호",
    "პაროლი", "გასაღები", "գաղտնաբառ", "የይለፍ ቃል",
    "ማለፊያ ቃል", "መሕለፊ ቃል", "калит", "нууц", "гаслом", "сырсөз", "ಗುಪ್ತಪದ", "ಗುಪ್ತ ಪದ", "গোপন কোড", "গোপন শব্দ", "مرموز", "پټ نوم",
    "وشەی نهێنی", "פאראל", "පාස්වර්ඩ්", "මුරපදය", "शब्दकूट", "गोप्यशब्द", "暗号", "通关密语", "密匙", "パス ワード", "암호문"];

// most names are plain ASCII: nothing to take apart
const fold = (text) => /^[\x00-\x7f]*$/.test(text) ? text.toLowerCase() : text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/ß/g, "ss").replace(/ł/g, "l").replace(/ø/g, "o").replace(/ı/g, "i");

// spaces, hyphens and underscores between the words of a name stand for one another
const source = (words) => [...new Set(words)].sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[ -]/g, "[ _-]?").replace(/'/g, "['’ _]?")).join("|");

const FOLDED = new RegExp(`(?:(?<![a-z])(?:${source(LATIN.map(fold))})[a-z]{0,3}(?![a-z])|${source(OTHER.map(fold))})`, "u");
// the same in running text; no \b, which knows ASCII only
const WRITTEN = `(?:(?<![\\p{L}\\p{M}])(?:${source(LATIN.concat(LATIN.map(fold)))})\\p{L}{0,3}(?![\\p{L}\\p{M}])`
    + `|(?:${source(OTHER.concat(OTHER.map((w) => w.normalize("NFD"))))})[\\p{L}\\p{M}]{0,4})`;

// The big patterns run only on a text that holds one of the words: the same words without the boundary checks,
// as a tree of shared beginnings, are far cheaper. Whole phrases: "access" or "secret" alone are in every log.
function tree(words) {
    const root = new Map();
    for (const w of words) {
        let node = root;
        // a space or hyphen in a phrase stands for any of them, or none
        for (const c of w.replace(/[ -]/g, " "))
            node = node.get(c) ?? node.set(c, new Map()).get(c);
        node.set("", null);
    }
    const emit = (node) => {
        // a word that ends here makes what would follow needless
        if (node.has(""))
            return "";
        const parts = [...node].map(([c, next]) => (c === " " ? "[ _-]?" : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) + emit(next));
        return parts.length === 1 ? parts[0] : `(?:${parts.join("|")})`;
    };
    return new RegExp(emit(root));
}
const forms = (words) => words.flatMap((w) => [w.toLowerCase(), fold(w), w.normalize("NFD").toLowerCase()]);
const LATIN_STEM = tree(forms(LATIN));
const OTHER_STEM = tree(forms(OTHER));
// the marks of the scrub are in no word
const isForeign = (text) => /[^\x00-\x7f\ue000\ue001]/.test(text);
const holds = (lower) => LATIN_STEM.test(lower) || isForeign(lower) && OTHER_STEM.test(lower);
const mayHold = (text) => holds(text.toLowerCase());
// Whether WRITTEN can match: in ASCII only its words in ASCII can, and those without the slow tables of Unicode.
const PLAINLY_WRITTEN = new RegExp(`(?<![A-Za-z])(?:${source(LATIN.concat(LATIN.map(fold)).filter((w) => /^[\x00-\x7f]+$/.test(w)))})[A-Za-z]{0,3}(?![A-Za-z])`, "i");
const mayStand = (text) => isForeign(text) || PLAINLY_WRITTEN.test(text);

const namesForeign = (name) => {
    const folded = fold(name.slice(-100));
    return holds(folded) && FOLDED.test(folded);
};

module.exports = { fold, mayHold, mayStand, isForeign, namesForeign, WRITTEN };
