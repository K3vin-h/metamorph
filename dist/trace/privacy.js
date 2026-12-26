"use strict";
const { attachmentTexts, headerPath } = require("./classify.js");
const { WITHHELD: UNSAFE, scrubStrict, hasTokenShape, scrubValueStrict, deniedInCall, deniedInOutput }
    = require("./sensitive.js");
const { readConfig, loadPrivacy, isDeniedPath } = require("./privacySettings.js");
const { holdsLogins } = require("./loginFiles.js");
const { MIN_LINE, LINE_NUMBER, lineMatcher } = require("./pieces.js");

const MAX_TEXT = 200000;
const MAX_TITLE = 200;
const WITHHELD = "[withheld: matches a deny rule]";
const NO_CALL = "[withheld: its tool call is not in the log]";
// Characters compared before text is withheld unchecked: per session for denied lines, per block for split secrets.
const LINE_BUDGET = 2e7;
// What each text may still compare for denied lines once the session's budget is spent.
const LINE_MINIMUM = 5e3;

// text -> does it carry a line of a denied attachment?
function deniedLines(rows, privacy) {
    const lines = lineMatcher({ budget: LINE_BUDGET, least: LINE_MINIMUM });
    for (const row of rows) {
        for (const item of row.type === "attachment" ? attachmentTexts(row.attachment) : []) {
            if (isDeniedPath(item.path, privacy) || holdsLogins(item.text))
                lines.addLines(item.text);
        }
    }
    return lines.quotes;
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
    const quotes = (text) => quoted(text) || holdsLogins(text)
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

// "auth:login-flow", "password:reset-flow": lower-case words only, so no value is read into the second part.
const SKILL_NAME = /^[a-z]{1,30}(?:[-_][a-z]{1,30}){0,8}:[a-z]{1,30}(?:-[a-z]{1,30}){0,8}$/;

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
    if (!hidden && SKILL_NAME.test(String(name)))
        return String(name);
    return hidden ? "[withheld]"
        : presentTitle(String(name).replaceAll("__", PIECE_END)).replaceAll(PIECE_END, "__");
}

module.exports = { lineMatcher, NO_CALL, MIN_LINE, LINE_NUMBER, MAX_NAME_LENGTH, presentName, readConfig, loadPrivacy, decide, isDeniedPath, isPartDenied, crossesSplit, shellGuard, present, presentTitle };
