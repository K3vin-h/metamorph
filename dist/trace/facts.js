"use strict";
// A real session as facts only: numbers, times and metamorph's own words. Limits first, in the order of
// docs/contracts.md; an excluded or denied log is never opened.
const fs = require("fs");
const path = require("path");
const { confinePath } = require("../security.js");
const { sessionFolders, RUNNING_MS } = require("./findSession.js");
const { openSession } = require("./readSession.js");
const { loadLimits } = require("./limits.js");
const { isObject } = require("./requests.js");
const { readLog, keyOf } = require("./factsLog.js");
const { checkFacts, FactsError, modelLabel, skippedNotice, brokenNotice, AGENT_TYPES, SKILL_NAME, UNREAD_LOG,
    UNREAD_FOLDER, UNLOGGED_AGENTS, UUID } = require("./factsCheck.js");

const AGENT_FILE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;
const MAX_META = 1e6;
// editsOnly is left out on purpose: it would drop the exclusions.
const LIMIT_OPTIONS = ["dataRoot", "pluginRoot", "live", "isCurrent", "env", "home", "root", "managedDir",
    "profileDirs", "windowsDir"];

// Everything that comes before a log may be read.
async function open(mainFile, projectsRoot, options) {
    const file = confinePath(mainFile, [projectsRoot]);
    if (!file || !file.endsWith(".jsonl") || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
        throw new FactsError("no-log");
    const id = path.basename(file, ".jsonl");
    const given = Object.fromEntries(LIMIT_OPTIONS.filter((k) => options[k] !== undefined).map((k) => [k, options[k]]));
    let folders = [];
    const limitsNow = () => {
        try {
            return loadLimits({ ...given, folders, sessionId: id });
        }
        catch {
            throw new FactsError("settings");
        }
    };
    // An excluded session ID, and the user's and the organization's rules, are known without reading anything. The
    // root folder stands in for the session's, which is not known yet.
    if (limitsNow().excludesSession({ id, folder: path.parse(file).root }))
        throw new FactsError("excluded");
    if (!limitsNow().mayOpenLog(file))
        throw new FactsError("blocked");
    try {
        folders = await sessionFolders(file);
    }
    catch (err) {
        // Only TraceError's own fixed words are looked at.
        throw new FactsError(/ over \d+ MB$/.test(err.message) ? "too-large" : "no-log");
    }
    const limits = limitsNow();
    if (limits.excludesSession({ id, folder: folders[0] }))
        throw new FactsError("excluded");
    if (!limitsNow().mayOpenLog(file))
        throw new FactsError("blocked");
    const now = options.now ?? Date.now();
    const isRecent = (log) => now - (fs.statSync(log, { throwIfNoEntry: false })?.mtimeMs ?? 0) < RUNNING_MS;
    return { file, id: UUID.test(id) ? id : "session", limits, limitsNow, isRecent };
}

const isRealDir = (dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

// Names in <session>/subagents, without opening anything. A link is never followed.
function agentFiles(mainFile, notices) {
    const session = mainFile.slice(0, -".jsonl".length);
    const dir = path.join(session, "subagents");
    let entries;
    try {
        if (!isRealDir(session) || !isRealDir(dir)) {
            // There, but a link or a file: it was not read, which is not the same as empty.
            if ([session, dir].some((d) => fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory() === false))
                notices.push(UNREAD_FOLDER);
            return [];
        }
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        notices.push(UNREAD_FOLDER);
        return [];
    }
    const found = [];
    let skipped = 0;
    // Logs in a folder below this one are not read.
    if (entries.some((entry) => entry.isDirectory()))
        notices.push(UNLOGGED_AGENTS);
    for (const entry of entries) {
        if (!entry.name.startsWith("agent-") || !entry.name.endsWith(".jsonl"))
            continue;
        const raw = AGENT_FILE.exec(entry.name)?.[1];
        // "main" belongs to the main agent.
        if (!raw || raw === "main" || !entry.isFile())
            skipped += 1;
        else
            found.push({ raw, file: path.join(dir, entry.name) });
    }
    if (skipped > 0)
        notices.push(skippedNotice(skipped));
    return found.sort((a, b) => a.raw < b.raw ? -1 : 1);
}

// The files under <session>/subagents, by name only: a followed session is rebuilt when one changes.
function subagentPaths(mainFile) {
    const session = mainFile.slice(0, -".jsonl".length);
    const dir = path.join(session, "subagents");
    try {
        return isRealDir(session) && isRealDir(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [];
    }
    catch {
        return [];
    }
}

async function readMeta(file) {
    try {
        const handle = await openSession(file);
        try {
            if ((await handle.stat()).size > MAX_META)
                return {};
            const meta = JSON.parse(await handle.readFile("utf8"));
            return isObject(meta) ? meta : {};
        }
        finally {
            await handle.close();
        }
    }
    catch {
        return {};
    }
}

const textOrNull = (v) => typeof v === "string" && v ? v : null;

// The agents below main, each with its access and, when open, its log. Parents are settled before a child is opened,
// because a child of an excluded agent is excluded too.
async function subagents(session, main, notices) {
    const agents = agentFiles(session.file, notices);
    agents.forEach((a) => a.key = keyOf(a.raw));
    const byKey = new Map([main, ...agents].map((a) => [a.key, a]));
    const anyExcluded = session.limits.excludesAgent({ id: "metamorph-probe", type: null });
    for (const agent of agents) {
        const metaFile = agent.file.replace(/\.jsonl$/, ".meta.json");
        const meta = session.limitsNow().mayOpenLog(metaFile) ? await readMeta(metaFile) : {};
        const type = textOrNull(meta.agentType);
        Object.assign(agent, { toolUseId: keyOf(meta.toolUseId), metaParent: keyOf(meta.parentAgentId),
            stopped: meta.stoppedByUser === true, finished: meta.finished === true, model: modelLabel(meta.model),
            type: AGENT_TYPES.has(type) ? type : null, parent: null, order: Infinity, log: null,
            access: session.limits.excludesAgent({ id: agent.raw, type }) ? "excluded" : null });
    }
    const opened = [main];
    // A call in an opened log is the best proof of a parent, then the row that names the agent, then the meta file.
    const link = (agent) => {
        const parent = opened.find((o) => o !== agent && o.log?.callIds.has(agent.toolUseId))
            ?? opened.find((o) => o !== agent && o.log?.children.has(agent.key))
            ?? byKey.get(agent.metaParent);
        if (!parent || parent === agent)
            return null;
        agent.parent = parent;
        agent.order = parent.log?.callIds.get(agent.toolUseId ?? parent.log.children.get(agent.key)) ?? Infinity;
        return parent;
    };
    const visit = async (agent) => {
        if (!session.limitsNow().mayOpenLog(agent.file)) {
            agent.access = "denied";
            return;
        }
        agent.access = "open";
        agent.log = await readLog(agent.file, { isRecent: session.isRecent(agent.file) });
        opened.push(agent);
    };
    const unsettled = () => agents.filter((a) => a.access === null);
    for (let pending = unsettled(); pending.length > 0; pending = unsettled()) {
        for (const agent of pending) {
            const parent = link(agent);
            if (byKey.get(agent.metaParent)?.access === "excluded" || parent?.access === "excluded")
                agent.access = "excluded";
            else if (parent && parent.access !== null)
                await visit(agent);
        }
        const left = unsettled();
        if (left.length < pending.length)
            continue;
        // Nobody left has a settled parent. With an exclusion active that is reason enough to close them.
        if (anyExcluded)
            left.forEach((a) => a.access = "excluded");
        else
            await visit(left.find((a) => !a.parent) ?? left[0]);
    }
    agents.forEach(link);
    // An agent that an opened log names, with no file here.
    const isMissing = opened.some((o) => [...o.log?.children.keys() ?? []].some((key) => !byKey.has(key)));
    if (isMissing && !notices.includes(UNLOGGED_AGENTS))
        notices.push(UNLOGGED_AGENTS);
    return agents;
}

// main, then depth first, siblings in the order of their calls; agents without a known parent last, by ID.
function ordered(main, agents) {
    const below = new Map();
    for (const agent of agents) {
        if (agent.parent)
            below.set(agent.parent, (below.get(agent.parent) ?? []).concat(agent));
    }
    const out = new Set();
    const walk = (root, depth) => {
        const stack = [[root, depth]];
        while (stack.length > 0) {
            const [agent, level] = stack.pop();
            if (out.has(agent))
                continue;
            agent.depth = level;
            out.add(agent);
            const next = (below.get(agent) ?? []).sort((a, b) => a.order - b.order || (a.raw < b.raw ? -1 : 1));
            for (const child of next.reverse())
                stack.push([child, level === null ? null : level + 1]);
        }
    };
    walk(main, 0);
    agents.filter((a) => !a.parent).forEach((a) => walk(a, null));
    // What is left names each other as parents.
    for (const agent of agents) {
        if (!out.has(agent)) {
            agent.parent = null;
            walk(agent, null);
        }
    }
    return [...out];
}

const UNKNOWN_NUMBERS = { startedAt: null, endedAt: null, steps: null, requests: null, durationMs: null, tokens: null,
    context: null };

// A log with a damaged line still places its agents, but its numbers would look complete.
const whole = (log) => log && !log.broken ? log : null;

function digest(log, isRunning, fileNumber) {
    if (!log)
        return { goal: null, report: null, ...UNKNOWN_NUMBERS, tools: null, skills: null, files: null, commits: [],
            errors: null, checks: null };
    const usages = [...log.requests].map((r) => r.usage);
    const tokens = usages.length === 0 || usages.includes(null) ? null : usages.reduce((sum, u) => ({
        input: sum.input + u.input, cacheRead: sum.cacheRead + u.cacheRead,
        cacheWrite: sum.cacheWrite + u.cacheWrite, output: sum.output + u.output }));
    const last = usages.at(-1);
    const total = last ? last.input + last.cacheRead + last.cacheWrite : null;
    const end = isRunning ? null : log.last;
    return { goal: null, report: null,
        startedAt: log.first === null ? null : new Date(log.first).toISOString(),
        endedAt: end === null ? null : new Date(end).toISOString(), steps: log.steps.length, requests: usages.length,
        durationMs: end === null ? null : end - log.first,
        tokens: tokens && Object.values(tokens).every(Number.isSafeInteger) ? { ...tokens } : null,
        context: Number.isSafeInteger(total) ? { totalTokens: total } : null,
        tools: [...log.tools.values()].map((t) => ({ ...t })),
        skills: Array(log.skills.size).fill(SKILL_NAME),
        files: [...log.files.values()].map(({ hash, action, label }) => ({ path: fileNumber(hash), action, label })),
        commits: [], errors: log.errors,
        checks: log.checks.filter((c) => !c.denied).map(({ n, kind, ok }) => ({ n, kind, ok })) };
}

function rowOf(agent, session, fileNumber) {
    const ref = { id: agent.id, parentId: agent.parent?.id ?? null, depth: agent.depth };
    if (agent.access !== "open")
        return { ...ref, type: null, description: null, model: null, toolUseId: null, status: null, linkLabel: null,
            access: agent.access, goal: null, report: null, ...UNKNOWN_NUMBERS, tools: [], skills: [], files: [],
            commits: [], errors: [], checks: [] };
    const status = agent.stopped ? "stopped" : agent.finished ? "finished"
        : session.isRecent(agent.file) ? "running" : "unknown";
    return { ...ref, type: agent.type, description: null, model: agent.model ?? agent.log?.model ?? null,
        toolUseId: null, status, linkLabel: agent.id === "main" || agent.parent ? "logged" : "unknown",
        access: "open", ...digest(whole(agent.log), status === "running", fileNumber) };
}

const noticesOf = (limits, notices, logs) => {
    const broken = logs.reduce((sum, log) => sum + (log?.broken ?? 0), 0);
    return [...limits.notices, ...notices, ...(logs.some((log) => !whole(log)) ? [UNREAD_LOG] : []),
        ...(broken > 0 ? [brokenNotice(broken)] : [])];
};

// Unexpected errors can quote a path or log text, so only fixed words leave.
async function guarded(run) {
    try {
        return checkFacts(await run());
    }
    catch (err) {
        throw err instanceof FactsError ? err : new FactsError("failed");
    }
}

// The Overview of docs/contracts.md, "Facts-only mode".
function buildFacts(mainFile, projectsRoot, options = {}) {
    return guarded(async () => {
        const session = await open(mainFile, projectsRoot, options);
        const main = { raw: "main", key: keyOf("main"), file: session.file, access: "open", parent: null, type: null, stopped: false,
            finished: false, model: null,
            log: await readLog(session.file, { isMain: true, isRecent: session.isRecent(session.file) }) };
        const notices = [];
        const agents = ordered(main, await subagents(session, main, notices));
        // A followed session passes the same map each time, so an agent keeps its number when others are added.
        const agentNumbers = options.agentNumbers ?? new Map();
        agents.forEach((agent, i) => {
            if (i > 0 && !agentNumbers.has(agent.key))
                agentNumbers.set(agent.key, agentNumbers.size + 1);
            agent.id = i === 0 ? "main" : `agent ${agentNumbers.get(agent.key)}`;
        });
        const numbers = new Map();
        const fileNumber = (hash) => {
            if (!numbers.has(hash))
                numbers.set(hash, `file ${numbers.size + 1}`);
            return numbers.get(hash);
        };
        const rows = agents.map((agent) => rowOf(agent, session, fileNumber));
        const openLogs = agents.filter((a) => a.access === "open").map((a) => a.log);
        return { version: 1, factsOnly: true,
            session: { id: session.id, title: null, goal: null, running: rows[0].status === "running" },
            agents: rows, conflicts: [], claims: [], timeline: { start: null, end: null, spans: [], longestPath: [] },
            notices: noticesOf(session.limits, notices, openLogs) };
    });
}

// The step list of the main agent. Only its log is opened.
function buildFactsTrace(mainFile, projectsRoot, options = {}) {
    return guarded(async () => {
        const session = await open(mainFile, projectsRoot, options);
        const log = await readLog(session.file, { isMain: true, isRecent: session.isRecent(session.file) });
        return { version: 1, factsOnly: true, session: { id: session.id, running: session.isRecent(session.file) },
            steps: whole(log)?.steps ?? null, notices: noticesOf(session.limits, [], [log]) };
    });
}

module.exports = { buildFacts, buildFactsTrace, subagentPaths, checkFacts, FactsError };
