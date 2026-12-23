"use strict";
const { presentName: clean } = require("./privacy.js");
const { canonicalizer } = require("./skills.js");

const MAX_ITEMS = 10;
const MAX_STEPS = 20;
// shortcut: a hostile log could make one card per name; raise or page if real sessions ever reach this.
const MAX_CARDS = 20;
const MAX_NAME = 200;
// A denial kind is free text in the log; only one that reads as a kind is shown.
const KIND = /^[a-z][a-z-]{0,39}$/;
const OVERHEAD = [["tools", "Tool definitions"], ["skills", "Skill list"], ["instructions", "Instructions"],
    ["memory", "Memory"], ["system", "System prompt"]];
const KIND_NAMES = { instructions: "Instructions", memory: "Memory", hooks: "Hooks", files: "Files",
    results: "Tool results", conversation: "Conversation", skills: "Skills", tools: "Tools / MCP", system: "System" };
const ADVICE = {
    denied: "Open the steps to see what was blocked, then tell the agent what to do instead. "
        + "The block may be right: repeated denials alone are no reason to allow it.",
    failing: "Open the steps; if the cause repeats, add the right command to the project instructions. "
        + "Expected test failures need nothing.",
    summary: "Split long tasks into separate sessions or hand heavy reading to subagents. "
        + "In a live session, /context shows what is loaded.",
    tools: "These were not called by the main agent, though other sessions may need them. "
        + "A bare tool name in permissions.deny removes one tool; "
        + "/mcp disable <server> turns off a whole server. /context shows the live cost.",
    skills: "These were not called by the main agent, though other sessions may need them. Set "
        + "skillOverrides (it doesn't work for marketplace plugin skills), or run claude plugin disable "
        + "<name>@<market> --scope local for a plugin; /context and /skill-doctor show the live cost.",
};

const sum = (values) => values.reduce((total, v) => total + v, 0);
const sizeOfParts = (parts) => sum(parts.map((p) => p.size ?? 0));
const percent = (own, total) => Math.round(100 * own / total);
const known = (unknown) => unknown ? "the known text" : "the context";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const addTo = (map, key, amount) => map.set(key, (map.get(key) ?? 0) + amount);

// "mcp__server__tool" -> "mcp__server", else null.
function serverOf(name) {
    const end = name.startsWith("mcp__") ? name.indexOf("__", 5) : -1;
    return end > 5 ? name.slice(0, end) : null;
}

function card(id, title, fact, label, { items = [], more = 0, steps = [] } = {}) {
    return { id, title, fact, label, advice: ADVICE[id], items, more, steps: steps.slice(0, MAX_STEPS),
        moreSteps: Math.max(steps.length - MAX_STEPS, 0) };
}

// Steps of one tool that share a key, the most repeated first.
function grouped(steps, keyOf, min, count) {
    const groups = new Map();
    for (const step of steps) {
        const key = keyOf(step);
        if (key === null)
            continue;
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(step);
    }
    return [...groups.values()].filter((g) => count(g) >= min).sort((a, b) => b.length - a.length).slice(0, MAX_CARDS);
}

function deniedCards(steps) {
    const keyOf = (s) => s.type === "denial" && s.tool && s.denialKind !== "automode-unavailable"
        ? JSON.stringify([s.denialKind, s.tool]) : null;
    // Two result rows of one call are one denial; without a call, the step stands for itself.
    const denied = (g) => new Set(g.map((s) => s.linkTo ?? s.n)).size;
    const shown = (kind) => KIND.test(kind) && clean(kind) === kind ? kind : "unfamiliar reason";
    return grouped(steps, keyOf, 2, denied).map((g) => card("denied", "One tool was denied more than once",
        `${clean(g[0].tool)} was denied ${denied(g)} times (${shown(g[0].denialKind)}).`, "logged",
        { steps: g.map((s) => s.n) }));
}

function failingCards(steps) {
    const calls = new Map();
    for (const s of steps) {
        if (s.tool && s.linkTo === null)
            addTo(calls, s.tool, 1);
    }
    // Two results of one call are one failed call.
    const failed = (g) => new Set(g.map((s) => s.linkTo)).size;
    return grouped(steps, (s) => s.type === "error" && s.tool ? s.tool : null, 5, failed).map((g) => card("failing",
        "One tool kept failing", `${clean(g[0].tool)}: ${failed(g)} of ${calls.get(g[0].tool) ?? failed(g)} calls failed.`,
        "logged", { steps: g.map((s) => s.n) }));
}

function summaryCards(steps, before) {
    const summaries = steps.filter((s) => s.type === "summary");
    if (summaries.length === 0)
        return [];
    let largest = null;
    let total = 0;
    for (const checkpoint of before) {
        const size = sizeOfParts(checkpoint.parts);
        if (size > total)
            [largest, total] = [checkpoint, size];
    }
    const kinds = new Map();
    for (const part of largest?.parts ?? [])
        addTo(kinds, part.kind, part.size ?? 0);
    const items = [...kinds].filter(([, chars]) => chars > 0).sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([kind, chars]) => ({ name: KIND_NAMES[kind] ?? "Unknown source", chars,
            note: `${percent(chars, total)}% of ${known(largest.unknown)}` }));
    const times = summaries.length === 1 ? "once" : `${summaries.length} times`;
    const which = items.length === 0 ? ""
        : ` These were the largest blocks${largest.unknown ? " of the known text" : ""} before one.`;
    return [card("summary", "The context was summarized", `The context was summarized ${times}.${which}`, "inferred",
        { items, steps: summaries.map((s) => s.n) })];
}

// Saved sessions, other than the viewed one, that used a name.
// Walks the saved side: a log can name any number of its own sessions.
const others = (sessions, own) => sessions ? [...sessions].filter((id) => !own.has(id)).length : 0;

// Entries of several names under one key, as one set of sessions.
function merged(history, keyOf) {
    const out = new Map();
    for (const [name, sessions] of history) {
        const key = keyOf(name);
        if (key === null)
            continue;
        if (!out.has(key))
            out.set(key, new Set());
        for (const id of sessions)
            out.get(key).add(id);
    }
    return out;
}

// Never seen elsewhere first, then largest first. Only the listed ones are cleaned.
function listed(entries, own) {
    const rows = entries.map((e) => ({ ...e, elsewhere: others(e.sessions, own) }))
        .sort((a, b) => Number(a.elsewhere > 0) - Number(b.elsewhere > 0) || (b.chars ?? -1) - (a.chars ?? -1));
    const items = rows.slice(0, MAX_ITEMS).map(({ name, chars, elsewhere }) => ({ name: clean(name()), chars,
        note: elsewhere > 0 ? `used in ${plural(elsewhere, "other saved session")}` : null }));
    return { items, more: rows.length - items.length };
}

function toolCards({ steps, requests, last, own, history }) {
    if (!last?.tools || requests < 10)
        return [];
    const defined = new Map();
    for (const tool of last.tools) {
        if (typeof tool?.name === "string" && tool.name)
            addTo(defined, tool.name, JSON.stringify(tool).length);
    }
    for (const block of last.added) {
        // A definition carries the whole tool; a reference only names one.
        const name = block.tool?.definition?.name ?? block.tool?.name;
        if (typeof name === "string" && name)
            addTo(defined, name, JSON.stringify(block).length);
    }
    const called = new Set(steps.filter((s) => s.tool).map((s) => s.tool));
    const unused = [...defined].filter(([name]) => !called.has(name));
    const size = sum(unused.map(([, chars]) => chars));
    const total = sizeOfParts(last.parts);
    if (unused.length === 0 || size < 0.2 * total)
        return [];
    const usedServers = new Set([...called].map(serverOf));
    const byServer = history ? merged(history.tools, serverOf) : new Map();
    const entries = new Map();
    for (const [name, chars] of unused) {
        const server = serverOf(name);
        if (server === null || usedServers.has(server))
            entries.set(name, { name: () => name, chars, sessions: history?.tools.get(name) });
        else if (entries.has(`${server}__`))
            entries.get(`${server}__`).chars += chars;
        // The shown server is cut from the scrubbed full name, so a secret across "__" can't be half shown.
        else
            entries.set(`${server}__`, { name: () => `mcp: ${clean(name).split("__")[1] ?? "[withheld]"}`, chars,
                sessions: byServer.get(server) });
    }
    const were = unused.length === 1 ? "tool was" : "tools were";
    return [card("tools", "Tools were sent but never called",
        `${unused.length} ${were} not called by the main agent. Their definitions are ${percent(size, total)}% of `
        + `${known(last.unknown)}.`, "inferred", listed([...entries.values()], own))];
}

// name -> characters of its entry in the listings sent up to a row.
function entrySizes(listings, names) {
    const sizes = new Map();
    for (const { content } of listings) {
        let current = null;
        for (const line of typeof content === "string" ? content.split("\n") : []) {
            const colon = line.indexOf(": ");
            const name = line.startsWith("- ") ? line.slice(2, colon === -1 ? undefined : colon) : null;
            if (names.has(name)) {
                current = name;
                sizes.set(name, line.length);
            }
            else if (current !== null)
                sizes.set(current, sizes.get(current) + line.length + 1);
        }
    }
    return sizes;
}

function skillCards({ steps, last, before, listings, own, history }) {
    let at = null;
    let size = 0;
    for (const checkpoint of last ? [...before, last] : before) {
        const chars = sizeOfParts(checkpoint.parts.filter((p) => p.kind === "skills" && p.title === "Skill list"));
        // Of equally large lists, the one in the fuller context.
        if (chars > size || (at && chars === size && sizeOfParts(checkpoint.parts) > sizeOfParts(at.parts)))
            [at, size] = [checkpoint, chars];
    }
    const total = at ? sizeOfParts(at.parts) : 0;
    if (!at || size < 0.15 * total)
        return [];
    const logged = listings.filter((l) => l.index <= at.row);
    // A summary or a newer list can drop an older one; a list that can't be matched by text is counted.
    const texts = new Set(at.parts.map((p) => p.text?.trim()));
    const present = logged.filter((l) => typeof l.content === "string" && texts.has(l.content.trim()));
    const sent = present.length > 0 ? present : logged;
    const names = new Set(sent.flatMap((l) => l.names).filter((n) => typeof n === "string" && n && n.length <= MAX_NAME));
    const canonical = canonicalizer(names);
    // A call that ended in an error or a denial loaded nothing.
    const failed = new Set(steps.filter((s) => s.type === "error" || s.type === "denial").map((s) => s.linkTo));
    const used = new Set(steps.flatMap((s) => [failed.has(s.n) ? null : s.skill, s.skillTag])
        .filter((n) => typeof n === "string" && n).map(canonical));
    const unused = [...names].filter((n) => !used.has(n));
    if (unused.length < 20)
        return [];
    const sizes = entrySizes(sent, names);
    const elsewhere = history ? merged(history.skills, canonical) : new Map();
    const entries = unused.map((n) => ({ name: () => n, chars: sizes.get(n) ?? null, sessions: elsewhere.get(n) }));
    return [card("skills", "Skill list is large and mostly unused",
        `${unused.length} of ${names.size} listed skills were not used. The list is ${percent(size, total)}% of `
        + `${known(at.unknown)}.`, "inferred", listed(entries, own))];
}

// What is loaded whether or not it is used.
function overheadOf(last) {
    if (!last)
        return null;
    const fixed = {
        // Tool notes, listings and loaded skill bodies share these kinds but are counted as neither.
        tools: (p) => p.kind === "tools" && (p.id.startsWith("shape-") || p.title === "Tool added"),
        skills: (p) => p.kind === "skills" && p.title === "Skill list",
        instructions: (p) => p.kind === "instructions",
        memory: (p) => p.kind === "memory",
        system: (p) => p.kind === "system" && p.id.startsWith("shape-"),
    };
    const total = sizeOfParts(last.parts);
    const items = OVERHEAD.map(([kind, name]) => ({ kind, name, chars: sizeOfParts(last.parts.filter(fixed[kind])) }))
        .filter((i) => i.chars > 0).map((i) => ({ ...i, percent: percent(i.chars, total) }));
    return items.length === 0 ? null : { label: "inferred", complete: !last.unknown, items };
}

// Pure. steps: the internal steps. requests: how many main requests; recorded: how many of any kind.
// capped: how many summaries were measured when some were left out, else 0. last and before: what the last request, and the
// last one before each summary, carried: {row, unknown, parts, tools (null: not logged), added}.
// listings: {index, names, content} of the skill lists. own: ids of the viewed session. history: loadHistory().
function buildFindings(input) {
    const { steps, requests, recorded, capped, last, before, own, history } = input;
    const findings = [...deniedCards(steps), ...failingCards(steps), ...summaryCards(steps, before),
        ...toolCards(input), ...skillCards(input)];
    const notChecked = [];
    if (requests === 0)
        notChecked.push("Context size, tools and skills: " + (recorded ? "no request could be matched to the main "
            + "conversation." : "this session has no request records."));
    else if (last && !last.tools)
        notChecked.push("Tools: the definitions sent are not in the log.");
    if (others(history?.ids, own) === 0 && findings.some((c) => c.id === "tools" || c.id === "skills"))
        notChecked.push("Other sessions: no saved history of them could be read.");
    if (capped)
        notChecked.push(`Earlier summaries: only the latest ${capped} were measured.`);
    return { overhead: overheadOf(last), findings, notChecked };
}

module.exports = { buildFindings };
