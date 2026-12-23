"use strict";
const path = require("path");
const { textOf, str, SKILL_BODY } = require("./steps.js");
const { blocksOf } = require("./requests.js");

const MIN_MATCH = 24;
// Characters compared per session before matching gives up: repeated text would otherwise cost its length squared.
const MATCH_BUDGET = 2e7;
// What each block may still compare once that is spent, so a small one reads the same whenever it is opened.
const BLOCK_MINIMUM = 5e3;
const HEADER = "Contents of ";
// Fixed openings Claude Code writes around injected text. Used only for text no attachment explains.
const OPENINGS = [
    [/^\w+(?::\S+)? hook (?:success|additional context|error)/, "hooks", "Hook note"],
    [/^\[?(?:SYSTEM NOTIFICATION|Another Claude session|That other Claude session)/, "conversation", "Notice"],
    [/^(?:The following (?:deferred )?tools|# MCP Server Instructions)/, "tools", "Tool notes"],
    [/^(?:The following skills|The following skills were invoked)/, "skills", "Skill notes"],
    [/^(?:<local-command|# Environment|Tool loaded|Today's date|The date has changed|While auto mode)/, "system", "System note"],
];

const fileKind = (p) => /(^|\/)(memory\/|MEMORY\.md$)/.test(p) ? "memory" : "instructions";
const texts = (value, source) => (Array.isArray(value) ? value : [value])
    .filter((t) => typeof t === "string").map((text) => ({ ...source, text }));
const joined = (lines) => Array.isArray(lines) ? lines.join("\n") : null;

function fileTexts(file) {
    const name = str(file?.path, "unknown file");
    return texts(file?.content, { kind: fileKind(name), title: name, path: file?.path });
}

// A file attached to the conversation. Its path travels with it so deny rules apply.
function attachedFile(a) {
    const c = a.content;
    const content = typeof c === "string" ? c : c?.file?.content ?? c?.content ?? c?.text;
    return texts(content, { kind: "files", title: str(a.filename, "attached file"), path: a.filename });
}

// Logged attachment -> the texts it can put in the context, with a kind and title.
function attachmentTexts(a) {
    switch (a.type) {
        case "instructions": return (Array.isArray(a.files) ? a.files : []).flatMap(fileTexts);
        case "nested_memory": return fileTexts(a.content && typeof a.content === "object" ? a.content : a);
        case "file": return attachedFile(a);
        case "hook_success":
        case "hook_additional_context":
        case "hook_system_message":
            // named: the title is a logged name ("PreToolUse:<tool>", a type), so it is checked as a name.
            return texts(a.content, { kind: "hooks", title: str(a.hookName ?? a.hookEvent, "Hook"), named: true });
        case "skill_listing": return texts(a.content, { kind: "skills", title: "Skill list" });
        case "invoked_skills": return (Array.isArray(a.skills) ? a.skills : [])
            .flatMap((s) => texts(s?.content, { kind: "skills", title: `Skill · ${str(s?.name)}`, skill: str(s?.name, null) }));
        case "mcp_instructions_delta": return texts(a.addedBlocks, { kind: "tools", title: "MCP server instructions" });
        case "deferred_tools_delta": return texts(joined(a.addedLines), { kind: "tools", title: "Deferred tools" });
        case "agent_listing_delta": return texts(joined(a.addedLines), { kind: "tools", title: "Agent types" });
        case "queued_command": return texts(Array.isArray(a.prompt) ? a.prompt.map((b) => b?.text) : a.prompt,
            { kind: "conversation", title: "Queued message" });
        case "edited_text_file":
            return texts(a.snippet, { kind: "files", title: str(a.filename, "edited file"), path: a.filename });
        default: return texts([a.text, a.content].flat(),
            { kind: "system", title: str(a.type), named: true, path: a.path ?? a.filename });
    }
}

// Every attachment text once, sorted, so the longest one starting at a position can be searched.
// Of two equal texts the one from a denied path is kept.
function indexAttachments(rows, isDeniedPath) {
    const found = new Map();
    for (const row of rows) {
        for (const item of row.type === "attachment" ? attachmentTexts(row.attachment) : []) {
            const text = item.text.trim();
            if (text.length >= MIN_MATCH && (!found.has(text) || isDeniedPath(item.path)))
                found.set(text, { ...item, text });
        }
    }
    return { sorted: [...found.keys()].sort(), found, budget: { left: MATCH_BUDGET } };
}

// Binary search: the longest known text that the text at `at` starts with.
function longestAt(text, at, { sorted, found }, budget) {
    let end = text.length;
    while (end - at >= MIN_MATCH && budget.left > 0) {
        const rest = text.slice(at, end);
        let low = 0;
        for (let high = sorted.length; low < high;) {
            const mid = (low + high) >> 1;
            if (sorted[mid] <= rest)
                low = mid + 1;
            else
                high = mid;
        }
        const above = sorted[low];
        let near = 0;
        while (above !== undefined && near < above.length && above[near] === rest[near])
            near++;
        budget.left -= near;
        const candidate = sorted[low - 1];
        if (candidate === undefined)
            return null;
        // A shorter match can only be inside what this neighbour shares with the text.
        let same = 0;
        while (same < candidate.length && candidate[same] === rest[same])
            same++;
        budget.left -= same + 1;
        if (same === candidate.length)
            return found.get(candidate);
        end = at + same;
    }
    return null;
}

// Full skill names for bodies loaded by a Skill call; the body itself only has the folder name.
function indexSkillNames(rows, calls) {
    const names = new Map();
    for (const row of rows) {
        const skill = row.type === "user" && row.sourceToolUseID ? calls.get(row.sourceToolUseID)?.skill : null;
        if (skill)
            names.set(textOf(row.message.content), skill);
    }
    return names;
}

// Attachment text can start on a new line, after a tag, or after a "name: " prefix.
function matchAt(text, lineStart, lineEnd, attached, budget) {
    const line = text.slice(lineStart, Math.min(lineEnd, lineStart + 400));
    const colon = line.indexOf(": ");
    const offsets = [line.search(/\S/), line.indexOf(">") + 1, colon === -1 ? -1 : colon + 2];
    for (const offset of new Set(offsets.filter((o) => o >= 0))) {
        const hit = longestAt(text, lineStart + offset, attached, budget);
        if (hit)
            return { at: lineStart + offset, hit };
    }
    return null;
}

// "Contents of PATH (description):" or "Contents of PATH:" -> PATH, else null.
function headerPath(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(HEADER) || !trimmed.endsWith(":"))
        return null;
    let name = trimmed.slice(HEADER.length, -1);
    if (name.endsWith(")")) {
        let depth = 0;
        for (let i = name.length - 1; i > 0; i--) {
            depth += name[i] === ")" ? 1 : name[i] === "(" ? -1 : 0;
            if (depth === 0) {
                if (name[i - 1] === " ")
                    name = name.slice(0, i - 1);
                break;
            }
        }
    }
    return name.startsWith("/") || name.startsWith("~") ? name : null;
}

function leftover(text) {
    const start = text.replace(/^[\s>]*(?:<system-reminder>\s*)?/, "").slice(0, 400);
    const opening = OPENINGS.find(([pattern]) => pattern.test(start));
    if (opening)
        return { kind: opening[1], title: opening[2], label: "inferred", text };
    return /^\s*<system-reminder>/.test(text)
        ? { kind: "system", label: "inferred", title: "System note", text }
        : { kind: "unknown", label: "unknown", title: "Unknown source", text };
}

// Text no attachment explains, cut at every file header so each file keeps its own path.
function leftovers(rest) {
    const sections = [{ name: null, from: 0 }];
    let at = 0;
    for (const line of rest.split("\n")) {
        const name = headerPath(line);
        if (name)
            sections.push({ name, from: at });
        at += line.length + 1;
    }
    return sections.flatMap(({ name, from }, i) => {
        const text = rest.slice(from, sections[i + 1]?.from);
        // A leftover wrapper tag carries no content; counting it would mark the context as unknown.
        if (!text.replace(/<\/?system-reminder>/g, "").trim())
            return [];
        return [name ? { kind: fileKind(name), title: name, path: name, label: "inferred", text } : leftover(text)];
    });
}

// The last file named by a "Contents of" header in the text, else the one already open.
const sectionOf = (text, open) => text.split("\n").map(headerPath).filter(Boolean).pop() ?? open;

function splitText(text, attached) {
    const parts = [];
    const allowed = Math.max(attached.budget.left, BLOCK_MINIMUM);
    const budget = { left: allowed };
    let from = 0;
    let line = 0;
    // A file named by a header stays the source until the next header, matches in between included.
    let section = null;
    const push = (part) => parts.push(section ? { ...part, section } : part);
    const flush = (to) => {
        const rest = text.slice(from, to);
        for (const part of leftovers(rest))
            push(part);
        section = sectionOf(rest, section);
    };
    while (line < text.length && budget.left > 0) {
        const next = text.indexOf("\n", line);
        const end = next === -1 ? text.length : next;
        const found = matchAt(text, line, end, attached, budget);
        if (!found) {
            line = end + 1;
            continue;
        }
        flush(found.at);
        push({ ...found.hit, label: "inferred" });
        section = sectionOf(found.hit.text, section);
        from = found.at + found.hit.text.length;
        line = from;
    }
    attached.budget.left -= allowed - budget.left;
    if (budget.left > 0)
        flush(text.length);
    else if (from < text.length)
        parts.push({ kind: "unknown", label: "unknown", title: "Unmatched text", text: text.slice(from), unchecked: true });
    return parts;
}

const toJson = (value) => JSON.stringify(value, null, 2) ?? "";
const onlyImages = (content) => Array.isArray(content) && content.length > 0 && content.every((b) => b?.type === "image");

function callPart(block, index, text, what) {
    const call = index.calls.get(block.tool_use_id ?? block.id);
    if (!call)
        return { kind: "results", label: "unknown", title: `${what} of an unknown tool`, text, unlinked: true };
    // One string per call and kind: a long title copied into every result part can exhaust the memory.
    const title = (call.partTitles ??= {})[what] ??= `${what}: ${call.title}`;
    if (what === "Input")
        return { kind: "conversation", label: "logged", title, text, paths: call.paths };
    // Which file a shell command read is a guess from its text.
    const inferred = call.paths.some((p) => p.label === "inferred");
    return { kind: call.paths.length > 0 ? "files" : "results", label: inferred ? "inferred" : "logged", title, text,
        paths: call.paths };
}

function thinkingPart(block) {
    return typeof block.thinking === "string" && block.thinking
        ? { kind: "conversation", label: "logged", title: "Thinking", text: block.thinking }
        : { kind: "conversation", label: "unknown", title: "Thinking", text: "[thinking text is not in the log]",
            placeholder: true };
}

function textPart(role, text, index) {
    const whole = (kind, title, extra) => [{ kind, label: "logged", title, text, ...extra }];
    if (role === "assistant")
        return whole("conversation", "Reply");
    const body = text.match(SKILL_BODY);
    if (body) {
        const skill = index.skillNames.get(text) ?? path.basename(body[1].trim());
        return whole("skills", `Skill · ${skill}`, { skill });
    }
    if (index.inputs.has(text))
        return whole("conversation", index.inputs.get(text));
    return splitText(text, index.attached);
}

function classifyBlock(role, block, index) {
    if (block.type === "text" && typeof block.text === "string")
        return textPart(role, block.text, index);
    if (block.type === "tool_use" || block.type === "server_tool_use")
        return [callPart(block, index, toJson(block.input), "Input")];
    if (block.tool_use_id) {
        const part = callPart(block, index, textOf(block.content), "Result");
        return [onlyImages(block.content) ? { ...part, placeholder: true } : part];
    }
    if (block.type === "thinking" || block.type === "redacted_thinking")
        return [thinkingPart(block)];
    if (block.type === "tool_addition")
        return [{ kind: "tools", label: "logged", title: "Tool added", text: toJson(block) }];
    return [unknownPart(block)];
}

const unknownPart = (block) => ({ kind: "unknown", label: "unknown", title: str(block.type), named: true,
    text: `[${str(block.type)}]`, placeholder: true });

// block text -> the title it gets, from the prompt, notice and summary rows.
function indexInputs(rows, steps) {
    const inputs = new Map();
    const set = (content, title) => {
        for (const block of blocksOf(content))
            inputs.set(block.text, title);
    };
    for (const step of steps) {
        if (step.type !== "prompt" && step.type !== "notice")
            continue;
        const title = step.type === "prompt" ? "Prompt" : "Notice";
        inputs.set(step.input, title);
        set(rows[step.row].message?.content, title);
    }
    for (const row of rows) {
        if (row.type === "user" && row.isCompactSummary)
            set(row.message.content, "Context summary");
    }
    return inputs;
}

// Returns classify(entry) -> parts: {kind, label, title, text, path?, paths?, skill?, placeholder?, unlinked?}
function createClassifier(rows, steps, calls, isDeniedPath = () => false) {
    const index = { attached: indexAttachments(rows, isDeniedPath), skillNames: indexSkillNames(rows, calls), calls,
        inputs: indexInputs(rows, steps) };
    const safely = (role, block) => {
        try {
            return classifyBlock(role, block, index);
        }
        catch {
            return [unknownPart(block)];
        }
    };
    return (entry) => entry.blocks.flatMap((b) => safely(entry.role, b));
}

module.exports = { createClassifier, attachmentTexts, headerPath };
