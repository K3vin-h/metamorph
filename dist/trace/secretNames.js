"use strict";
// Whether a name says its value is secret, judged by the words in it, in any case style.
const { namesForeign } = require("./secretWords.js");

// One word is enough. Also as the end of a word written flat ("dbpassword"), but not the short ones.
const ALONE = /^(?:pass|pwd|pw|pswd|psw|passwd|passw|pin|otp|totp|salt|psk|hmac|jwt|cred|seed|maiden|requirepass|masterauth|passwort|kennwort|wachtwoord|contrasena|senha|mdp|motdepasse|geheim|geheimnis|segredo|segreto|secreto)s?$/;
// "tokens" is a count far more often than a secret
const ENDING = /(?:password|passwd|passcode|passphrase|secret|credential|mnemonic|pwd|apikey|passwort|kennwort|wachtwoord|contrasena|senha|motdepasse|geheim|geheimnis|zugangscode|zugriffscode)s?$|token$/;
// "keystorepass", "ldappw": the short forms after the name of a store, a directory or an account
const SHORT = /^(?:(?:store|key|keystore|truststore|trust|ks|ts|ldap|bind|root|admin|db|dir|directory|vault|kdb|jks|p12|pfx|sudo|user|sql|sa|svc|app|mq|jmx|ssl|tls|cert|master|api|ftp|proxy|wifi|smtp|ssh)){1,2}(?:pass|pw|phrase)(?:word)?s?$/;
// What makes a "key" a secret one; a primary, sort or public key is not.
const PURPOSE = "api|secret|private|priv|signing|sign|encryption|encrypt|decryption|enc|master|access|auth|app|application|client|session|deploy|ssh|ssl|tls|jwt|hmac|licen[cs]e|recovery|backup|consumer|service|account|shared|storage|server|admin|root|webhook|cipher|crypto|unlock|activation|subscription|symmetric|aes|rsa|ecdsa|ed25519|preshared|unseal|seal|sealing|role|vault|keystore|truststore|secrets|wifi|wireless|vpn|tunnel|wpa|wep|wireguard|ipsec|kms|transit|wrapping|kek|gpg|pgp";
const FLAT_KEY = new RegExp(`(?:${PURPOSE})keys?$`);
const KEY_PURPOSE = new RegExp(`^(?:${PURPOSE})$`);
// Codes and phrases that give access or get it back. "code" or "phrase" alone does not.
const GRANT = "recovery|recover|backup|access|reset|verification|verify|security|unlock|invite|invitation|mfa|2fa|otp|sms|confirmation|activation|auth|login|secret|seed|pass";
const FLAT_GRANT = new RegExp(`(?:${GRANT})(?:codes?|phrases?|words?|answers?)$`);
const GRANT_WORD = new RegExp(`^(?:${GRANT})$`);
const CODE_WORD = /^(?:code|codes|phrase|phrases|word|words)$/;
// "key" in other European languages: secret only beside a word that says so, as in "clave_api".
const KEY_ABROAD = /^(?:schlussel|schluessel|sleutel|chiave|chave|clave|cle)s?$/;
const SECRET_ABROAD = /^(?:api|secret|secrets|secrete|secreta|secreto|segreta|segreto|privat|private|privater|privada|privata|privee|priv|prive|geheim|geheime|geheimer|acceso|acesso|accesso|acces|cifrado|chiffrement)$/;
const FLAT_ABROAD = /(?:api|secret|privat|geheim)e?r?(?:schlussel|schluessel|sleutel|chiave|chave|clave)|(?:schlussel|sleutel|chiave|chave|clave|cle)(?:api|secret|secreta|segreta|privada|privata|privee)|motdepasse|paroladordine|palavrapasse|jetond?acces|accesjeton/;
// A "key" after one of these finds or orders things; after any other unlisted word, its value decides.
const HARMLESS_KEY = /(?:primary|foreign|cache|sort|partition|public|pub|unique|composite|surrogate|natural|index|search|lookup|routing|shard|idempotency|dedup|hot|short|react|map|object|dict|row|column|field|data|group|arrow|enter|escape|tab|ctrl|alt|shift|meta|space|function|return|next|prev|translation|i18n|locale|message|feature|flag|event|option|config|setting|item|entry|list|query|param|cursor|page|turkey|monkey|donkey)$/;
// A last word that says the value only describes the secret.
const ABOUT = /^(?:name|path|file|filename|dir|url|uri|type|length|len|count|limit|field|label|header|expiry|expires|in|ttl|policy|regex|pattern|prefix|suffix|env|var|enabled|required|input|error|manager|provider|service|hint|reset|page|form|column|endpoint)$/;

function words(name) {
    // accents fold away, so "contraseña" and "schlüssel" are read as typed without them
    const tail = name.slice(-100);
    return (/^[\x00-\x7f]*$/.test(tail) ? tail : tail.normalize("NFD").replace(/\p{M}/gu, ""))
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .toLowerCase().split(/[^\p{L}\p{N}]+/u).map((w) => w === "2fa" ? w : w.replace(/\d+$/, "")).filter(Boolean);
}

function holdsSecret(name) {
    const all = words(name);
    if (namesForeign(name) && !ABOUT.test(all.at(-1) ?? ""))
        return true;
    if (all.length === 0 || ABOUT.test(all.at(-1)))
        return false;
    // a security question's answer is a password
    if (all.some((w) => /^answers?$/.test(w)) && all.some((w) => /^(?:security|secret|challenge|recovery)$/.test(w)))
        return true;
    const flat = all.join("");
    if (FLAT_ABROAD.test(flat) || (all.some((w) => KEY_ABROAD.test(w)) && all.some((w) => SECRET_ABROAD.test(w))))
        return true;
    return all.some((word, i) => ALONE.test(word) || ENDING.test(word) || FLAT_KEY.test(word) || FLAT_GRANT.test(word) || SHORT.test(word)
        || (i > 0 && /^keys?$/.test(word) && KEY_PURPOSE.test(all[i - 1]))
        || (i > 0 && CODE_WORD.test(word) && GRANT_WORD.test(all[i - 1])));
}

// after these a key may be a secret or a plain identifier: any value that is not a short word or a slug counts
const MAYBE_KEY = /(?:network|store)$/;

// "<anything> key" that no list knows: hidden when its value reads like a secret.
function unlistedKey(name) {
    const all = words(name);
    const last = all.at(-1) ?? "";
    const front = /^keys?$/.test(last) ? all.at(-2) : /keys?$/.test(last) ? last.replace(/keys?$/, "") : undefined;
    return front !== undefined && !HARMLESS_KEY.test(front);
}

// A random-looking value: long hex, or letters of both cases with a digit. A path has dots beside its slashes.
const KEYISH = /^(?:(?=\d{0,500}[a-fA-F])(?=[a-fA-F]{0,500}\d)[0-9a-fA-F]{16,500}|(?![^\n]{0,500}\/\/)(?!\/)(?!(?=[^.]{0,500}\.)[^/]{0,500}\/)(?=\D{0,500}\d)(?=[^a-z]{0,500}[a-z])(?=[^A-Z]{0,500}[A-Z])[A-Za-z0-9+/_=.-]{12,500})$/;
const PLAIN = /^(?:.{0,7}|[a-z0-9]{1,30}(?:[-_.][a-z0-9]{1,30}){1,8})$/;
function looksKey(name, value) {
    if (!unlistedKey(name))
        return false;
    const front = words(name).join("").replace(/keys?$/, "");
    return KEYISH.test(value) || (MAYBE_KEY.test(front) && !/\s/.test(value) && !PLAIN.test(value));
}

// What the redaction rules ask of a name: the words above, or one of the older spellings.

const EXEMPT = /_(?:name|path|file|filename|dir|url|uri|type|length|len|count|limit|field|label|header|expiry|expires|expires_in|ttl|policy|regex|pattern|prefix|suffix|env|var|enabled|required|input|error|manager|provider|service|seconds|ms|minutes|hours|days|expiration|lifetime|middleware)$|(?:^|_)access_key_id$/;
const STRONG = /password|passwd|passphrase|secret(?!ar)|api_?key|private_?key|access_?key|authorization|cookie|credential|mnemonic|psk|hmac|token(?![a-z])|(?:^|_)(?:pass|pwd|auth|pw|pin|otp|salt|seed|jwt)$|[._]login$|^(?:pg|db|mysql|redis|smtp)pass$/;

// Keys repeat heavily in real output, so remember the answers (bounded).
const known = new Map();

function isSensitiveName(name) {
    let answer = known.get(name);
    if (answer === undefined) {
        if (known.size >= 2000)
            known.clear();
        known.set(name, answer = sensitiveName(name));
    }
    return answer;
}

function sensitiveName(name) {
    const n = name.replace(/^-+/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
    return (STRONG.test(n) || /^[A-Z][A-Z0-9_]{2,}AUTH$/.test(name) || holdsSecret(name)) && !EXEMPT.test(n);
}

module.exports = { holdsSecret, isSensitiveName, unlistedKey, looksKey };
