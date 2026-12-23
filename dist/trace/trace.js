"use strict";
const fs = require("fs");
const path = require("path");
const { sha256 } = require("../security.js");
const { readSession } = require("./readSession.js");
const { buildRequests } = require("./requests.js");
const { buildSteps } = require("./steps.js");
const { createClassifier } = require("./classify.js");
const { skillStates, canonicalizer } = require("./skills.js");
const { buildFindings } = require("./findings.js");
const { decide, isDeniedPath, isPartDenied, crossesSplit, shellGuard, present, presentName, presentTitle, MAX_NAME_LENGTH }
    = require("./privacy.js");

const RUNNING_MS = 5 * 60 * 1000;
const ENTRY_ID = /^([0-9a-f]{64})\.(\d{1,6})$/;
const SHAPE_ID = /^shape-([0-9a-f]{64})\.(system|tools)$/;
const NO_RESULT = "Result unavailable: not in the log";
const KINDS = ["instructions", "memory", "hooks", "files", "results", "conversation", "skills", "tools", "system",
    "unknown"];
// Tools that open or edit a file; searches are not counted.
const FILE_OPENERS = new Set(["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"]);
// shortcut: each one rebuilds its whole context, so only the latest summaries are measured; raise if more are common.
const MAX_CHECKPOINTS = 20;
// Kinds of denial one call gets full titles for; a real call has one or two.
const MAX_KINDS = 16;
// Characters of names checked per session, far above any real one; a name first seen after that is withheld.
const NAME_BUDGET = 1e6;

// A type, denial kind or error value is judged as a name only when a separator could split a token in it: whole,
// an ordinary "authentication_error" would be withheld with its title, not only redacted in place.
const SEPARATOR = /__|:/;

// Every string anywhere in a value. A loop, not recursion: a crafted log can nest very deeply.
function stringsIn(value) {
    const found = [];
    const open = [value];
    while (open.length > 0) {
        const next = open.pop();
        if (typeof next === "string")
            found.push(next);
        else if (next !== null && typeof next === "object") {
            for (const inner of Object.values(next))
                open.push(inner);
        }
    }
    return found;
}

// The system prompt and tool definitions of one logged request shape.
function shapeParts(key, shape) {
    const parts = [];
    const system = [shape?.system ?? []].flat().map((s) => typeof s === "string" ? s : s?.text)
        .filter((t) => typeof t === "string");
    if (system.length > 0)
        parts.push({ id: `shape-${key}.system`, kind: "system", label: "logged", title: "System prompt",
            text: system.join("\n\n"), size: system.reduce((sum, t) => sum + t.length, 0) });
    if (Array.isArray(shape?.tools) && shape.tools.length > 0)
        parts.push({ id: `shape-${key}.tools`, kind: "tools", label: "logged",
            title: `${shape.tools.length} tool definition${shape.tools.length === 1 ? "" : "s"}`, text: JSON.stringify(shape.tools, null, 2),
            size: JSON.stringify(shape.tools).length });
    return parts;
}

// Tools a block loads: a mid-session reference, or the references a tool search returns.
function referencedBy(block) {
    if (block.type === "tool_addition")
        return block.tool?.type === "tool_reference" ? [block.tool.name] : [];
    return Array.isArray(block.content)
        ? block.content.filter((c) => c?.type === "tool_reference").map((c) => c.tool_name) : [];
}

// Only the name of a deferred tool is sent until a reference loads it. Drops the definitions not loaded, so the
// findings count what was sent; the context panel keeps the logged text.
function loadedOnly(tools, parts, shapeId) {
    const loaded = new Set(parts.flatMap((p) => p.refs ?? []));
    const waiting = (def) => def?.defer_loading === true && !loaded.has(def.name);
    const counted = tools?.filter((t) => !waiting(t)) ?? null;
    const seen = new Set(counted?.map((t) => t?.name));
    const sent = parts.flatMap((part) => {
        if (part.id === shapeId && counted.length < tools.length)
            return counted.length > 0 ? [{ ...part, size: JSON.stringify(counted).length }] : [];
        const def = part.added?.tool?.definition;
        if (!def)
            return [part];
        if (waiting(def) || seen.has(def.name))
            return [];
        seen.add(def.name);
        return [part];
    });
    return { tools: counted, parts: sent };
}

// requestId -> total input tokens, from the first assistant row that answers it.
function indexTokens(rows) {
    const tokens = new Map();
    for (const row of rows) {
        // An API error row carries zeroed usage, not the size of its request.
        const usage = row.type === "assistant" && !row.isApiErrorMessage ? row.message.usage : null;
        if (!usage || !row.requestRef || tokens.has(row.requestRef))
            continue;
        const counts = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens];
        if (counts.some(Number.isFinite))
            tokens.set(row.requestRef, counts.reduce((sum, c) => sum + (Number.isFinite(c) ? c : 0), 0));
    }
    return tokens;
}

// "Main conversation" sources are the ones whose requests produced main-transcript replies.
function mainRequests(rows, requests) {
    const source = (r) => rows[r.index].querySource;
    const answered = new Set(rows.filter((r) => r.type === "assistant" && !r.isSidechain).map((r) => r.requestRef));
    const main = new Set(requests.list.filter((r) => answered.has(r.id)).map(source));
    return requests.list.filter((r) => main.has(source(r)));
}

// The size of what was sent: tool inputs and definitions travel as compact JSON, not the indented display text.
function sizeOf(block, part) {
    if (part.placeholder)
        return null;
    if (block.type === "tool_use" || block.type === "server_tool_use")
        return JSON.stringify(block.input)?.length ?? 0;
    return block.type === "tool_addition" ? JSON.stringify(block).length : part.text.length;
}

// All ten kinds, always. unknown: some content of the context is missing, so no token share can be worked out.
function blocksOfParts(parts, sources, share, unknown) {
    const kinds = new Map(KINDS.map((kind) => [kind, { count: 0, sized: 0, chars: 0, inferred: false }]));
    for (const [i, part] of parts.entries()) {
        const block = kinds.get(part.kind) ?? kinds.get("unknown");
        block.count += 1;
        block.inferred ||= sources[i].matched === true;
        if (part.chars !== null) {
            block.sized += 1;
            block.chars += part.chars;
        }
    }
    return [...kinds].map(([kind, { count, sized, chars, inferred }]) => {
        const unsized = sized === 0 && (count > 0 || unknown);
        // What sits in the Unknown block is unknown even when it could be measured.
        const unnamed = unsized || (kind === "unknown" && count > 0);
        return { kind, count, chars, charsLabel: unnamed ? "unknown" : inferred ? "inferred" : "logged",
            tokens: unsized || unknown ? null : share(chars), complete: !unknown };
    });
}

function summarize(file, rows, stats, steps, clean, nameOf) {
    const strings = (key, type) => rows.filter((r) => (!type || r.type === type) && typeof r[key] === "string")
        .map((r) => r[key]);
    const counts = {};
    steps.forEach((s) => { counts[s.type] = (counts[s.type] ?? 0) + 1; });
    return {
        sessionId: clean(strings("sessionId")[0] ?? path.basename(file, ".jsonl")),
        title: clean(strings("customTitle", "custom-title").pop() ?? strings("aiTitle", "ai-title").pop()),
        counts,
        skipped: stats.skipped,
        unknownTypes: Object.fromEntries(Object.entries(stats.unknownTypes).map(([k, v]) => [SEPARATOR.test(k) ? nameOf(k) : clean(k), v])),
        maybeRunning: Date.now() - fs.statSync(file).mtimeMs < RUNNING_MS,
    };
}

async function buildTrace(file, privacy, { history = null } = {}) {
    const { rows, stats } = await readSession(file);
    const { steps, calls, malformed } = buildSteps(rows);
    const requests = buildRequests(rows);
    const classify = createClassifier(rows, steps, calls, (file) => isDeniedPath(file, privacy));
    const tokens = indexTokens(rows);
    const nextCandidates = mainRequests(rows, requests);
    const shapes = new Map([...requests.shapes].map(([hash, shape]) => [sha256(String(hash)), shape]));
    // Caches hold one item per logged entry, part, shape or name, never a list per request.
    const classified = new Map();
    const shapeCache = new Map();
    const described = new Map();

    const decisions = decide(rows, steps, privacy);
    const { byStep } = decisions;
    const clean = (value) => typeof value === "string" ? presentTitle(value) : null;
    // Names repeat across steps, so each is checked once.
    const names = new Map();
    let nameBudget = NAME_BUDGET;
    const nameOf = (value) => {
        if (typeof value !== "string")
            return null;
        if (!names.has(value))
            names.set(value, (nameBudget -= Math.min(value.length, MAX_NAME_LENGTH + 1)) < 0 ? "[withheld]" : presentName(value));
        return names.get(value);
    };
    // The names a step's title quotes that hide a secret. A result's step quotes the title of its call.
    const secretNames = (s) => [s.tool, s.command, SEPARATOR.test(s.denialKind) ? s.denialKind : null, ...(s.quoted ?? []),
        s.skill ?? steps[s.linkTo]?.skill].filter((n) => n && nameOf(n) === "[withheld]");
    const unnamed = (s, text) => secretNames(s).reduce((out, n) => out.split(n).join("[withheld]"), String(text ?? ""));
    // headOnly: the rest of the title is withheld without being read.
    const titleOf = (s, headOnly) => presentTitle(headOnly ? "" : s.titlePick ? s.input : unnamed(s, s.title),
        // Without such a name the scrubber can miss the rest of the title, so the rest goes too.
        s.unlinked ? {} : { denied: headOnly || byStep.get(s.n) || secretNames(s).length > 0,
            head: s.head && unnamed(s, s.head), paths: headOnly ? [] : s.paths, pick: s.titlePick });
    // call n -> denial kind -> title. A result's title quotes its call's, so scrubbing it for every result
    // would cost the title's length times the number of results.
    const titles = new Map();
    function stepTitle(s) {
        if (s.linkTo === null)
            return titleOf(s);
        if (!titles.has(s.linkTo))
            titles.set(s.linkTo, new Map());
        const kinds = titles.get(s.linkTo);
        if (!kinds.has(s.denialKind))
            kinds.set(s.denialKind, titleOf(s, kinds.size >= MAX_KINDS));
        return kinds.get(s.denialKind);
    }
    const lightSteps = steps.map((s) => ({ n: s.n, type: s.type, time: clean(s.time),
        // A call with no logged source has a title that quotes nothing.
        title: stepTitle(s),
        linkTo: s.linkTo,
        ...(s.promptLabel ? { label: s.promptLabel } : {}) }));
    const summary = summarize(file, rows, stats, steps, clean, nameOf);
    // Rows that parsed but had an unfamiliar shape are skipped rows to the reader too.
    summary.skipped += malformed;
    const listings = rows.map((r, index) => ({ r, index }))
        .filter(({ r }) => !r.isSidechain && r.type === "attachment" && r.attachment.type === "skill_listing"
            && Array.isArray(r.attachment.names))
        // A list that quotes a denied file is withheld from the page, so its names are not shown either.
        .filter(({ r }) => !stringsIn(r.attachment.content).some((t) => decisions.quotes(t)))
        .map(({ r, index }) => ({ index, names: r.attachment.names.filter((v) => typeof v === "string" && v),
            content: r.attachment.content }));
    // Skill calls that ended in an error or a denial loaded nothing.
    const failed = new Set(steps.filter((s) => s.type === "error" || s.type === "denial").map((s) => s.linkTo));

    // What the session did, in one line: names are cleaned like the skill marks, files are only counted.
    const everyListed = new Set(listings.flatMap((l) => l.names));
    summary.usedSkills = steps.length === 0 ? [] : skillStates({ listed: everyListed, steps, n: steps.length - 1,
        failed, parts: [], complete: false }).filter((s) => s.used).map((s) => nameOf(s.name));
    summary.fileCount = new Set(steps.filter((s) => s.type === "tool" && FILE_OPENERS.has(s.tool) && !failed.has(s.n))
        .flatMap((s) => s.paths.map((p) => p.path))).size;
    const fullName = canonicalizer(everyListed);
    summary.stepSkills = Object.fromEntries(steps.filter((s) => typeof s.skillTag === "string" && s.skillTag)
        .map((s) => [s.n, nameOf(fullName(s.skillTag))]));

    function classifyEntry(hash) {
        const { role, blocks } = requests.entries.get(hash);
        const shell = shellGuard(privacy);
        // One block at a time, to keep the source block of each part.
        return blocks.flatMap((block) => {
            const text = block.type === "text" && typeof block.text === "string" ? block.text : null;
            const injected = text !== null && role !== "assistant";
            const crosses = text === null ? () => false : crossesSplit(text);
            const shellDenied = injected && shell(text, decisions.cwd);
            const isCall = block.type === "tool_use" || block.type === "server_tool_use";
            const refs = referencedBy(block);
            // All but kind, label, title and text stay internal: describe() and entry() pick the fields they send.
            return classify({ role, blocks: [block] }).map((part) => ({ ...part, size: sizeOf(block, part),
                toolUseId: text === null ? block.tool_use_id ?? block.id : undefined, injected, shellDenied, crosses: crosses(part.text),
                ...(isCall ? { raw: block.input, tool: block.name } : {}),
                ...(block.type === "tool_addition" ? { added: block } : {}),
                ...(refs.length > 0 ? { refs } : {}),
                // A shell read's "inferred" is about its path; only text blocks are matched by text.
                matched: text !== null && part.label === "inferred" }));
        }).map((part, i) => ({ ...part, id: `${hash}.${i}`, denied: isPartDenied(part, decisions) }));
    }

    function entryParts(hash) {
        if (!classified.has(hash))
            classified.set(hash, classifyEntry(hash));
        return classified.get(hash);
    }

    // part title -> call, denied and paths -> title shown. A call's title is in every one of its result parts.
    const partTitles = new Map();

    // A withheld call's part title keeps "Input: Tool"; other titles name a source, not its content.
    function partTitle(part) {
        if (nameOf(part.skill) === "[withheld]")
            return "Skill · [withheld]";
        if (part.named && SEPARATOR.test(part.title) && nameOf(part.title) === "[withheld]")
            return "[withheld]";
        const call = part.toolUseId === undefined ? undefined : calls.get(part.toolUseId);
        const head = call && `${part.title.split(":", 1)[0]}: ${unnamed(call, call.tool)}`;
        if (!call)
            return presentTitle(part.title);
        // The long title is the outer key, so it is hashed once. A part without paths never shares with one that has.
        const key = `${call.n} ${Boolean(part.denied)} ${Boolean(part.paths)}`;
        if (!partTitles.has(part.title))
            partTitles.set(part.title, new Map());
        const shown = partTitles.get(part.title);
        if (!shown.has(key))
            shown.set(key, presentTitle(part.title,
                { denied: part.denied || secretNames(call).length > 0, head, paths: part.paths }));
        return shown.get(key);
    }

    // Only logged shapes are cached: entry() takes the key from the client.
    function partsOfShape(key) {
        if (!shapeCache.has(key) && shapes.has(key))
            shapeCache.set(key, shapeParts(key, shapes.get(key)));
        return shapeCache.get(key) ?? [];
    }

    // What the chip lists: everything but the text.
    function describe(part) {
        let item = described.get(part);
        if (!item) {
            const { redacted, withheld } = present(part);
            item = { id: part.id, kind: part.kind, label: part.label, title: partTitle(part),
                chars: part.size ?? null, redacted, withheld,
                ...(part.placeholder ? { placeholder: true } : {}) };
            described.set(part, item);
        }
        return item;
    }

    function requestOf(step) {
        if (requests.list.length === 0)
            return { reason: "unknown: this session has no request records" };
        if (step.basis === "before") {
            const request = requests.byId.get(step.requestId);
            return request ? { request } : { reason: "unknown: this step isn't linked to a request" };
        }
        const request = nextCandidates.find((r) => r.index > step.row);
        return request ? { request } : { reason: "unknown: no later request" };
    }

    // The parts one request carried, and how many entries the log could not supply (null: not even the number).
    function contentsOf(request) {
        const key = sha256(String(request.shapeHash));
        const parts = [...partsOfShape(key)];
        const { hashes, missing, omitted } = request.expand();
        let lost = omitted;
        for (const hash of hashes) {
            if (!hash || !requests.entries.has(hash)) {
                lost += 1;
                continue;
            }
            for (const part of entryParts(hash))
                parts.push(part);
        }
        const unresolved = missing === null ? null : lost;
        return { parts, unresolved, unknown: unresolved !== 0 || !shapes.get(key) };
    }

    function context(n) {
        const step = steps[n];
        if (!step)
            return null;
        const { request, reason } = requestOf(step);
        const { parts, unresolved, unknown } = request ? contentsOf(request)
            : { parts: [], unresolved: null, unknown: true };
        const total = request ? tokens.get(request.id) ?? null : null;
        const items = parts.map(describe);
        const chars = items.reduce((sum, p) => sum + (p.chars ?? 0), 0);
        const share = (own) => unknown || total === null || chars === 0 ? null
            : Math.round(total * own / chars);
        const listedNames = new Set(listings.filter((l) => l.index <= step.row).flatMap((l) => l.names));
        // A missing request shape leaves no doubt about which messages were sent, so it doesn't count here.
        const skills = skillStates({ listed: listedNames, steps, n, failed, parts,
            complete: unresolved === 0 && !parts.some((p) => p.unchecked) });
        return { basis: request ? step.basis : "unknown", ...(reason ? { reason } : {}), unresolved, totalTokens: total,
            blocks: blocksOfParts(items, parts, share, unknown), parts: items,
            skills: skills.map((s) => ({ ...s, name: nameOf(s.name) })) };
    }

    function step(n) {
        const s = steps[n];
        if (!s)
            return null;
        const denied = byStep.get(n);
        // The body is judged like its context entry: lines quoted from a denied file withhold the result.
        const result = s.body && s.result !== null ? `${s.result}\n\n${s.body}` : s.result;
        const resultDenied = denied || Boolean(s.body && decisions.quotes(s.body));
        const shown = (text, raw) => ({ ...present({ text, raw, denied }), label: "logged" });
        const missing = s.toolUseId
            ? { text: NO_RESULT, label: "unknown", redacted: false, withheld: false, truncated: false, length: 0 } : null;
        return { ...lightSteps[n],
            input: s.input === null ? null : shown(s.input, s.rawInput),
            result: result === null ? missing : { ...present({ text: result, denied: resultDenied }), label: "logged" },
            // A withheld call keeps only a file tool's own path, not those read out of a command.
            paths: s.paths.filter((p) => !denied || p.label === "logged")
                .map((p) => ({ path: clean(p.path), label: p.label })),
            skillTag: nameOf(fullName(s.skillTag)) };
    }

    function findPart(id) {
        const shape = SHAPE_ID.exec(id);
        if (shape)
            return partsOfShape(shape[1]).find((p) => p.id === id);
        const entry = ENTRY_ID.exec(id);
        return entry && requests.entries.has(entry[1]) ? entryParts(entry[1])[Number(entry[2])] : null;
    }

    function entry(id) {
        const part = findPart(String(id));
        if (!part || part.id !== id)
            return null;
        return { id, kind: part.kind, label: part.label, title: partTitle(part),
            ...present(part) };
    }

    // What one request carried, in the form findings.js takes.
    function checkpoint(request) {
        const contents = contentsOf(request);
        const key = sha256(String(request.shapeHash));
        const shape = shapes.get(key);
        const { tools, parts } = loadedOnly(Array.isArray(shape?.tools) ? shape.tools : null, contents.parts,
            `shape-${key}.tools`);
        return { row: request.index, unknown: contents.unknown, parts, tools,
            added: parts.filter((p) => p.added).map((p) => p.added) };
    }

    // The last main request, and the last one before each summary.
    function checkpoints() {
        const before = new Set();
        let next = 0;
        for (const s of steps) {
            if (s.type !== "summary")
                continue;
            while (next < nextCandidates.length && nextCandidates[next].index < s.row)
                next++;
            if (next > 0)
                before.add(nextCandidates[next - 1]);
        }
        const last = nextCandidates.at(-1);
        const built = new Map([...before].slice(-MAX_CHECKPOINTS).map((r) => [r, checkpoint(r)]));
        return { before: [...built.values()], last: last ? built.get(last) ?? checkpoint(last) : null,
            capped: before.size > MAX_CHECKPOINTS ? MAX_CHECKPOINTS : 0 };
    }

    // Worked out when first asked for, so opening a session costs nothing more.
    let found;
    function findings() {
        found ??= buildFindings({ steps, requests: nextCandidates.length,
            recorded: requests.list.length, ...checkpoints(), listings, history,
            own: new Set([path.basename(file, ".jsonl"), ...rows.map((r) => r.sessionId)]) });
        return found;
    }

    return { summary, steps: lightSteps, step, context, entry, findings };
}

module.exports = { buildTrace };
