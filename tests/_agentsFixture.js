"use strict";
// A synthetic session with subagents. Nothing here comes from a real log.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const f = require("./_traceFixture.js");
const { COPIES, LINES, excludedRows, openerRows, ghostRows, notice, SHORT } = require("./_agentsCopies.js");
const { plantedSecrets } = require("./_secrets.js");
const { blocksOf, hashMessage } = require("../dist/trace/requests.js");

const CWD = "/work/proj";
const WORKTREE = `${CWD}/.claude/worktrees/b-fix`;
const MODEL = "claude-sonnet-4-5";
const SHARED_FILE = "src/limit.js";
// Only the denied-line rule can catch this one: no pattern marks it.
const ENV = { value: "plum-otter" + "-harbor-seven", line: "" };
ENV.line = `INTERNAL_PHRASE=${ENV.value}`;
// No pattern knows this one: only the rule that denies the file can hide it.
ENV.note = "# ask the heron keeper before the lighthouse audit";
// Background tasks of main that are not agents. visible: what the contract says while an exclusion is active.
const BACKGROUND = [
    { taskId: "b7f3k2m9q", toolUseId: "toolu_01" + "BackgroundBashCall0001", marker: "zz-bg-with-call-zz", visible: true },
    { taskId: "b4d8n1x6w", toolUseId: null, marker: "zz-bg-no-call-zz", visible: false },
];

// A tag in a tool's description is not a notice.
const TOOL_DOC = "zz-tool-doc-zz";

const hex = (name, length) => crypto.createHash("sha256").update(name).digest("hex").slice(0, length);
const agentId = (name) => `a${hex(name, 16)}`;
const callId = (name) => `toolu_01${hex(name, 22)}`;
const at = (second) => new Date(Date.UTC(2026, 0, 1, 1, 0, second)).toISOString();

// Rows as a subagent log holds them: message rows are marked as a side chain, request records only carry the ID.
const sidechain = (rows, id, start, cwd) => rows.map((row, i) => row.type.startsWith("api-request")
    ? { ...row, agentId: id, ...(row.timestamp && { timestamp: at(start + i) }) }
    : { ...row, agentId: id, isSidechain: true, cwd, timestamp: at(start + i) });

const say = (name, input, id) => f.assistant([f.toolUse(id, name, input)]);
const ok = (stdout) => ({ toolUseResult: { stdout, stderr: "", interrupted: false, isImage: false } });
const bash = (id, command, out) => [say("Bash", { command }, id), f.toolResult(id, out, ok(out))];
const bashFails = (id, command, out) => [say("Bash", { command }, id),
    f.toolResult(id, `Exit code 1\n${out}`, { isError: true, toolUseResult: `Error: Exit code 1\n${out}` })];
const edit = (id, file) => [say("Edit", { file_path: file, old_string: "limit = 0", new_string: "limit = 60" }, id),
    f.toolResult(id, `The file ${file} has been updated.`, { toolUseResult: { filePath: file, userModified: false } })];
const handback = (name, message) => {
    const id = callId(`${name} handback`);
    return [say("SubagentHandback", { message }, id),
        f.toolResult(id, "Report delivered.", { toolUseResult: { success: true, message: "Report delivered." } })];
};

// finished and stoppedByUser are left out when they don't apply, never false.
const metaOf = (fields) => ({ agentType: "general-purpose", isBuiltIn: true, launchedOnNamedModel: false,
    description: "", toolUseId: "", spawnDepth: 1, requestShape: "default", requestNonInteractive: false,
    model: MODEL, pickedEffortModel: MODEL, finished: true, ...fields });

// Real requests mostly span several rows, which share the request's ID and its usage.
const thinking = { type: "thinking", thinking: "", signature: "sig" };
const BEFORE = [[thinking], [thinking, f.text("Checking.")], [], [thinking, f.text("Checking."), thinking]];

// Gives every reply its request and model, and every request its api-request row, ahead of the reply. A request keeps
// what the one before it had and adds the last reply and the user rows since; the log's own rows prove those hashes,
// so they need no blob. totals: each request counted once.
function asRequests(rows, seed) {
    const totals = { requests: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, context: null };
    const querySource = seed === "main" ? "repl_main_thread" : "agent";
    let length = 0;
    let reply = null;
    let users = [];
    const added = () => {
        const tail = reply ? [hashMessage("assistant", reply)] : [];
        // One user message is at most 8 rows.
        for (let i = 0; i < users.length; i += 8)
            tail.push(hashMessage("user", users.slice(i, i + 8).flatMap((r) => blocksOf(r.message.content))));
        return tail;
    };
    // Real request rows have no uuid or cwd.
    const bare = ({ uuid: _uuid, cwd: _cwd, ...row }) => {
        const kept = { ...row, keep: length };
        length += kept.tail.length;
        return kept;
    };
    const out = rows.flatMap((row) => {
        if (row.type === "api-request")
            return [bare(row)];
        if (row.type === "user")
            users.push(row);
        if (row.type !== "assistant")
            return [row];
        const k = totals.requests;
        const [input, cacheRead, cacheWrite, output] = [10 + k, 900 + 100 * k, 40, 60 + k];
        const message = { id: `msg_01${hex(`${seed} ${k}`, 22)}`, model: MODEL, usage: { input_tokens: input,
            cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, output_tokens: output } };
        totals.requests += 1;
        totals.tokens.input += input;
        totals.tokens.cacheRead += cacheRead;
        totals.tokens.cacheWrite += cacheWrite;
        totals.tokens.output += output;
        totals.context = { totalTokens: input + cacheRead + cacheWrite };
        // requestRef names the api-request row and groups a request; requestId is the API's own ID.
        const ids = { requestId: `req_011${hex(`${seed} request ${k}`, 20)}`,
            requestRef: row.requestRef ?? `ref_${hex(`${seed} ref ${k}`, 20)}` };
        // A reply that already names a request has its row.
        const request = row.requestRef ? [] : [bare(f.request(ids.requestRef, added(), { querySource }))];
        const replied = [...BEFORE[k % 4].map((block) => f.assistant([block])), row]
            .map((r) => ({ ...r, ...ids, message: { ...r.message, ...message } }));
        reply = replied.flatMap((r) => r.message.content);
        users = [];
        return [...request, ...replied];
    });
    return { rows: out, totals };
}

const compacted = () => [{ ...f.summaryBoundary(180000, 22000), content: "Conversation compacted", level: "info" },
    f.user("This session is being continued. Summary of earlier work.",
        { isCompactSummary: true, isVisibleInTranscriptOnly: true })];

// A log that changed just now, so its agent reads as "running".
const makeRecent = (file) => fs.utimesSync(file, new Date(), new Date());

// meta: null writes no meta file.
function writeAgent(dir, id, rows, meta) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `agent-${id}.jsonl`);
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const metaFile = meta ? path.join(dir, `agent-${id}.meta.json`) : null;
    if (meta)
        fs.writeFileSync(metaFile, JSON.stringify(meta));
    return { file, metaFile };
}

// Which agent holds each planted secret in its own setting, and which other one repeats it bare in its report.
function spread() {
    const holders = ["a", "b", "nested"];
    return plantedSecrets().map((s, i) => ({ ...s, settingIn: holders[i % 3], proseIn: holders[(i + 1) % 3] }));
}

const AGENTS = {
    a: { type: "general-purpose", description: "Add the rate limiter" },
    b: { type: "general-purpose", description: "Fix the limiter tests" },
    nested: { type: "Explore", description: "Find the config loader" },
    noMeta: { type: "general-purpose", description: "Summarize the readme" },
    excluded: { type: "security-reviewer", description: LINES.description },
    // Excluded by type, started by b: its text is copied into b's log.
    inner: { type: "security-reviewer", description: LINES.description },
    // Excluded only because an excluded agent started it.
    child: { type: "general-purpose", description: "List the crossing handlers" },
    cut: { type: "general-purpose", description: "Write the changelog" },
    stale: { type: "doc-updater", description: "Check the docs links" },
    // Its parent can't be found: started at depth 2 by a call that no log holds.
    orphan: { type: "general-purpose", description: "Tidy the examples" },
};
for (const [key, agent] of Object.entries(AGENTS)) {
    agent.id = agentId(key);
    agent.toolUseId = callId(key);
    agent.prompt = agent.description === LINES.description ? LINES.prompt : `Task: ${agent.description}.`;
}

// Main started this one too, but it left no log.
const GHOST = { id: agentId("ghost"), toolUseId: callId("ghost") };

// What main or another agent sends a to resume it.
const LATER = ["Also document the limit.", "Put it under docs/ and report again."];
// b's log starts with a forwarded note that is not its prompt.
const FORWARDED = "Earlier note: keep the limiter window at one minute.";

// The Agent call, the report as it comes back, and nothing else.
function spawn(agent, report) {
    const input = { subagent_type: agent.type, description: agent.description, prompt: agent.prompt };
    return [{ ...say("Agent", input, agent.toolUseId), wireToolInputs: { [agent.toolUseId]: input } },
        f.toolResult(agent.toolUseId, [f.text(report)], { toolUseResult: { status: "completed", agentId: agent.id,
            prompt: agent.prompt, content: [f.text(report)] } })];
}

function agentLogs(secrets) {
    const { a, b, nested, noMeta, excluded, inner, child, cut, stale, orphan } = AGENTS;
    const settings = (key) => secrets.filter((s) => s.settingIn === key)
        .flatMap((s) => bash(callId(`${key} ${s.type}`), `cat config/${s.type}.conf`, s.text));
    const prose = (key) => secrets.filter((s) => s.proseIn === key)
        .map((s) => `Along the way I saw that the value ${s.value} is still in use.`).join("\n");
    const inName = secrets.find((s) => /^[\w.-]{8,100}$/.test(s.value));
    if (!inName)
        throw new Error("no planted secret can be a file name");
    const notes = `${CWD}/notes/${inName.value}.md`;
    const open = (agent) => {
        const sent = f.blob("user", [f.text(agent.prompt)]);
        return [f.attachment({ type: "prompt_snapshot", systemPrompt: ["You are a subagent."],
            contextRendering: "default", echoWireToolInputs: false, reminderFold: false }),
        f.shape("shape1", ["You are a subagent."], [{ name: "Bash" }, { name: "Edit" }]), sent.row,
            f.user(agent.prompt), f.request(`req_${hex(agent.id, 20)}`, [sent.hash], { querySource: "agent" })];
    };

    const inDotEnv = secrets.find((s) => s !== inName && !s.value.includes("\n"));
    const dotEnv = [ENV.line, ENV.note, `DB_PASSWORD=${inDotEnv.value}`];
    const buildReport = `The build succeeds.\nThe loader reads ${CWD}/.env, which holds:\n${dotEnv.join("\n")}\n${prose("nested")}`;
    const reports = {
        a: `Added the limiter and documented it. All tests pass.\n${prose("a")}`,
        b: `Fixed the limiter tests. All tests pass.\n${prose("b")}`,
        nested: buildReport,
        noMeta: "The readme describes a rate limiter service.",
        excluded: LINES.report,
        inner: LINES.report,
        child: "The crossing has two handlers.",
        cut: "Stopped halfway through the changelog.",
        stale: "All links resolve.",
        orphan: "The examples are tidy.",
    };

    const id = (key, n) => callId(`${key} ${n}`);
    const logs = {
        a: [...open(a),
            say("Read", { file_path: `${CWD}/${SHARED_FILE}` }, id("a", "read")), f.toolResult(id("a", "read"), "1\tlimit = 0"),
            ...spawn(nested, buildReport),
            ...edit(id("a", "edit"), `${CWD}/${SHARED_FILE}`),
            ...bashFails(id("a", "test1"), "npm test", "1 failing"),
            ...edit(id("a", "edit2"), `${CWD}/${SHARED_FILE}`),
            ...bash(id("a", "test2"), "npm test", "12 passing"),
            ...bash(id("a", "commit"), "git commit -am \"feat: rate limit\"", "[main 4f9c2ab] feat: rate limit"),
            say("Write", { file_path: notes, content: "notes" }, id("a", "notes")),
            f.toolResult(id("a", "notes"), `File created successfully at: ${notes}`),
            ...settings("a"),
            ...handback("a", "Added the limiter. All tests pass."),
            // Resumed: more input, a second prompt and a second report.
            ...LATER.map((line) => f.user(line, { isMeta: true, origin: { kind: "coordinator" } })),
            ...edit(id("a", "docs"), `${CWD}/docs/limits.md`),
            ...handback("a again", reports.a)],
        // Starts with a queued_command row, as many real subagent logs do.
        b: [f.attachment({ type: "queued_command", prompt: FORWARDED, isMeta: true, origin: { kind: "unclassified" },
            forwardedIntent: { lineage: "fork", source: "session" }, reminderId: "r1", source_uuid: "s1",
            timestamp: at(20) }), ...open(b),
            say("Read", { file_path: `${WORKTREE}/missing.js` }, id("b", "read")),
            f.toolResult(id("b", "read"), "<tool_use_error>File does not exist.</tool_use_error>",
                { isError: true, toolUseResult: "Error: File does not exist." }),
            say("Bash", { command: "rm -rf build" }, id("b", "rm")),
            f.toolResult(id("b", "rm"), "Permission to use Bash has been denied.",
                { isError: true, toolDenialKind: "permission-rule", toolUseResult: "Error: Permission to use Bash has been denied." }),
            ...edit(id("b", "edit"), `${WORKTREE}/${SHARED_FILE}`),
            ...bash(id("b", "commit"), "git commit -qam \"test: limiter\"", ""),
            ...bash(id("b", "lint"), "npm run lint", "no problems"),
            ...bashFails(id("b", "test"), "npm test", "2 failing"),
            ...openerRows({ ...inner, send: callId("b send") }),
            ...compacted(),
            ...settings("b"),
            ...handback("b", reports.b)],
        nested: [...open(nested),
            say("Read", { file_path: `${CWD}/.env` }, id("nested", "env")),
            f.toolResult(id("nested", "env"), dotEnv.map((line, i) => `${i + 1}\t${line}`).join("\n")),
            ...settings("nested"),
            ...handback("nested", reports.nested)],
        noMeta: [...open(noMeta),
            say("Read", { file_path: `${CWD}/README.md` }, id("noMeta", "read")),
            f.toolResult(id("noMeta", "read"), "1\t# Rate limiter service"),
            ...handback("noMeta", reports.noMeta)],
        excluded: [...open(excluded),
            say("Grep", { pattern: "lantern", path: `${CWD}/src` }, id("excluded", "grep")),
            f.toolResult(id("excluded", "grep"), "src/zebra.js"),
            ...spawn(child, reports.child),
            ...handback("excluded", reports.excluded)],
        inner: [...open(inner), ...handback("inner", reports.inner)],
        child: [...open(child), ...handback("child", reports.child)],
        // Stopped by the user: no handback, the last reply is all there is.
        cut: [...open(cut), ...bash(id("cut", "log"), "git log --oneline", "4f9c2ab feat: rate limit"),
            f.assistant([f.text(reports.cut)])],
        stale: [...open(stale), ...handback("stale", reports.stale)],
        orphan: [...open(orphan), ...handback("orphan", reports.orphan)],
    };
    return { logs, reports, inName: { value: inName.value, path: notes, agent: "a" },
        dotEnvSecret: { type: inDotEnv.type, value: inDotEnv.value } };
}

function mainRows(reports) {
    const { a, b, noMeta, excluded, cut, stale } = AGENTS;
    const summary = (agent) => `Agent "${agent.description}" finished`;
    const note = (key, agent) => notice({ taskId: agent.id, toolUseId: agent.toolUseId, summary: summary(agent), result: reports[key] });
    // Main starts its agents in the background: the result only says so, the report follows as a notification.
    const launch = (agent) => {
        const input = { subagent_type: agent.type, description: agent.description, prompt: agent.prompt };
        return [{ ...say("Agent", input, agent.toolUseId), wireToolInputs: { [agent.toolUseId]: input } },
            f.toolResult(agent.toolUseId, [f.text(`Agent started in the background. agentId: ${agent.id}`)], {
                toolUseResult: { isAsync: true, status: "async_launched", agentId: agent.id, description: agent.description,
                    prompt: agent.prompt, resolvedModel: MODEL } })];
    };
    const [run, lone] = BACKGROUND;
    const [spawned, ...copies] = excludedRows({ ...excluded, send: callId("send"), failed: callId("send failed") });
    return [[
        f.shape("shape1", ["You are a coding agent."],
            [{ name: "Agent", description: `Sends a <task-notification> when done. ${TOOL_DOC}` }, { name: "Bash" }]),
        f.prompt("Add rate limiting to the API."),
        say("Bash", { command: "npm run watch", run_in_background: true }, run.toolUseId),
        f.toolResult(run.toolUseId, `Command running in background with ID: ${run.taskId}`,
            { toolUseResult: { stdout: "", stderr: "", interrupted: false, isImage: false, backgroundTaskId: run.taskId } }),
        ...launch(a), ...launch(b), ...launch(noMeta), ...launch(cut), ...launch(stale), spawned,
    ], [
        ...copies,
        ...ghostRows(GHOST),
        f.attachment({ type: "queued_command", commandMode: "task-notification", prompt: note("a", a) }),
        f.user(note("b", b), { promptSource: "system", origin: { kind: "task-notification", producer: "agent" } }),
        { type: "queue-operation", operation: "enqueue", content: note("noMeta", noMeta) },
        f.user(notice({ taskId: run.taskId, toolUseId: run.toolUseId, summary: `Background command ${run.marker}` }),
            { promptSource: "system" }),
        f.user(notice({ taskId: lone.taskId, status: undefined, summary: `Monitor event ${lone.marker}` }).replace(
            "<status>completed</status>\n", ""), { promptSource: "system" }),
        f.user(notice({ taskId: cut.id, toolUseId: cut.toolUseId, status: "killed", summary: summary(cut) }),
            { promptSource: "system", origin: { kind: "task-notification", producer: "agent" } }),
        ...compacted(),
        f.assistant([f.text("The limiter is in place.")]),
    ]];
}

function writeAgentsSession(projectsRoot) {
    const secrets = spread();
    const { logs, reports, inName, dotEnvSecret } = agentLogs(secrets);
    // Main's clock: what it does first, then what comes back once the agents are done.
    const [before, after] = mainRows(reports);
    const main = asRequests([...before, ...after], "main");
    const split = main.rows.indexOf(after[0]);
    const mainFile = f.writeSession(projectsRoot, main.rows.map((r, i) => r.timestamp
        ? { ...r, timestamp: at(i < split ? i : 600 + i) } : r));
    const dir = path.join(mainFile.slice(0, -".jsonl".length), "subagents");
    const { a, b, nested, noMeta, excluded, inner, child, cut, stale, orphan } = AGENTS;
    const metas = {
        a: metaOf({ description: a.description, toolUseId: a.toolUseId }),
        b: metaOf({ description: b.description, toolUseId: b.toolUseId, spawnedWithWorktree: true,
            worktreePath: WORKTREE, worktreeBranch: "b-fix" }),
        nested: metaOf({ agentType: nested.type, description: nested.description, toolUseId: nested.toolUseId,
            spawnDepth: 2, parentAgentId: a.id }),
        noMeta: null,
        excluded: metaOf({ agentType: excluded.type, isBuiltIn: false, description: excluded.description,
            toolUseId: excluded.toolUseId }),
        inner: metaOf({ agentType: inner.type, isBuiltIn: false, description: inner.description,
            toolUseId: inner.toolUseId, spawnDepth: 2, parentAgentId: b.id }),
        child: metaOf({ description: child.description, toolUseId: child.toolUseId, spawnDepth: 2,
            parentAgentId: excluded.id }),
        cut: metaOf({ description: cut.description, toolUseId: cut.toolUseId, stoppedByUser: true }),
        stale: metaOf({ agentType: stale.type, description: stale.description, toolUseId: stale.toolUseId,
            finished: undefined }),
        orphan: metaOf({ description: orphan.description, toolUseId: orphan.toolUseId, spawnDepth: 2 }),
    };
    // Start second of each log: a, b and nested run at the same time.
    const starts = { a: 10, b: 20, nested: 14, noMeta: 120, excluded: 140, inner: 60, child: 160, cut: 200, stale: 240, orphan: 260 };
    const agents = {};
    for (const [key, agent] of Object.entries(AGENTS)) {
        // The first reply answers the log's request, so its records are used.
        logs[key].find((r) => r.type === "assistant").requestRef = logs[key].find((r) => r.type === "api-request").id;
        const { rows, totals } = asRequests(logs[key], key);
        const marked = sidechain(rows, agent.id, starts[key], key === "b" ? WORKTREE : CWD);
        agents[key] = { ...agent, report: reports[key], totals, ...writeAgent(dir, agent.id, marked, metas[key]) };
    }
    agents.a.laterPrompts = LATER;
    agents.main = { id: "main", file: mainFile, totals: main.totals };
    // Old logs: without a finished or stopped mark, an agent is "unknown", not "running".
    const old = new Date(Date.UTC(2026, 0, 1, 2));
    for (const { file } of Object.values(agents))
        fs.utimesSync(file, old, old);

    // What discovery should find, as AgentRef without file, with no exclusion set. The agent without a meta
    // file is linked by the row of main's log that names its ID.
    const ref = (id, parentId, depth, type, description, toolUseId) => ({ id, parentId, depth, type, description,
        model: MODEL, toolUseId, status: "finished", linkLabel: "logged", access: "open" });
    const refs = [{ ...ref("main", null, 0, null, null, null), status: "unknown" },
        ref(a.id, "main", 1, a.type, a.description, a.toolUseId),
        ref(nested.id, a.id, 2, nested.type, nested.description, nested.toolUseId),
        ref(b.id, "main", 1, b.type, b.description, b.toolUseId),
        ref(inner.id, b.id, 2, inner.type, inner.description, inner.toolUseId),
        { ...ref(noMeta.id, "main", 1, null, null, noMeta.toolUseId), status: "unknown" },
        { ...ref(cut.id, "main", 1, cut.type, cut.description, cut.toolUseId), status: "stopped" },
        { ...ref(stale.id, "main", 1, stale.type, stale.description, stale.toolUseId), status: "unknown" },
        ref(excluded.id, "main", 1, excluded.type, excluded.description, excluded.toolUseId),
        ref(child.id, excluded.id, 2, child.type, child.description, child.toolUseId),
        // Without a known parent: after all the others.
        { ...ref(orphan.id, null, null, orphan.type, orphan.description, orphan.toolUseId), linkLabel: "unknown" }];

    const where = secrets.map((s) => ({ ...s, settingFile: agents[s.settingIn].file, proseFile: agents[s.proseIn].file }));
    return { projectsRoot, sessionId: f.SESSION_ID, project: path.dirname(mainFile), mainFile, subagentsDir: dir,
        agents, refs, secrets: where, fileNameSecret: inName, env: { ...ENV, secret: dotEnvSecret, agent: "nested" } };
}

module.exports = { writeAgentsSession, writeAgent, metaOf, sidechain, asRequests, agentId, callId, say, bash, edit, handback,
    makeRecent, GHOST, COPIES, LINES, SHORT, BACKGROUND, TOOL_DOC, ENV, SHARED_FILE, CWD,
    CLAIMS: { a: "supported", b: "contradicted", nested: "not found" } };
