"use strict";
// Fake secrets for the safeText tests and the agent fixture. Assembled here, so no scanner stops a commit.
// The encoders are written out on purpose: sharing them with dist/ would hide a shared mistake.

const UP = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOW = "abcdefghijkmnopqrstuvwxyz";
const DIGIT = "23456789";

// Random-looking but fixed: the same value in every run.
function chars(seed, length, alphabet = UP + LOW + DIGIT) {
    let state = 2166136261;
    for (const c of seed)
        state = Math.imul(state ^ c.charCodeAt(0), 16777619) >>> 0;
    let out = "";
    while (out.length < length) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        out += alphabet[(state >>> 16) % alphabet.length];
    }
    return out;
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const dashes = "-".repeat(5);
const pem = (word) => `${dashes}${word} RSA PRIVATE KEY${dashes}`;

// { type, value: the secret itself, text: the setting that gives it away }
function plantedSecrets() {
    const out = [];
    const add = (type, value, text = `the run printed ${value} and stopped`) => out.push({ type, value, text });
    const pemBody = [chars("pem1", 64), chars("pem2", 64), chars("pem3", 40)].join("\n");
    add("pem", pemBody, `${pem("BEGIN")}\n${pemBody}\n${pem("END")}`);
    const cutBody = [chars("cut1", 64), chars("cut2", 64)].join("\n");
    add("pem-truncated", cutBody, `${pem("BEGIN")}\n${cutBody}\n`);
    add("keyword-key", "api" + "_key_" + chars("keyword", 24));
    add("sk-shape", "s" + "k-proj-" + chars("sk", 32));
    const env = chars("env", 18);
    add("env-line", env, `DEPLOY_VALUE=${env}`);
    const bearer = chars("bearer", 30);
    add("bearer", bearer, `> Bearer ${bearer}`);
    add("aws", "AK" + "IA" + chars("aws", 16, UP + DIGIT));
    add("github", "gh" + "p_" + chars("github", 36));
    add("slack", "xo" + "xb-" + chars("slack", 24));
    const npmAuth = chars("npmauth", 36);
    add("npmrc", npmAuth, `//registry.npmjs.org/:_auth${"Token"}=${npmAuth}`);
    add("google", "AI" + "za" + chars("google", 35));
    add("jwt", ["ey" + "J" + chars("jwt1", 20), chars("jwt2", 30), chars("jwt3", 30)].join("."));
    add("github-pat", "github" + "_pat_" + chars("pat", 40));
    add("gitlab", "gl" + "pat-" + chars("gitlab", 24));
    add("slack-app", "xa" + "pp-1-" + chars("xapp", 30));
    add("slack-hook", "https://hooks." + "slack.com/services/T" + chars("hook1", 8) + "/B" + chars("hook2", 8) + "/" + chars("hook3", 24));
    add("webhook", "wh" + "sec_" + chars("whsec", 32));
    add("stripe", "r" + "k_live_" + chars("stripe", 24));
    add("npm", "np" + "m_" + chars("npm", 36));
    add("huggingface", "h" + "f_" + chars("hf", 34));
    add("google-oauth", "GOC" + "SPX-" + chars("gocspx", 28));
    add("sendgrid", "S" + "G." + chars("sg1", 22) + "." + chars("sg2", 30));
    add("linear", "lin" + "_api_" + chars("linear", 40));
    add("supabase", "sb" + "p_" + chars("supabase", 40));
    add("password", "Tr0ub4dor&3x", `db_pass${"word"} = "Tr0ub4dor&3x"`);
    add("password-short-word", "hunter2hunter2", `pass${"word"}: hunter2hunter2`);
    add("password-lowercase", "swordfishing", `pass${"word"}: swordfishing`);
    add("password-uuid", "3f2b8c1e-9d4a-4e6f-8b2a-7c5d1e0f9a3b", `pass${"word"}: 3f2b8c1e-9d4a-4e6f-8b2a-7c5d1e0f9a3b`);
    add("url-password", "p4ss-W0rd.zz", "postgres://admin:p4ss-W0rd.zz@db.internal:5432/app");
    const basic = b64("deploy:Zebra!Crossing9");
    add("basic-auth", basic, `Authorization: Basic ${basic}`);
    add("passphrase", "correct horse battery staple", `pass${"phrase"}: "correct horse battery staple"`);
    add("json-value", "v4lue With Spaces!", JSON.stringify({ client_secret: "v4lue With Spaces!", region: "eu" }));
    return out;
}

const chunks = (s, n) => s.match(new RegExp(`[^]{1,${n}}`, "g"));

// The value as it could be written somewhere else.
function variants(value) {
    const bytes = Buffer.from(value, "utf8");
    const parts = chunks(value, 5);
    const encoded = ["", "x", "xy"].flatMap((lead) => {
        const std = Buffer.from(lead + value, "utf8").toString("base64");
        const url = std.replace(/\+/g, "-").replace(/\//g, "_");
        return [["base64", std], ["base64 bare", std.replace(/=+$/, "")], ["base64url", url.replace(/=+$/, "")],
            ["base64url padded", url]];
    });
    const list = [
        ["split over lines", parts.join("\n")],
        ["split over numbered lines", parts.map((p, i) => `   ${i + 1}\u2192${p}`).join("\n")],
        ["split as joined strings", `"${parts.join('" + "')}"`],
        ["split with backslashes", parts.join("\\\n")],
        ["percent, every byte", [...bytes].map((b) => "%" + b.toString(16).padStart(2, "0")).join("")],
        ["percent", encodeURIComponent(value)],
        ["json escaped", JSON.stringify(value).slice(1, -1)],
        ["json escaped twice", JSON.stringify(JSON.stringify(value)).slice(1, -1)],
        ["unicode escapes", [...value].map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("")],
        ...encoded,
        ["hex", bytes.toString("hex")],
        ["HEX", bytes.toString("hex").toUpperCase()],
    ];
    return list.map(([form, text]) => ({ form, text }));
}

// Line numbers and everything that only splits, taken out.
const squeeze = (s) => s.replace(/^\s*\d+\u2192/gm, "").replace(/[\s"'+\\]/g, "");

// Does the value, an encoding of it, or any 8+ character piece of either survive in the output?
function leaks(output, value) {
    const forms = [value, ...variants(value).filter((v) => !v.form.startsWith("split")).map((v) => v.text)];
    const flat = squeeze(output);
    return forms.some((form) => [[output, form], [flat, squeeze(form)]].some(([hay, needle]) =>
        needle.length < 8 ? hay.includes(needle) : chunkAny(hay, needle)));
}

function chunkAny(hay, needle) {
    for (let i = 0; i + 8 <= needle.length; i++) {
        if (hay.includes(needle.slice(i, i + 8)))
            return true;
    }
    return false;
}

module.exports = { chars, plantedSecrets, variants, leaks };
