"use strict";
const fs = require("fs");
const path = require("path");
const { DEFAULTS, stripJsoncComments } = require("../config.js");
const { TraceError } = require("./findSession.js");
const { isObject } = require("./requests.js");
const { attachmentTexts, headerPath } = require("./classify.js");
const { WITHHELD: UNSAFE, scrubStrict, hasTokenShape, scrubValueStrict, isDenied, deniedInCall, deniedInOutput }
    = require("./sensitive.js");

const MODES = new Set(["full", "redacted", "off"]);
// Same limits as config.js, which drops bad globs silently; here they stop the command.
const MAX_GLOBS = 100;
const MAX_GLOB_LENGTH = 256;
const MAX_TEXT = 200000;
const MAX_TITLE = 200;
const WITHHELD = "[withheld: matches a deny rule]";
const NO_CALL = "[withheld: its tool call is not in the log]";
// Shorter lines are too common to tie a text to a file.
const MIN_LINE = 8;
// Characters compared before text is withheld unchecked: per session for denied lines, per block for split secrets.
const LINE_BUDGET = 2e7;
// What each text may still compare for denied lines once the session's budget is spent.
const LINE_MINIMUM = 5e3;
const LINE_NUMBER = /^\s*\d{1,9}(?:\u2192|\t)/;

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

const isDeniedPath = (file, privacy) => file !== undefined && file !== null
    && (typeof file !== "string" || isDenied(file, privacy));

// text -> does it carry a line of a denied attachment? Copies arrive numbered, shortened or re-wrapped, so
// whole texts can't be compared.
function deniedLines(rows, privacy) {
    const byStart = new Map();
    for (const row of rows) {
        for (const item of row.type === "attachment" ? attachmentTexts(row.attachment) : []) {
            if (!isDeniedPath(item.path, privacy))
                continue;
            for (const raw of item.text.split("\n")) {
                const line = raw.replace(LINE_NUMBER, "").trim().slice(0, 200);
                if (line.length < MIN_LINE)
                    continue;
                const start = line.slice(0, MIN_LINE);
                byStart.set(start, (byStart.get(start) ?? new Set()).add(line));
            }
        }
    }
    if (byStart.size === 0)
        return () => false;
    let budget = LINE_BUDGET;
    return (text) => {
        const allowed = Math.max(budget, LINE_MINIMUM);
        let left = allowed;
        let hit = false;
        for (let i = 0; !hit && i + MIN_LINE <= text.length; i++) {
            for (const line of byStart.get(text.slice(i, i + MIN_LINE)) ?? []) {
                left -= line.length + 20;
                if (left < 0 || text.startsWith(line, i)) {
                    hit = true;
                    break;
                }
            }
        }
        budget -= allowed - left;
        return hit;
    };
}

// Shell mode ("!"): the command and the output that follows it are two plain user texts. Fed them in order.
function shellGuard(privacy) {
    let pending = false;
    let answered = false;
    return (text, cwd) => {
        const trimmed = text.trimStart();
        if (trimmed.startsWith("<bash-input>")) {
            const command = trimmed.slice("<bash-input>".length).split("</bash-input>")[0];
            pending = deniedInCall("Bash", { command }, cwd, privacy);
            answered = false;
            return pending;
        }
        // stdout and stderr can come in separate rows, with notices in between: the decision holds until the next
        // command, or an assistant turn (an empty text) after some output
        if (!/^<bash-(?:stdout|stderr)>/.test(trimmed)) {
            pending &&= !(text === "" && answered);
            return false;
        }
        answered = true;
        return pending || deniedInOutput(text, cwd, privacy);
    };
}

// Decided once, so a step, its chip parts and its linked error can't disagree. A decision is false or the
// text shown instead of the content.
function decide(rows, steps, privacy) {
    const cwd = rows.find((r) => typeof r.cwd === "string")?.cwd;
    const quoted = deniedLines(rows, privacy);
    const quotes = (text) => quoted(text)
        || text.split("\n").some((line) => isDeniedPath(headerPath(line) ?? undefined, privacy));
    // A row without a folder of its own is judged in the session's, in every check alike.
    const folder = (own) => typeof own === "string" && own ? own : cwd;
    const byStep = new Map();
    const calls = steps.filter((s) => s.toolUseId);
    for (const s of calls) {
        const call = s.linkTo ?? s.n;
        const results = [...(s.earlier ?? []), s.result].filter((r) => typeof r === "string");
        const denied = s.unlinked ? NO_CALL
            : (s.linkTo === null && deniedInCall(s.tool, s.rawInput, folder(s.cwd), privacy))
                || results.some((r) => deniedInOutput(r, folder(s.cwd), privacy)) ? WITHHELD : false;
        byStep.set(call, byStep.get(call) || denied);
    }
    // id -> decision, folder of the call, and the result texts already checked.
    const byId = new Map();
    for (const s of calls) {
        byStep.set(s.n, byStep.get(s.linkTo ?? s.n));
        const seen = byId.get(s.toolUseId) ?? { denied: false, cwd: folder(s.cwd), checked: new Set() };
        seen.denied ||= byStep.get(s.n);
        for (const result of [...(s.earlier ?? []), s.result])
            seen.checked.add(result);
        byId.set(s.toolUseId, seen);
    }
    const shell = shellGuard(privacy);
    const shellTexts = new Set();
    for (const s of steps) {
        const text = s.input ?? s.result;
        if (s.toolUseId || s.type === "reply") {
            shell(""); // the assistant has spoken
            continue;
        }
        if (typeof text !== "string")
            continue;
        const typed = shell(text, folder(rows[s.row]?.cwd));
        // an empty output says nothing, and every other empty one looks the same
        if (typed && text.replace(/<\/?bash-(?:stdout|stderr)>/g, "").trim())
            shellTexts.add(text.trim());
        byStep.set(s.n, typed || shellTexts.has(text.trim()) || quotes(text) ? WITHHELD : false);
    }
    return { privacy, cwd, byStep, byId, shellTexts, quotes };
}

// Tool parts follow their call, and their own copy is checked too: a stored blob can differ from the
// transcript. Injected files and notes have no call, so their own path and text decide.
function isPartDenied(part, { privacy, cwd, byId, shellTexts, quotes }) {
    if (part.unlinked)
        return NO_CALL;
    if (part.crosses || part.unchecked)
        return UNSAFE;
    if (part.shellDenied)
        return WITHHELD;
    if (part.toolUseId !== undefined) {
        const call = byId.get(part.toolUseId);
        if (!call)
            return NO_CALL;
        if (call.denied)
            return call.denied;
        const denied = (!call.checked.has(part.text) && deniedInOutput(part.text, call.cwd, privacy))
            || (part.raw !== undefined && deniedInCall(part.tool, part.raw, call.cwd, privacy));
        return denied ? WITHHELD : false;
    }
    const denied = isDeniedPath(part.path, privacy) || isDeniedPath(part.section, privacy)
        || (part.matched === true && deniedInOutput(part.text, cwd, privacy))
        || (part.injected === true && (shellTexts.has(part.text.trim()) || quotes(part.text)));
    return denied ? WITHHELD : false;
}

// Text is split into parts before it is scrubbed, so a secret can lie across two of them. The whole block is
// scrubbed once, and a part that is not found in it, in order, is withheld.
function crossesSplit(whole) {
    let safe;
    let at = 0;
    let budget = LINE_BUDGET;
    return (text) => {
        if (text === whole)
            return false;
        safe ??= scrubStrict(whole);
        if (safe === whole)
            return false;
        let piece = text;
        let found = safe.indexOf(piece, at);
        if (found === -1) {
            piece = scrubStrict(text);
            found = safe.indexOf(piece, at);
        }
        // A miss rescans the rest of the block; too many of them and the rest is withheld unchecked.
        budget -= (found === -1 ? safe.length : found + piece.length) - at;
        if (found !== -1)
            at = found + piece.length;
        return found === -1 || budget < 0;
    };
}

// raw: the tool input behind the text, scrubbed by key name as well.
function present({ text, raw, denied }) {
    const original = String(text ?? "");
    const length = original.length;
    const withhold = (why) => ({ text: why, redacted: false, withheld: true, truncated: false, length });
    if (denied)
        return withhold(typeof denied === "string" ? denied : WITHHELD);
    // Scrub before cutting, so a secret across the cut can't slip through half-matched.
    const safe = raw === undefined || raw === null ? scrubStrict(original) : scrubValueStrict(raw);
    if (safe === UNSAFE)
        return withhold(UNSAFE);
    const scrubbed = typeof safe === "string" ? safe : JSON.stringify(safe, null, 2);
    return { text: scrubbed.slice(0, MAX_TEXT), redacted: scrubbed !== original, withheld: false,
        truncated: scrubbed.length > MAX_TEXT, length };
}

// head: what a withheld title keeps (the tool, and the kind of a denial). The rest can quote the command or the
// file, so only a logged path may follow it.
function presentTitle(text, { denied, head, paths, pick } = {}) {
    let title = String(text ?? "");
    if (denied) {
        const file = paths?.find((p) => p.label === "logged" && typeof p.path === "string");
        title = head ? `${head} · ${file ? file.path : "[withheld]"}` : "[withheld]";
    }
    // Scrubbed whole, before anything cuts it: a secret may contain " · " or a line break.
    const safe = scrubStrict(title);
    return (pick && !denied ? pick(safe).trim().split("\n")[0] : safe).replace(/\s+/g, " ").slice(0, MAX_TITLE);
}

// Token openings that take no "_" after their own, for a name whose separators left a stray one there.
const TOKEN_HEAD = /(?<![A-Za-z0-9])(?:github_pat_[A-Za-z0-9_]{22}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30}|whsec_[A-Za-z0-9+/=]{16}|lin_api_[A-Za-z0-9]{32}|sbp_[A-Za-z0-9]{32}|[rsp]k_(?:live|test)_[A-Za-z0-9]{16})/;
// "sk", "pk_lookup", "sk-learn": words, which the "sk-" rule would read as a key once "__" joins more to them.
const KEY_WORD = /^[sp]k(?:[_-][a-z_-]*)?$/;
const MAX_NAME_PARTS = 16;
// Far above any real name: a longer one is withheld unscanned, so a crafted log cannot stall or crash the scan.
const MAX_NAME_LENGTH = 2000;

// Stands for "__" while a whole name is scrubbed, so a word in one piece does not make a secret of the next.
const PIECE_END = "\uE002";

// A tool or skill name. "__" and ":" hide where a secret starts or split it, so each piece is scrubbed, and each run
// of pieces without them is checked for token shapes. Names only: in a title or a sentence ":" is ordinary.
function presentName(name) {
    if (String(name).length > MAX_NAME_LENGTH)
        return "[withheld]";
    // Pieces at even places, the separators between them at odd ones.
    const cut = String(name).split(/(__|:)/);
    const parts = cut.filter((_, i) => i % 2 === 0);
    // Does a run of neighbouring pieces, joined, look like a token? keep: "__" stays, since a token may hold it.
    const joins = (pieces, keep) => pieces.some((part, i) => {
        let run = part;
        return pieces.slice(i + 1).some((next, k) =>
            hasTokenShape(run += (keep && cut[2 * (i + k) + 1] === "__" ? "__" : "") + next));
    });
    // The whole name too: a token may hold "__" itself. Trimmed pieces catch a stray "_" beside a separator.
    const hidden = parts.length > MAX_NAME_PARTS || hasTokenShape(String(name))
        || parts.some((part) => scrubStrict(part) !== part)
        || joins(parts) || joins(parts.map((part) => KEY_WORD.test(part) ? "" : part), true)
        || joins(parts.map((part) => part.replace(/^_+|_+$/g, "")))
        || TOKEN_HEAD.test(String(name).replace(/_+:[_:]*|:_[_:]*|_{3,}[_:]*/g, "_"));
    return hidden ? "[withheld]"
        : presentTitle(String(name).replaceAll("__", PIECE_END)).replaceAll(PIECE_END, "__");
}

module.exports = { MAX_NAME_LENGTH, presentName, readConfig, loadPrivacy, decide, isDeniedPath, isPartDenied, crossesSplit, shellGuard, present, presentTitle };
