"use strict";
// A real session as facts only: numbers, times and metamorph's own words, plus the names of the user's own agents and
// skills. The shapes are sections 1 to 4 of the trace contract. Limits first: before all of them are known, a log is
// read only for the folders the session ran in.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { confinePath, sha256 } = require("../security.js");
const { sessionFolders, everyName, mayOpenByEveryName, linkScan, RUNNING_MS, OPEN_CALL_MS } = require("./findSession.js");
const { openSession } = require("./readSession.js");
const { configRoot, loadLimits } = require("./limits.js");
const { settingsDirs } = require("./limitSources.js");
const { isObject } = require("./requests.js");
const { readLog, keyOf, finalRequest } = require("./factsLog.js");
const { loadNames, nameFolders, match } = require("./names.js");
const time = require("./time.js");
const { checkFacts, FactsError, modelLabel, skippedNotice, brokenNotice, AGENT_TYPES, UNREAD_LOG, UNREAD_FOLDER,
    UNLOGGED_AGENTS, UUID } = require("./factsCheck.js");

const AGENT_FILE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;
const LOG_LIKE = /^agent-.*\.jsonl$/;
const MAX_META = 1e6;
// A journal holds what every agent of a run answered.
const MAX_JOURNAL = 10e6;
// A line that can't be parsed takes far longer than a good one.
const MAX_BAD_ROWS = 1000;
// A meta file or a journal and its log are never written at the same instant.
const META_SLACK_MS = 2000;
// How old the rules may be when the next agent's files are opened. Before an answer they are always read again.
const FRESH_MS = 20;
// editsOnly is left out on purpose: it would drop the exclusions.
const LIMIT_OPTIONS = ["dataRoot", "pluginRoot", "live", "isCurrent", "env", "home", "root", "managedDir",
    "profileDirs", "windowsDir"];
// snapshot -> what stillAllowed asks again about it.
const KEPT = new WeakMap();

const refusal = (limits) => limits.isSavedUnusable ? "saved" : "blocked";

// Everything that comes before a log may be read.
async function open(mainFile, projectsRoot, options) {
    const file = confinePath(mainFile, [projectsRoot]);
    if (!file || !file.endsWith(".jsonl") || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
        throw new FactsError("no-log");
    const id = path.basename(file, ".jsonl");
    const given = Object.fromEntries(LIMIT_OPTIONS.filter((k) => options[k] !== undefined).map((k) => [k, options[k]]));
    let folders = [];
    // One look at the links for the whole build, taken after sessionFolders.
    let scan;
    // Stands in for a folder while the session's own are not known, or not asked about.
    const { root: top } = path.parse(file);
    const limitsNow = (links = scan ?? linkScan(projectsRoot)) => {
        try {
            const limits = loadLimits({ ...given, folders, sessionId: id });
            // Every question about a log, an info file or a journal is asked about every name of it.
            // With no rule and no excluded ID to refuse another name, the links are not looked at. Before the session's
            // folders are read only the user's and the organization's rules can be known; after that, all of them must be.
            const look = limits.noReadRules && !limits.excludesSession({ id: "", folder: top })
                && (scan === undefined || limits.contents) ? () => [] : links;
            // Excluded by an ID that any name of the log gives it, or by any folder the session ran in. When a name
            // can't be worked out, mayOpenLog refuses the log.
            const isExcluded = (where) => [file, ...everyName(projectsRoot, look)(file) ?? []]
                .some((name) => limits.excludesSession({ id: path.basename(name, ".jsonl"), folder: top }))
                || (where.length > 0 ? where : [undefined]).some((folder) => limits.excludesSession({ id, folder }));
            return { ...limits, isExcluded, mayOpenLog: mayOpenByEveryName(limits.mayOpenLog, projectsRoot, look) };
        }
        catch {
            throw new FactsError("settings");
        }
    };
    // An excluded session ID, and the user's and the organization's rules, are known without reading anything.
    const early = limitsNow();
    if (early.isExcluded([top]))
        throw new FactsError("excluded");
    if (!early.mayOpenLog(file))
        throw new FactsError(refusal(early));
    let isStopped = false;
    const scanned = stampOf(file);
    try {
        folders = await sessionFolders(file, (folder) => isStopped = early.excludesSession({ id, folder }));
    }
    catch (err) {
        // Only TraceError's own fixed words are looked at.
        throw new FactsError(err.reason ?? (/ over \d+ MB$/.test(err.message) ? "too-large" : "no-log"));
    }
    // Not asked again below: the settings may have changed since, and the folders after this one were not read.
    if (isStopped)
        throw new FactsError("excluded");
    scan = linkScan(projectsRoot);
    let readAt = performance.now();
    const limits = limitsNow();
    let last = limits;
    // For one agent after another: rules read again for each took longer than the rest of a key press.
    const limitsSoon = () => {
        const at = performance.now();
        if (at - readAt > FRESH_MS) {
            readAt = at;
            last = limitsNow();
        }
        return last;
    };
    // For after the read: may the log have named another folder since they were asked about?
    const hasNewFolder = async () => stampOf(file) !== scanned
        && (await sessionFolders(file)).some((folder) => !folders.includes(folder));
    if (limits.isExcluded(folders))
        throw new FactsError("excluded");
    if (!limits.mayOpenLog(file))
        throw new FactsError(refusal(limits));
    const now = options.now ?? Date.now();
    const changedWithin = (log, ms) => now - (fs.statSync(log, { throwIfNoEntry: false })?.mtimeMs ?? 0) < ms;
    const isRecent = (log) => changedWithin(log, RUNNING_MS);
    const root = options.root ?? configRoot(options.env ?? process.env, options.home ?? os.homedir());
    return { file, id, folders, limits, limitsNow, limitsSoon, hasNewFolder, now, changedWithin, isRecent, isCurrent: options.isCurrent === true, root };
}

const isRealDir = (dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

// A folder's entries by name, or null when it can't be listed.
function listing(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
    }
    catch {
        return null;
    }
}

// The agent logs of a session by name, without opening anything: in <session>/subagents, and for workflow agents in
// subagents/workflows/<run>. A link is never followed. paths: everything looked at, to be watched.
function agentFiles(mainFile) {
    const session = mainFile.slice(0, -".jsonl".length);
    const dir = path.join(session, "subagents");
    const found = [];
    const paths = [];
    const seen = new Set();
    let skipped = 0;
    let isUnread = false;
    let isUnlogged = false;
    const list = (folder) => {
        const entries = listing(folder);
        isUnread ||= entries === null;
        return (entries ?? []).map((entry) => {
            const file = path.join(folder, entry.name);
            paths.push(file);
            return { entry, file };
        });
    };
    const take = ({ entry, file }, run = null) => {
        if (!entry.name.startsWith("agent-") || !entry.name.endsWith(".jsonl"))
            return;
        const raw = AGENT_FILE.exec(entry.name)?.[1];
        // "main" belongs to the main agent, and an ID that is there twice to the first log.
        if (!raw || raw === "main" || !entry.isFile() || seen.has(raw)) {
            skipped += 1;
            return;
        }
        seen.add(raw);
        found.push({ raw, file, run });
    };
    // A folder whose logs are not read; a log's name in it is worth saying.
    const leave = (folder) => {
        isUnlogged ||= listing(folder)?.some((entry) => LOG_LIKE.test(entry.name)) === true;
    };
    try {
        if (isRealDir(session) && isRealDir(dir)) {
            let workflows = null;
            for (const item of list(dir)) {
                if (item.entry.name === "workflows" && item.entry.isDirectory())
                    workflows = item.file;
                else if (item.entry.name === "workflows" && item.entry.isSymbolicLink())
                    isUnread = true;
                else if (item.entry.isDirectory())
                    leave(item.file);
                else
                    take(item);
            }
            for (const run of workflows ? list(workflows) : []) {
                if (run.entry.isSymbolicLink())
                    isUnread = true;
                else if (!run.entry.isDirectory())
                    isUnlogged ||= LOG_LIKE.test(run.entry.name);
                else {
                    for (const item of list(run.file)) {
                        if (item.entry.isDirectory())
                            leave(item.file);
                        else
                            take(item, keyOf(run.entry.name));
                    }
                }
            }
        }
        // There, but a link or a file: it was not read, which is not the same as empty.
        else
            isUnread = [session, dir].some((d) => fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory() === false);
    }
    catch {
        isUnread = true;
    }
    const notices = [...(isUnread ? [UNREAD_FOLDER] : []), ...(isUnlogged ? [UNLOGGED_AGENTS] : []),
        ...(skipped > 0 ? [skippedNotice(skipped)] : [])];
    found.sort((a, b) => a.raw < b.raw ? -1 : 1);
    return { dir, found, paths, notices };
}

// The files under <session>/subagents, by name only: a followed session is rebuilt when one changes.

// What parse makes of a small file's text, with the file's change time; {} when it can't be read.
async function readSmall(file, max, parse) {
    try {
        const handle = await openSession(file);
        try {
            const stat = await handle.stat();
            return stat.size > max ? {} : { ...parse(await handle.readFile("utf8")), at: stat.mtimeMs };
        }
        finally {
            await handle.close();
        }
    }
    catch {
        return {};
    }
}

const readMeta = (file) => readSmall(file, MAX_META, (text) => {
    const meta = JSON.parse(text);
    return isObject(meta) ? meta : {};
});

// Whose latest row in a workflow run's journal is a result: only their IDs, never what they answered.
const readJournal = (file) => readSmall(file, MAX_JOURNAL, (text) => {
    const done = new Set();
    let bad = 0;
    for (const line of text.split("\n")) {
        if (!line)
            continue;
        let row = null;
        try {
            row = JSON.parse(line);
        }
        catch {
            // Damaged or half-written: says nothing, and with too many of them neither does the rest.
            bad += 1;
            if (bad > MAX_BAD_ROWS)
                return {};
        }
        if (typeof row?.agentId !== "string")
            continue;
        if (row.type === "result")
            done.add(row.agentId);
        else
            done.delete(row.agentId);
    }
    return { done };
});

const textOrNull = (v) => typeof v === "string" && v ? v : null;
const metaFileOf = (log) => log.replace(/\.jsonl$/, ".meta.json");
const journalOf = (log) => path.join(path.dirname(log), "journal.jsonl");

// What an info file says about where an agent belongs: the part of it that decides what may be shown.
const placeOf = (meta) => ({ type: textOrNull(meta.agentType), toolUseId: keyOf(meta.toolUseId),
    metaParent: keyOf(meta.parentAgentId), isDeep: typeof meta.spawnDepth === "number" && meta.spawnDepth > 1 });

// The size and time of a file, "" when there is none.
function stampOf(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    // The change time too: the other two can be kept when a file is rewritten.
    return stat ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "";
}

// What each agent's info file says, and its run's journal. Their texts stay here: the type is shown only when it is a
// name metamorph knows.
async function describe(session, found) {
    const journals = new Map();
    for (const agent of found) {
        const journalFile = journalOf(agent.file);
        if (agent.run && !journals.has(journalFile))
            journals.set(journalFile, session.limitsSoon().mayOpenLog(journalFile) ? await readJournal(journalFile) : {});
        const journal = journals.get(journalFile);
        const metaFile = metaFileOf(agent.file);
        const stamp = stampOf(metaFile);
        const meta = session.limitsSoon().mayOpenLog(metaFile) ? await readMeta(metaFile) : {};
        Object.assign(agent, { key: keyOf(agent.raw), ...placeOf(meta), stamp, stopped: meta.stoppedByUser === true,
            finished: meta.finished === true, metaAt: meta.at, resultAt: journal?.done?.has(agent.raw) ? journal.at : null,
            model: modelLabel(meta.model), parent: null, call: null, log: null, access: null });
    }
    return found;
}

// An agent with what its info file says now; only a file that changed is read again.
function placedNow(limits, agent) {
    const metaFile = metaFileOf(agent.file);
    if (stampOf(metaFile) === agent.stamp || !limits.mayOpenLog(metaFile))
        return agent;
    let meta = {};
    let fd;
    try {
        const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
        fd = fs.openSync(metaFile, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
        const stat = fs.fstatSync(fd);
        if (stat.isFile() && stat.size <= MAX_META)
            meta = JSON.parse(fs.readFileSync(fd, "utf8"));
    }
    catch {
        // Gone or not readable says nothing, as when it is built.
    }
    finally {
        if (fd !== undefined)
            fs.closeSync(fd);
    }
    return { ...agent, ...placeOf(isObject(meta) ? meta : {}) };
}

const isAnyExcluded = (limits) => limits.excludesAgent({ id: "metamorph-probe", type: null });

// Everything that decides what may be shown, made without reading a log. It holds names, so it is never sent.
function policyOf(limits, file, agents, names) {
    return JSON.stringify([sha256(file), isAnyExcluded(limits), limits.mayOpenLog(file),
        agents.map((a) => [a.key, a.run, keyOf(a.type), a.toolUseId, a.metaParent, a.isDeep,
            limits.excludesAgent({ id: a.raw, type: a.type }),
            limits.mayOpenLog(a.file), limits.mayOpenLog(metaFileOf(a.file))]),
        [...new Set(agents.filter((a) => a.run).map((a) => journalOf(a.file)))].map((journal) => limits.mayOpenLog(journal)),
        limits.contents, limits.notices, limits.names, [...names.agents].sort(), [...names.skills].sort()]);
}

// The project folders of one folder a session ran in.
const projectsOf = (folder) => typeof folder === "string" ? settingsDirs(folder).dirs : [];

function watchList(session, list, options) {
    const settings = [options.dataRoot, options.pluginRoot].filter(Boolean).map((root) => path.join(root, "config.jsonc"));
    settings.push(path.join(session.root, "settings.json"));
    for (const dir of new Set(session.folders.flatMap(projectsOf)))
        settings.push(path.join(dir, ".claude", "settings.json"), path.join(dir, ".claude", "settings.local.json"));
    // A file edited through a link changes only what the link leads to.
    const behind = settings.flatMap((file) => {
        try {
            return [fs.realpathSync(file)];
        }
        catch {
            return [];
        }
    });
    return [...new Set([session.file, list.dir, ...list.paths, ...settings, ...behind,
        ...nameFolders({ configRoot: session.root, projects: projectsOf(session.folders[0]), limits: session.limits })])];
}

// 48 bits of a hash, as a whole number.
const hash48 = (text) => Number.parseInt(sha256(text).slice(0, 12), 16);

// For the pane, whose every run is a new process: a revision made from the files instead of counted.
function stampsOf(session, list, watch) {
    const stamp = (file, isLog) => {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        const age = session.now - stat?.mtimeMs;
        return stat ? [stat.size, stat.mtimeMs, ...(isLog ? [age < RUNNING_MS, age < OPEN_CALL_MS] : [])] : null;
    };
    const logs = new Set([session.file, ...list.paths]);
    return [[...logs].map((file) => stamp(file, true)), watch.filter((file) => !logs.has(file)).map((file) => stamp(file, false))];
}
const revisionOf = (stamps, policy, bucket) => hash48(JSON.stringify([stamps, policy, bucket])) || 1;

const isTicking = (flame) => flame.agents.some((a) => a.segments?.some((s) => s.end === "running"));

// The snapshot a pane handed back, when it is whole and was made under the limits and names of now; else null.
function fromHeld(held, policy, names) {
    try {
        const { revision, overview, flame, traces } = held;
        const ids = overview.agents.map((a) => a.id);
        const isSameOrder = (list, key) => list.length === ids.length && list.every((item, i) => item[key] === ids[i]);
        if (held.policy !== hash48(policy) || !Number.isSafeInteger(revision) || !isSameOrder(flame.agents, "id")
            || !isSameOrder(traces, "agent"))
            return null;
        const isSound = [overview, flame, ...traces]
            .every((part) => checkFacts(part, names).revision === revision && part.version === 2);
        // Asked here, so that a shape this can't be asked of counts as damaged too.
        return isSound ? { revision, overview, flame, traces, ticking: isTicking(flame) } : null;
    }
    catch {
        return null;
    }
}

function groupBy(list, keyed) {
    const groups = new Map();
    for (const item of list) {
        const key = keyed(item);
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(item);
    }
    return groups;
}

// Reads the agents' logs that may be read. A parent is settled before a child is opened, because a child of an excluded
// agent is excluded too. Each agent is looked at again only when its parent is settled or a new log says something about
// it, so many agents take no longer each.
async function subagents(session, main, agents, names, anyExcluded, logs) {
    const byKey = new Map([main, ...agents].map((a) => [a.key, a]));
    const byCall = groupBy(agents, (a) => a.toolUseId);
    const byRun = groupBy(agents, (a) => a.run);
    // What the opened logs say: who made a call, named an agent or ran a workflow. The first log to say it counts.
    const proof = { calls: new Map(), children: new Map(), runs: new Map() };
    const ids = new Set(); // of every call in the opened logs
    const queue = [];
    const waiting = new Map(); // an unsettled parent -> the agents that wait for it
    const lookAt = (list) => {
        for (const agent of list ?? [])
            queue.push(agent);
    };
    const note = (owner) => {
        for (const id of owner.log?.ids ?? [])
            ids.add(id);
        const said = [[proof.calls, owner.log?.spawns, byCall], [proof.children, owner.log?.children, null],
            [proof.runs, owner.log?.runs, byRun]];
        for (const [known, told, group] of said) {
            for (const key of told?.keys() ?? []) {
                if (!known.has(key)) {
                    known.set(key, owner);
                    lookAt(group ? group.get(key) : byKey.has(key) ? [byKey.get(key)] : []);
                }
            }
        }
    };
    // A call in an opened log is the best proof of a parent, then the row that names the agent. Else the parent the info
    // file names, and no other. Without one, the workflow that ran it, and then main; but an agent that is deeper down, or
    // that was started by a call no opened log holds, has a parent nobody knows. With an exclusion active an agent that
    // nothing places stays unplaced: a hidden one may have started it.
    const parentOf = (agent) => {
        const other = (found) => found === agent ? undefined : found;
        const said = other(proof.calls.get(agent.toolUseId)) ?? other(proof.children.get(agent.key));
        if (said || agent.metaParent)
            return said ?? other(byKey.get(agent.metaParent)) ?? null;
        if (agent.isDeep || (agent.toolUseId && !ids.has(agent.toolUseId)))
            return null;
        return other(proof.runs.get(agent.run)) ?? (agent.run && !anyExcluded ? main : null);
    };
    const settle = (agent, access) => {
        agent.access = access;
        lookAt(waiting.get(agent));
    };
    const visit = async (agent) => {
        if (!session.limitsSoon().mayOpenLog(agent.file)) {
            settle(agent, "denied");
            return;
        }
        agent.log = await readLog(agent.file, { isRecent: session.isRecent(agent.file),
            contents: session.limits.contents && session.limitsSoon().contents, names, logs });
        note(agent);
        settle(agent, "open");
    };
    note(main);
    for (const agent of agents) {
        if (session.limits.excludesAgent({ id: agent.raw, type: agent.type }))
            agent.access = "excluded";
    }
    // Every agent once, and then again as there is something new about it.
    queue.length = 0;
    lookAt(agents);
    let next = 0;
    let unsettled = 0;
    let unplaced = 0;
    for (;;) {
        while (next < queue.length) {
            const agent = queue[next++];
            if (agent.access !== null)
                continue;
            const parent = parentOf(agent);
            if (byKey.get(agent.metaParent)?.access === "excluded" || parent?.access === "excluded")
                settle(agent, "excluded");
            else if (parent && parent.access !== null)
                await visit(agent);
            else if (parent) {
                if (!waiting.has(parent))
                    waiting.set(parent, []);
                waiting.get(parent).push(agent);
            }
        }
        while (unsettled < agents.length && agents[unsettled].access !== null)
            unsettled += 1;
        if (unsettled === agents.length)
            break;
        // Nobody left has a settled parent. With an exclusion active that is reason enough to close them.
        if (anyExcluded) {
            agents.filter((a) => a.access === null).forEach((a) => a.access = "excluded");
            break;
        }
        while (unplaced < agents.length && (agents[unplaced].access !== null || parentOf(agents[unplaced])))
            unplaced += 1;
        await visit(agents[unplaced] ?? agents[unsettled]);
    }
    for (const agent of agents) {
        const parent = parentOf(agent);
        if (parent) {
            agent.parent = parent;
            agent.call = parent.log?.spawns.get(agent.toolUseId) ?? parent.log?.children.get(agent.key) ?? null;
        }
    }
    return byKey;
}

// main, then depth first, siblings in the order of their calls; agents without a shown parent last, by number.
function ordered(main, agents) {
    const byNumber = [...agents].sort((a, b) => a.number - b.number);
    const below = groupBy(byNumber.filter((a) => a.shownParent), (a) => a.shownParent);
    const out = new Set();
    const walk = (root, depth) => {
        const stack = [[root, depth]];
        while (stack.length > 0) {
            const [agent, level] = stack.pop();
            if (out.has(agent))
                continue;
            agent.depth = level;
            out.add(agent);
            const next = (below.get(agent) ?? []).sort((a, b) => a.order - b.order || a.number - b.number);
            for (const child of next.reverse())
                stack.push([child, level === null ? null : level + 1]);
        }
    };
    walk(main, 0);
    byNumber.filter((a) => !a.shownParent).forEach((a) => walk(a, null));
    // What is left names each other as parents.
    for (const agent of byNumber) {
        if (!out.has(agent)) {
            agent.shownParent = null;
            walk(agent, null);
        }
    }
    return [...out];
}

// A log with a damaged line still places its agents, but its numbers would look complete.
const whole = (log) => log && !log.broken && !log.isOver ? log : null;

// isBelowRunning: an agent that this one started, directly or not, is running.
function statusOf(agent, session, isBelowRunning) {
    // What an info file or a journal says holds only until the agent goes on.
    const goesOnAfter = (at) => (agent.log?.moments ?? []).some((m) => m.at > at + META_SLACK_MS);
    const isOver = !goesOnAfter(agent.metaAt);
    if (isOver && agent.stopped)
        return "stopped";
    if (isOver && agent.finished)
        return "finished";
    if (agent.resultAt && !goesOnAfter(agent.resultAt))
        return "finished";
    // The result of the call that started it, when nothing of the agent is later.
    const { ended, result } = agent.call ?? {};
    if (ended && result && !goesOnAfter(result.at))
        return ended;
    if (session.isRecent(agent.file))
        return "running";
    // A log does not change while a call is open. In the pane, main's session is known to be there.
    const isAlive = isBelowRunning || (agent.id === "main" && session.isCurrent)
        || session.changedWithin(agent.file, OPEN_CALL_MS);
    return isAlive && agent.log && time.hasOpenCall(timeInput(agent.log)) ? "running" : "unknown";
}

const sum = (list, value) => list.reduce((total, item) => total + value(item), 0);
const COUNTS = ["input", "cacheRead", "cacheWrite", "output"];

// Intervals joined where they touch or overlap, and their total length.
function covered(intervals) {
    let total = 0;
    let end = 0;
    for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
        total += Math.max(0, to - Math.max(from, end));
        end = Math.max(end, to);
    }
    return total;
}
const spanOf = (s) => [s.start, s.start + s.ms];
const isWork = (s) => s.doing === "model" || s.doing === "tool";

// What a row says when its log can't be read in full.
const UNREAD = { start: null, steps: null, requests: null, time: null, tokens: null, context: null, contexts: null,
    tools: null, files: null, skills: null, errors: null, checks: null };

function requestsOf(log, rel) {
    const list = [...log.requests].sort((a, b) => a.step.n - b.step.n);
    return { numbers: new Map(list.map((r, i) => [r, i + 1])), list: list.map((r, i) => {
        const context = r.usage ? r.usage.input + r.usage.cacheRead + r.usage.cacheWrite : null;
        const usage = Number.isSafeInteger(context) ? r.usage : null;
        return { n: i + 1, start: rel(r.step.time), input: usage?.input ?? null, cacheRead: usage?.cacheRead ?? null,
            cacheWrite: usage?.cacheWrite ?? null, output: usage?.output ?? null, context: usage ? context : null };
    }) };
}

const isHidden = (child) => child !== undefined && child.access !== "open";

// Who had each moment of an agent's time; null past the work budget.
function timesOf(agent, session, spawned) {
    const { log } = agent;
    return time.sweep({ now: session.now, running: agent.status === "running", below: agent.id !== "main",
        ...timeInput(log, spawned) });
}

// What time.js needs of a log. spawned only says which calls are hidden.
function timeInput(log, spawned = new Map()) {
    return { moments: log.moments.map((m) => {
            const owner = m.request && finalRequest(m.request);
            return { kind: m.kind, at: m.at, order: m.order, request: owner, finishes: m.finishes,
                n: m.step ? (owner.step ?? m.step).n : null };
        }),
        calls: log.calls.map((c) => ({ n: c.step.n, request: finalRequest(c.request), start: c.step.time, order: c.order,
            tool: c.tool, hidden: isHidden(spawned.get(c)), result: c.result })) };
}

// One agent's steps, requests, segments and row, from its log.
function digest(agent, { startedAt, fileNumbers, spawned }) {
    const log = whole(agent.log);
    if (!log)
        return { row: UNREAD, steps: null, requests: null, segments: null, forYou: [] };
    const { times } = agent;
    const rel = (at) => at === null ? null : at - startedAt;
    const callTimes = new Map(log.calls.map((call, i) => [call, times.calls[i]]));
    const segments = times.segments.map((s) => ({ doing: s.doing, tool: s.tool, start: s.start - startedAt, ms: s.ms,
        own: s.own, n: s.n, failed: s.tool !== null && log.ordered[s.n - 1].call.outcome === "failed", end: s.end }));
    // Step number -> the thinking that led to it.
    const thinking = new Map();
    segments.forEach((s, index) => {
        if (s.doing !== "model" || s.n === null)
            return;
        const found = thinking.get(s.n) ?? { index, start: s.start, ms: 0, own: 0, end: s.end };
        found.ms += s.ms;
        found.own += s.own;
        found.end = s.end;
        thinking.set(s.n, found);
    });
    const requests = requestsOf(log, rel);
    const sameAs = new Map(); // the hash of a check -> its number in this agent
    let turn = 0;
    const steps = log.ordered.map((step) => {
        turn += step.type === "reply" ? 1 : 0;
        const out = { n: step.n, type: step.type, turn, request: requests.numbers.get(finalRequest(step.request)) ?? null,
            start: rel(step.time), ms: null, own: null, end: null, outcome: null, segment: null, tool: null, command: null,
            program: null, files: [], skill: step.skill?.name ?? null, agent: null, background: false, checks: [],
            lines: null };
        const { call } = step;
        if (call) {
            const child = spawned.get(call);
            const hidden = isHidden(child);
            Object.assign(out, { tool: call.tool, outcome: call.outcome, background: call.background, command: call.command,
                program: call.program, lines: call.lines });
            if (call.outcome === "ok")
                out.files = call.files.map(({ hash, action, label }) => ({ file: fileNumbers.get(hash), action, label }));
            out.checks = call.checks.map(({ kind, same, ok }) => {
                if (!sameAs.has(same))
                    sameAs.set(same, sameAs.size + 1);
                return { kind, same: sameAs.get(same), ok };
            });
            if (step.type === "subagent" && child)
                out.agent = hidden ? "hidden" : child.id;
            // Nothing says when a hidden agent ran, or for how long.
            if (hidden)
                out.start = null;
            else {
                const { ms, own, end, segment } = callTimes.get(call);
                Object.assign(out, { ms, own, end, segment });
            }
        }
        else if (step.type === "reply" || step.type === "error") {
            const found = thinking.get(step.n);
            out.start = found?.start ?? out.start;
            if (out.start !== null) {
                Object.assign(out, { ms: found?.ms ?? 0, own: found?.own ?? 0, end: found?.end ?? "known",
                    segment: found?.index ?? null });
            }
        }
        return out;
    });
    return { row: rowNumbers(steps, requests.list, segments, times, log, rel), steps, requests: requests.list, segments,
        forYou: times.forYou.map((w) => ({ start: w.start - startedAt, ms: w.ms })) };
}

function rowNumbers(steps, requests, segments, times, log, rel) {
    const tools = new Map();
    const files = new Map();
    const skills = new Map();
    const toolOf = (label) => {
        if (!tools.has(label))
            tools.set(label, { tool: label, calls: 0, failed: 0, denied: 0, own: 0, missing: false, unknown: 0 });
        return tools.get(label);
    };
    for (const step of steps) {
        if (step.tool !== null) {
            const tool = toolOf(step.tool);
            tool.calls += 1;
            tool.failed += step.outcome === "failed" ? 1 : 0;
            tool.denied += step.outcome === "denied" ? 1 : 0;
            tool.missing ||= step.ms === null;
            tool.unknown += step.outcome === "unknown" ? 1 : 0;
        }
        if (step.type === "skill") {
            const { id, name } = log.ordered[step.n - 1].skill;
            const skill = skills.get(id) ?? { skill: name, uses: 0, first: step.n };
            skill.uses += 1;
            skills.set(id, skill);
        }
        for (const { file, action, label } of step.files) {
            const entry = files.get(file) ?? { file, read: 0, edited: 0, first: step.n, label: "inferred" };
            entry[action] += 1;
            if (label === "logged")
                entry.label = label;
            files.set(file, entry);
        }
    }
    for (const s of segments) {
        if (s.doing === "tool")
            toolOf(s.tool).own += s.own;
    }
    const of = (doing) => sum(segments.filter((s) => s.doing === doing), (s) => s.own);
    const isKnown = requests.length > 0 && requests.every((r) => r.context !== null);
    const tokens = isKnown ? Object.fromEntries(COUNTS.map((k) => [k, sum(requests, (r) => r[k])])) : null;
    return { start: rel(times.first), steps: steps.length, requests: requests.length,
        time: times.first === null ? null : { work: of("model") + of("tool"), waitingForYou: of("waiting for you"),
            waitingForAgents: of("waiting for agents"), unknown: of("unknown"),
            about: segments.some((s) => isWork(s) && s.end !== "known"), missing: times.missing },
        tokens: tokens && Object.values(tokens).every(Number.isSafeInteger) ? tokens : null,
        context: requests.at(-1)?.context ?? null, contexts: requests.map((r) => r.context),
        tools: [...tools.values()].sort((a, b) => b.own - a.own || b.calls - a.calls || a.tool.localeCompare(b.tool)),
        files: [...files.values()].sort((a, b) => a.file - b.file), skills: [...skills.values()],
        errors: steps.filter((s) => s.type === "error" || s.outcome === "failed")
            .map((s) => ({ n: s.n, tool: s.tool, start: s.start })),
        checks: steps.flatMap((s) => s.checks.map((c) => ({ n: s.n, kind: c.kind, same: c.same, ok: c.ok, start: s.start }))) };
}

// Gives every new key the next number, in the order they come.
function numberAll(numbers, keys) {
    for (const key of keys) {
        if (!numbers.has(key))
            numbers.set(key, numbers.size + 1);
    }
}

// The agents below main that are shown, with their numbers, names and places.
function arrange(main, agents, names, numbers) {
    const shown = agents.filter((a) => a.access === "open");
    const first = (a) => a.log?.first ?? Number.MAX_SAFE_INTEGER;
    // agents is in the order of the logged IDs, and a sort keeps it for equal times.
    numberAll(numbers, [...shown].sort((a, b) => first(a) - first(b)).map((a) => a.key));
    for (const agent of shown) {
        agent.number = numbers.get(agent.key);
        agent.id = `agent-${agent.number}`;
        const known = AGENT_TYPES.has(agent.type) ? agent.type : match(names.agents, agent.type);
        // A name of the user's own that reads as the main agent is none.
        agent.agentType = known === "main" ? null : known;
        agent.shownParent = agent.parent?.access === "open" ? agent.parent : null;
        const isStarted = agent.shownParent && agent.call?.step.type === "subagent";
        agent.order = isStarted ? agent.call.step.n : Number.MAX_SAFE_INTEGER;
        agent.startedBy = isStarted && whole(agent.shownParent.log) ? agent.call.step.n : null;
    }
    for (const [base, group] of groupBy([...shown].sort((a, b) => a.number - b.number), (a) => a.agentType ?? "custom agent"))
        group.forEach((agent, i) => agent.name = group.length > 1 ? `${base} ${i + 1}` : base);
    return ordered(main, shown);
}

// The call that started each agent, hidden ones too.
function spawnedBy(opened, agents, byKey) {
    const spawned = new Map();
    const byCall = groupBy(agents, (a) => a.toolUseId);
    for (const { log } of opened) {
        for (const [id, call] of log?.spawns ?? []) {
            for (const agent of byCall.get(id) ?? [])
                spawned.set(call, agent);
        }
        for (const call of log?.calls ?? []) {
            const agent = call.agentKey && byKey.get(call.agentKey);
            if (agent && agent.raw !== "main" && call.step.type === "subagent")
                spawned.set(call, agent);
        }
    }
    return spawned;
}

// Files are numbered by their first successful use: time, then agent, then step, then place in the call.
function numberFiles(rows, numbers) {
    const uses = [];
    for (const [i, agent] of rows.entries()) {
        const number = i === 0 ? 0 : agent.number;
        for (const step of whole(agent.log)?.ordered ?? []) {
            if (step.call?.outcome === "ok")
                step.call.files.forEach(({ hash }, place) => uses.push([step.time ?? Number.MAX_SAFE_INTEGER, number, step.n, place, hash]));
        }
    }
    uses.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
    numberAll(numbers, uses.map((use) => use[4]));
}

async function read(session, list, agents, names, revision, numbers, logs) {
    const main = { raw: "main", key: keyOf("main"), file: session.file, access: "open", parent: null, stopped: false,
        finished: false, model: null,
        log: await readLog(session.file, { isMain: true, isRecent: session.isRecent(session.file),
            contents: session.limits.contents, names, logs }) };
    const byKey = await subagents(session, main, agents, names, isAnyExcluded(session.limits), logs);
    const opened = [main, ...agents.filter((a) => a.access === "open")];
    Object.assign(main, { id: "main", name: "main", agentType: null, shownParent: null, startedBy: null });
    const rows = arrange(main, agents, names, numbers.agents);
    // From the end: an agent comes after the one that started it.
    const above = new Set();
    for (let i = rows.length - 1; i >= 0; i--) {
        const agent = rows[i];
        const isBelowRunning = i === 0 ? rows.some((a, j) => j > 0 && a.status === "running") : above.has(agent);
        agent.status = statusOf(agent, session, isBelowRunning);
        if (agent.shownParent && (isBelowRunning || agent.status === "running"))
            above.add(agent.shownParent);
    }
    const firsts = rows.map((a) => a.log?.first ?? null).filter((t) => t !== null);
    const startedAt = firsts.length > 0 ? firsts.reduce((a, b) => Math.min(a, b)) : null;
    const spawned = spawnedBy(opened, agents, byKey);
    for (const agent of rows) {
        if (whole(agent.log)) {
            agent.times = timesOf(agent, session, spawned);
            // On a copy: the log may be kept for the next build, whose times can be within the budget.
            agent.log = { ...agent.log, isOver: agent.times === null };
        }
    }
    for (const agent of rows) {
        if (agent.shownParent && !whole(agent.shownParent.log))
            agent.startedBy = null;
    }
    numberFiles(rows, numbers.files);
    const context = { startedAt, fileNumbers: numbers.files, spawned };
    const made = rows.map((agent) => digest(agent, context));

    // An agent that an opened log names, with no file here.
    const isMissing = opened.some((o) => [...o.log?.children.keys() ?? []].some((key) => !byKey.has(key)));
    const broken = sum(opened, (a) => a.log?.broken ?? 0);
    const notices = [...new Set([...session.limits.notices, ...list.notices, ...(isMissing ? [UNLOGGED_AGENTS] : []),
        ...(opened.some((a) => !whole(a.log)) ? [UNREAD_LOG] : []), ...(broken > 0 ? [brokenNotice(broken)] : [])])];

    const agentRows = rows.map((agent, i) => ({ id: agent.id, parentId: agent.shownParent?.id ?? null, depth: agent.depth,
        startedBy: agent.startedBy, name: agent.name, agentType: agent.agentType,
        model: agent.model ?? agent.log?.model ?? null, status: agent.status, ...made[i].row }));
    const head = () => ({ version: 2, factsOnly: true, revision,
        session: { id: UUID.test(session.id) ? session.id : "session",
            running: rows.some((a) => a.status === "running") } });
    const iso = startedAt === null ? null : new Date(startedAt).toISOString();
    const timed = agentRows.filter((r) => r.time !== null);
    const atWork = made.flatMap((m) => (m.segments ?? []).filter(isWork).map(spanOf));
    const forYou = made[0].forYou;
    const clock = covered([...atWork]);
    const overview = { ...head(), startedAt: iso,
        time: { work: sum(timed, (r) => r.time.work), clock,
            waitingForYou: covered([...forYou.map(spanOf), ...atWork]) - clock,
            unknown: sum(timed, (r) => r.time.unknown), about: timed.some((r) => r.time.about),
            missing: agentRows.some((r) => r.time === null || r.time.missing) },
        hidden: agents.length - (rows.length - 1),
        background: sum(made, (m) => (m.steps ?? [])
            .filter((s) => s.background && s.tool !== "Agent" && s.tool !== "Task").length),
        agents: agentRows, notices };
    const flame = { ...head(), startedAt: iso, agents: rows.map((a, i) => ({ id: a.id, segments: made[i].segments })),
        waitingForYou: forYou, notices: [...notices] };
    const traces = rows.map((a, i) => ({ ...head(), agent: a.id, steps: made[i].steps, requests: made[i].requests,
        notices: [...notices] }));
    return { overview, flame, traces };
}

// Gone, not merely unreadable: a log that can't be read for another reason keeps what was read from it.
function isDeleted(file) {
    try {
        fs.lstatSync(file);
        return false;
    }
    catch (err) {
        return err.code === "ENOENT";
    }
}

async function snapshot(mainFile, projectsRoot, options) {
    const session = await open(mainFile, projectsRoot, options);
    const namesOf = (limits) => loadNames({ configRoot: session.root, projects: projectsOf(session.folders[0]), limits });
    const names = namesOf(session.limits);
    const list = agentFiles(session.file);
    const watch = watchList(session, list, options);
    const { held, have } = options;
    // Taken before anything of an agent is read, so that a change during the read shows in the next revision.
    const stamps = held !== undefined || have !== undefined ? stampsOf(session, list, watch) : null;
    const agents = await describe(session, list.found);
    // What stillAllowed needs of an agent, taken now: the agents get their logs later, and those are not kept.
    const known = agents.map(({ key, raw, file, run, type, toolUseId, metaParent, isDeep, stamp }) => (
        { key, raw, file, run, type, toolUseId, metaParent, isDeep, stamp }));
    const policy = policyOf(session.limits, session.file, known, names);
    // Asked again before an answer: the same limits, folders, types and names as when this was built.
    const again = () => {
        if (isDeleted(session.file))
            return "no-log";
        const limits = session.limitsNow(linkScan(projectsRoot));
        if (limits.isExcluded(session.folders))
            return "excluded";
        if (!limits.mayOpenLog(session.file))
            return refusal(limits);
        const placed = known.map((agent) => placedNow(limits, agent));
        return policyOf(limits, session.file, placed, namesOf(limits)) === policy ? "same" : "changed";
    };
    const keep = (parts) => {
        const kept = { revision: parts.revision, overview: parts.overview, flame: parts.flame, traces: parts.traces, names,
            policy, watch, ticking: parts.ticking ?? isTicking(parts.flame) };
        KEPT.set(kept, again);
        return kept;
    };
    if (have !== undefined && have === revisionOf(stamps, policy, null)) {
        const same = { revision: have, same: true };
        KEPT.set(same, again);
        return same;
    }
    const parts = have === undefined && held ? fromHeld(held, policy, names) : null;
    if (parts)
        return keep(parts);
    // Committed only once the whole snapshot is good.
    const numbers = { agents: new Map(options.numbers?.agents), files: new Map(options.numbers?.files) };
    // Only the logs of this build are kept, so what was kept of one that is gone or may not be opened any more goes.
    const logs = options.numbers && { before: options.numbers.logs, now: new Map() };
    const made = await read(session, list, agents, names, options.revision ?? 1, numbers, logs);
    if (await session.hasNewFolder())
        throw new FactsError("changed");
    if (options.revision === undefined && stamps) {
        const bucket = isTicking(made.flame) ? Math.floor(session.now / 10000) : null;
        const revision = revisionOf(stamps, policy, bucket);
        for (const part of [made.overview, made.flame, ...made.traces])
            part.revision = revision;
    }
    for (const part of [made.overview, made.flame, ...made.traces])
        checkFacts(part, names);
    for (const kind of ["agents", "files"]) {
        for (const [key, n] of options.numbers ? numbers[kind] : [])
            options.numbers[kind].set(key, n);
    }
    if (logs)
        options.numbers.logs = logs.now;
    return keep({ revision: made.overview.revision, ...made });
}

// One read of every log that may be read: the overview, the flame and one trace for each agent. With numbers, a log
// that was read before and has not changed is not read again.
// Unexpected errors can quote a path or log text, so only fixed words leave.
async function buildSnapshot(mainFile, projectsRoot, options = {}) {
    try {
        return await snapshot(mainFile, projectsRoot, options);
    }
    catch (err) {
        throw err instanceof FactsError ? err : new FactsError("failed");
    }
}

const buildFacts = async (...args) => (await buildSnapshot(...args)).overview;

async function buildFactsTrace(mainFile, projectsRoot, options = {}) {
    const { traces } = await buildSnapshot(mainFile, projectsRoot, options);
    const trace = traces.find((t) => t.agent === (options.agent ?? "main"));
    if (!trace)
        throw new FactsError("no-agent");
    return trace;
}

// "same", "changed", or the reason why nothing may be shown any more. No log is read.
function stillAllowed(kept) {
    try {
        return KEPT.get(kept)?.() ?? "changed";
    }
    catch (err) {
        return err instanceof FactsError ? err.reason : "failed";
    }
}

// What a running server keeps, so that an agent and a file keep their number when others are added. Also the facts of
// each log it read, so that a log that didn't change is not read again: they go when the numbers go.
const newNumbers = () => ({ agents: new Map(), files: new Map(), logs: new Map() });

module.exports = { buildSnapshot, buildFacts, buildFactsTrace, stillAllowed, newNumbers,
    checkFacts, FactsError };
