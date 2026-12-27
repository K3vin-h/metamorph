"use strict";
const path = require("path");
const { blocksOf, isObject } = require("./requests.js");
const { shellFiles } = require("./shellFiles.js");

const HUMAN_SOURCES = new Set(["typed", "queued", "suggestion_accepted", "sdk"]);
const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "Write", "NotebookEdit", "Grep", "Glob"]);
const SKILL_BODY = /^Base directory for this skill: (.+)/;
const COMMAND = /<command-name(?:\s[^<>]*)?>\/?([^<]+)<\/command-name>/i;
const INTERRUPTED = "[Request interrupted by user";
const LOCAL_OUTPUT = /^\s*<(?:local-command-(?:stdout|stderr|caveat)|bash-(?:stdout|stderr))>/;
const MAX_RESULT_DEPTH = 6;

const str = (value, fallback = "unknown") => typeof value === "string" ? value : fallback;

// Readable text of a content block, including server tool results (titles, URLs, output, error codes).
function blockText(block, depth) {
    if (typeof block.text === "string")
        return block.text;
    const lines = [block.title, block.url, block.stdout, block.stderr].filter((v) => typeof v === "string" && v);
    if (typeof block.error_code === "string")
        lines.push(`Error: ${block.error_code}`);
    if (block.source?.type === "text" && typeof block.source.data === "string")
        lines.push(block.source.data);
    if (depth < MAX_RESULT_DEPTH && typeof block.content === "object" && block.content !== null)
        lines.push(textOf(block.content, depth + 1));
    else if (typeof block.content === "string")
        lines.push(block.content);
    return lines.filter(Boolean).join("\n") || `[${str(block.type)}]`;
}

function textOf(content, depth = 0) {
    if (typeof content === "string")
        return content;
    if (isObject(content))
        return blockText(content, depth);
    return blocksOf(content).map((b) => blockText(b, depth)).join("\n");
}

const isErrorObject = (content) => isObject(content)
    && (typeof content.error_code === "string" || str(content.type, "").endsWith("_error"));

function pathsOf(name, input, cwd) {
    const base = typeof cwd === "string" ? cwd : "/";
    // "~/" stays as a marker: the home folder of the session is not known here.
    const resolve = (p) => p === "~" || p.startsWith("~/") ? p : path.resolve(base, p);
    if (name === "Bash")
        return shellFiles(input?.command).map((p) => ({ path: resolve(p), label: "inferred" }));
    const direct = input?.file_path ?? input?.notebook_path ?? input?.path;
    if (FILE_TOOLS.has(name) && typeof direct === "string")
        return [{ path: resolve(direct), label: "logged" }];
    return [];
}

function callTitle(name, input) {
    const searched = name === "Grep" || name === "Glob" ? input?.pattern : undefined;
    const hint = searched ?? input?.skill ?? input?.description ?? input?.file_path ?? input?.command ?? input?.query ?? input?.url;
    return typeof hint === "string" ? `${name} · ${hint}` : name;
}

const callType = (name) => name === "Skill" ? "skill" : name === "Agent" || name === "Task" ? "subagent" : "tool";

const originOf = (row) => {
    const origin = row.turnOrigin ?? row.origin;
    return typeof origin === "string" ? origin : origin?.kind;
};

function promptType(row) {
    const origin = originOf(row);
    if (HUMAN_SOURCES.has(row.promptSource) || origin === "human" || origin === "sdk")
        return "prompt";
    if (origin || row.promptSource)
        return "notice";
    // Older rows carry neither field.
    return row.isMeta ? null : "prompt";
}

const hasOrigin = (row) => Boolean(row.promptSource || row.turnOrigin || row.origin);

// Sticky, with a bounded tag name: each tag is read once.
const TAG = /\s*<([\w-]{1,64})(?:\s[^<>]*)?>([\s\S]*?)<\/\1>/y;

// The first body that says something among the tags the text opens with; "" when they are all it has and are empty.
function tagBody(text) {
    let end = 0;
    TAG.lastIndex = 0;
    for (let m; (m = TAG.exec(text));) {
        if (m[2].trim())
            return m[2].trim();
        end = TAG.lastIndex;
    }
    return end > 0 && end === text.length ? "" : undefined;
}

// A notice's readable line: its own summary, or the text inside its outer tag. Only the title changes.
function noticeTitle(text) {
    const trimmed = text.trim();
    const inner = tagBody(trimmed);
    if (trimmed.startsWith("<task-notification>")) {
        // indexOf, not a pattern: a hostile log must not cost more than one pass.
        const from = trimmed.indexOf("<summary>");
        const to = from === -1 ? -1 : trimmed.indexOf("</summary>", from);
        const own = to === -1 ? "" : trimmed.slice(from + "<summary>".length, to).trim();
        // Without a summary, only tag-free text is shown: dropping inner tags could unname a secret.
        return own || (inner && !inner.includes("<") ? inner : "Background task notification");
    }
    if (inner === "" && LOCAL_OUTPUT.test(trimmed))
        return "Command output (empty)";
    return inner || trimmed;
}

const compactTitle = (meta) => Number.isFinite(meta?.preTokens) && Number.isFinite(meta?.postTokens)
    ? `Context summarized: ${meta.preTokens} to ${meta.postTokens} tokens` : "Context summarized";

function buildSteps(rows) {
    const steps = [];
    const calls = new Map();
    const usedIds = new Set();
    let malformed = 0;
    let summary = null;
    const add = (row, index, step) => {
        const full = { n: steps.length, time: row.timestamp ?? null, row: index, requestId: null, basis: "next",
            input: null, result: null, paths: [], skillTag: null, linkTo: null, toolUseId: null, ...step };
        steps.push(full);
        return full;
    };
    // An id used twice can't say which call a later result belongs to.
    const register = (id, step) => {
        if (typeof id !== "string" || !id || usedIds.has(id)) {
            malformed++;
            calls.delete(id);
            return;
        }
        usedIds.add(id);
        calls.set(id, step);
    };
    const finish = (row, index, block) => {
        const id = block.tool_use_id;
        const call = calls.get(id);
        const result = textOf(block.content);
        if (call) {
            // A second result replaces the first on the step; the privacy rules still have to see both.
            if (call.result !== null)
                (call.earlier ??= []).push(call.result);
            call.result = result;
        }
        const link = { result, linkTo: call?.n ?? null, paths: call?.paths ?? [],
            toolUseId: typeof id === "string" && id ? id : "invalid",
            ...(call ? { tool: call.tool, rawInput: call.rawInput, cwd: call.cwd } : { unlinked: true }) };
        const what = call?.title ?? "unknown tool";
        // head: the part of a title that quotes nothing, kept when the call is withheld.
        const tool = call?.tool ?? "unknown tool";
        if (call && (row.toolDenialKind || block.is_error || isErrorObject(block.content)))
            call.failed = true;
        if (row.toolDenialKind) {
            const kind = str(row.toolDenialKind);
            add(row, index, { type: "denial", title: `${kind} · ${what}`, head: `${kind} · ${tool}`, denialKind: kind,
                ...link });
        }
        else if (block.is_error || isErrorObject(block.content))
            add(row, index, { type: "error", title: what, head: tool, ...link });
    };
    const onCall = (row, index, block, from) => {
        const name = str(block.name);
        if (name !== block.name || typeof block.id !== "string")
            malformed++;
        register(block.id, add(row, index, { ...from, type: callType(name), title: callTitle(name, block.input),
            head: name, tool: name, rawInput: block.input ?? null, cwd: str(row.cwd, null),
            input: JSON.stringify(block.input, null, 2) ?? "", paths: pathsOf(name, block.input, row.cwd),
            skill: name === "Skill" ? str(block.input?.skill, null) : null,
            toolUseId: typeof block.id === "string" && block.id ? block.id : "invalid" }));
    };
    const onApiError = (row, index) => {
        const detail = [row.apiErrorType ?? row.error, row.apiErrorStatus]
            .filter((v) => typeof v === "string" || Number.isFinite(v));
        add(row, index, { type: "error", quoted: detail.map(String).filter((v) => /__|:/.test(v)), title: ["API error", ...detail].join(" · "),
            result: textOf(row.message.content) || str(row.error, "") });
    };
    const onAssistant = (row, index) => {
        if (row.isApiErrorMessage === true)
            return onApiError(row, index);
        const from = { requestId: row.requestRef ?? null, basis: "before", skillTag: row.attributionSkill ?? null };
        for (const b of blocksOf(row.message.content)) {
            if (b.type === "text" && typeof b.text !== "string")
                malformed++;
            else if (b.type === "text" && b.text.trim())
                add(row, index, { ...from, type: "reply", title: b.text.trim().split("\n")[0], titlePick: (safe) => safe, input: b.text });
            else if (b.type === "tool_use" || b.type === "server_tool_use")
                onCall(row, index, b, from);
            else if (b.tool_use_id !== undefined)
                finish(row, index, b);
        }
    };
    const addInput = (row, index, type, text, extra) => {
        if (!text.trim())
            return;
        const line = type === "notice" ? noticeTitle(text) : text.trim();
        const commandOf = (value) => type === "prompt" ? value.match(COMMAND)?.[1] : undefined;
        const command = commandOf(text);
        // A title can show any of the names the text quotes, so each is checked.
        const quoted = Array.from(text.matchAll(new RegExp(COMMAND, "gi")), (m) => m[1]);
        add(row, index, { type, title: command ?? line.split("\n")[0], input: text,
            titlePick: (safe) => commandOf(safe) ?? (type === "notice" ? noticeTitle(safe) : safe),
            ...(command ? { command } : {}), ...(quoted.length > 0 ? { quoted } : {}), ...extra });
    };
    const onUser = (row, index) => {
        const blocks = blocksOf(row.message.content);
        const unreadable = blocks.some((b) => b.type === "text" && typeof b.text !== "string");
        if (unreadable)
            malformed++;
        if (row.isCompactSummary) {
            if (summary)
                summary.result = textOf(row.message.content);
            summary = null;
            return;
        }
        const results = blocks.filter((b) => b.type === "tool_result");
        if (results.length > 0) {
            results.forEach((b) => finish(row, index, b));
            return;
        }
        if (unreadable)
            return;
        const text = textOf(row.message.content);
        const body = text.match(SKILL_BODY);
        // A body tied to a Skill call belongs to that step. One without a call came from a slash command.
        if (body) {
            const skill = path.basename(body[1].trim());
            const call = calls.get(row.sourceToolUseID);
            if (!row.sourceToolUseID)
                add(row, index, { type: "skill", title: `Skill · ${skill}`, skill, result: text });
            else if (call?.tool === "Skill" && !call.failed)
                call.body ??= text;
            return;
        }
        if (text.startsWith(INTERRUPTED) || LOCAL_OUTPUT.test(text)) {
            // The caveat line alone is bookkeeping.
            if (!(row.isMeta && text.includes("<local-command-caveat>")))
                addInput(row, index, "notice", text);
            return;
        }
        const type = promptType(row);
        if (type)
            addInput(row, index, type, text, type === "prompt" ? { promptLabel: hasOrigin(row) ? "logged" : "inferred" } : {});
    };
    const onAttachment = (row, index) => {
        const a = row.attachment;
        if (a.type !== "queued_command")
            return;
        const text = textOf(a.prompt);
        const kind = a.origin?.kind;
        const human = kind ? kind === "human" : a.humanTurn !== false && a.commandMode !== "task-notification";
        addInput(row, index, human ? "prompt" : "notice", text,
            human ? { promptLabel: kind || a.humanTurn === true ? "logged" : "inferred" } : {});
    };
    const onRow = (row, index) => {
        if (row.type === "assistant")
            onAssistant(row, index);
        else if (row.type === "user")
            onUser(row, index);
        else if (row.type === "attachment")
            onAttachment(row, index);
        else if (row.type === "system" && row.subtype === "compact_boundary")
            summary = add(row, index, { type: "summary", title: compactTitle(row.compactMetadata) });
    };
    rows.forEach((row, index) => {
        if (row.isSidechain)
            return;
        try {
            onRow(row, index);
        }
        catch {
            // One row of an unfamiliar shape must not lose the session.
            malformed++;
        }
    });
    return { steps, calls, malformed };
}

module.exports = { buildSteps, textOf, str, SKILL_BODY, INTERRUPTED, LOCAL_OUTPUT, isErrorObject, pathsOf, callType,
    promptType };
