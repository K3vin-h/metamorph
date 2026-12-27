"use strict";
// metamorph's own privacy settings, and whether they deny a path. Apart from privacy.js, so that the facts load none of
// the text filter.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DEFAULTS, stripJsoncComments } = require("../config.js");
const { denyPlaces, compileGlobs: compile } = require("../permissions.js");
const { TraceError } = require("./findSession.js");
const { LOGIN_GLOBS, LOGIN_HINT } = require("./loginFiles.js");
const { isObject } = require("./requests.js");

const MODES = new Set(["full", "redacted", "off"]);
// Same limits as config.js, which drops bad globs silently; here they stop the command.
const MAX_GLOBS = 100;
const MAX_GLOB_LENGTH = 256;

const isGlob = (g) => typeof g === "string" && g.length > 0 && g.length <= MAX_GLOB_LENGTH;

// null when the file does not exist; any other failure stops the command.
function readConfig(file) {
    let raw;
    try {
        raw = fs.readFileSync(file, "utf8");
    }
    catch (err) {
        // A broken link is a config that got lost, not one that was never written.
        if (err.code === "ENOENT" && !fs.lstatSync(file, { throwIfNoEntry: false }))
            return null;
        throw new TraceError(`Can't read privacy config ${file} (${err.code})`);
    }
    try {
        return { file, config: JSON.parse(stripJsoncComments(raw)) };
    }
    catch {
        throw new TraceError(`Invalid JSON in privacy config ${file}`);
    }
}

function readSettings({ file, config }) {
    const bad = (what) => new TraceError(`Invalid privacy config ${file}: ${what}`);
    if (!isObject(config))
        throw bad("not an object");
    const read = config.read === undefined ? {} : config.read;
    if (!isObject(read))
        throw bad("read must be an object");
    const transcripts = read.transcripts === undefined ? DEFAULTS.read.transcripts : read.transcripts;
    if (!MODES.has(transcripts))
        throw bad('read.transcripts must be "full", "redacted" or "off"');
    const denyGlobs = read.denyGlobs === undefined ? DEFAULTS.read.denyGlobs : read.denyGlobs;
    if (!Array.isArray(denyGlobs) || denyGlobs.length > MAX_GLOBS || !denyGlobs.every(isGlob))
        throw bad(`read.denyGlobs must be at most ${MAX_GLOBS} strings of 1 to ${MAX_GLOB_LENGTH} characters`);
    if (transcripts === "off")
        throw new TraceError(`Transcript reading is off. Set read.transcripts to "redacted" in ${file} to use trace.`);
    return { denyGlobs };
}

function loadPrivacy(dataRoot, pluginRoot, claudeRoot) {
    const found = readConfig(path.join(dataRoot, "config.jsonc")) ?? readConfig(path.join(pluginRoot, "config.jsonc"));
    const settings = found ? readSettings(found) : { denyGlobs: DEFAULTS.read.denyGlobs };
    return { ...settings, claudeRoot };
}

// ---------------------------------------------------------------- denied paths

// The parked scanners in sensitive.js use this too.

// Source files (secrets.ts, credentialsProvider.ts) stay readable; bare and data files do not.
const DATA = ["json", "yaml", "yml", "toml", "ini", "env", "txt", "csv", "xml", "properties", "bak", "enc", "gpg", "db"];
const DENY_ALWAYS = Object.freeze([
    "**/.env*/**", "**/*.env*", "**/*credentials", "**/*credentials*/**", "**/secrets", "**/secrets/**",
    ...DATA.flatMap((ext) => [`**/*credentials*.${ext}`, `**/secrets.${ext}`, `**/secrets-*.${ext}`, `**/secrets_*.${ext}`]),
    // the folders themselves too, so "grep -r . ~/.ssh" is caught
    "**/.ssh", "**/.ssh/**", "**/.aws", "**/.aws/**", "**/.gnupg", "**/.gnupg/**", "**/.kube", "**/.kube/**",
    "**/.netrc", "**/.pgpass", "**/*.pem", "**/*.key",
    "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*", "**/service-account*.json", "**/.config/gh/hosts.yml",
    "proc/*/environ", "**/.*_history", ...LOGIN_GLOBS,
]);
// Every built-in glob needs one of these in the path: a cheap test before the big regex.
const BUILTIN_HINT = /\.env|environ|credentials|(?<!(?:sealed|external)[-_.]|workflows\/[\w-]{1,40})secrets|\.ssh|\.aws|\.gnupg|netrc|pgpass|\.pem|\.key|id_(?:rsa|ed25519|ecdsa)|service-account|hosts\.yml|_history/i;

const BUILTIN = compile(DENY_ALWAYS, false);

const UNTIDY = /\/(?:\.{1,2}(?:\/|$)|\/|$)/;

// One compiled deny check per privacy object, shared by isDenied and the scanners.
const cache = new WeakMap();

function compiled(privacy) {
    let entry = cache.get(privacy);
    if (!entry) {
        const globs = privacy.denyGlobs ?? [];
        const places = denyPlaces(globs, privacy.claudeRoot, true);
        // all of them: "/?x" also reads as an optional "/"
        const reads = (user) => (rel) => ((BUILTIN_HINT.test(rel) || LOGIN_HINT.test(rel)) && BUILTIN.test(rel)) || (user !== null && user.test(rel));
        // the base matched none of these as places, so the old "?" reading is not added to them
        const placed = compile(places.rooted, true, true, true, false);
        const relative = reads(compile(globs));
        // The Claude folder as written too: with a backslash or a drive letter it is not the same folder
        const root = path.posix.resolve("/", privacy.claudeRoot);
        const under = (abs) => (abs.startsWith(root + "/") ? abs.slice(root.length + 1) : abs.slice(1));
        // no "?" as any one character, no "/" or "~/" place, no link: it only ever takes a denial away. Only the
        // scanners ask it, so it is made when they do.
        let plain;
        const literal = (abs) => (plain ??= reads(compile(globs, true, true, false)))(under(abs));
        const hit = (abs) => {
            const spelled = places.spell(abs);
            return (root !== places.roots[0] && relative(under(abs))) || spelled.relative.some(relative)
                || (placed !== null && spelled.rooted.some((p) => placed.test(p)));
        };
        // A log also writes the home folder as ~ or $HOME: read that way too, a link or not.
        const tilde = /^(?:.*?\/)?(?:~|\$HOME|\$\{HOME\})(?=\/|$)/;
        const homeHit = (file, base) => {
            if (!file.includes("~") && !file.includes("HOME") && !base.includes("~"))
                return false;
            const piece = slashes(file);
            // a "~" that starts the file is the one that is home, not one in the folder before it
            const joined = piece.startsWith("/") ? piece : /^(?:~|\$HOME|\$\{HOME\})(?:\/|$)/.test(piece) ? `/${piece}` : `${base}/${piece}`;
            return tilde.test(joined) && hit(absolute(joined.replace(tilde, () => slashes(os.homedir())), "/"));
        };
        cache.set(privacy, entry = { root, roots: places.roots, literal, hit, homeHit });
    }
    return entry;
}

// The one reading of a path: forward slashes, no drive letter, absolute. ".." inside a name stays as it is.
const slashes = (file) => file.replace(/\\/g, "/").replace(/^[A-Za-z]:/, "");

function absolute(file, base) {
    const piece = slashes(file);
    const abs = piece.startsWith("/") ? piece : `${base}/${piece}`;
    // resolve only what needs it: it is the slow part on large output
    return abs[0] !== "/" || UNTIDY.test(abs) ? path.posix.resolve("/", abs) : abs;
}

// Is this one path denied? Fails closed on the roots and on anything unreadable, and folds case everywhere.
function isDenied(file, privacy) {
    try {
        const { root, roots, hit, homeHit } = compiled(privacy);
        const abs = absolute(file, "/");
        return abs === "/" || abs === root || roots.includes(abs) || hit(abs) || homeHit(file, "/");
    }
    catch {
        return true;
    }
}

const isDeniedPath = (file, privacy) => file !== undefined && file !== null
    && (typeof file !== "string" || isDenied(file, privacy));

module.exports = { readConfig, loadPrivacy, isDeniedPath, isDenied, compiled, absolute, slashes };
