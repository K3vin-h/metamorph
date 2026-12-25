"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { loadLimits } = require("../dist/trace/limits.js");
const { readSession } = require("../dist/trace/readSession.js");
const { buildRequests } = require("../dist/trace/requests.js");
const f = require("./_agentsFixture.js");

const top = mkTemp("mm-agents-");
const s = f.writeAgentsSession(path.join(top, "projects"));
process.on("exit", () => rmTemp(top));
const rowsOf = (file) => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const subagents = () => Object.entries(s.agents).filter(([key]) => key !== "main");

// Every string of a row with its key path, in the form the places are written in.
function strings(value, at = "", out = []) {
    if (typeof value === "string")
        out.push([at, value]);
    else if (Array.isArray(value))
        value.forEach((v) => strings(v, `${at}[]`, out));
    else if (value && typeof value === "object") {
        for (const [key, v] of Object.entries(value))
            strings(v, at ? `${at}.${at === "wireToolInputs" ? "<id>" : key}` : key, out);
    }
    return out;
}
const ancestors = (key) => {
    const parent = s.refs.find((r) => r.id === s.agents[key].id).parentId;
    const up = Object.keys(s.agents).find((k) => s.agents[k].id === parent);
    return up && up !== "main" ? [up, ...ancestors(up)] : [];
};
const metaRead = (agent) => JSON.parse(fs.readFileSync(agent.metaFile, "utf8"));
const content = (row) => Array.isArray(row.message?.content) ? row.message.content : [];
const replies = (rows) => rows.filter((r) => r.type === "assistant");
const kindOf = (row) => row.type === "attachment" ? `attachment:${row.attachment.type}` : row.type;

test("every log parses and holds only known row types", async () => {
    for (const agent of Object.values(s.agents)) {
        const { rows, stats } = await readSession(agent.file);
        assert.strictEqual(stats.skipped, 0, agent.file);
        assert.deepStrictEqual(Object.keys(stats.unknownTypes), [], agent.file);
        assert.ok(rows.length > 0);
    }
});

test("subagent logs: side chain rows, the agent's ID, and a handback at the end", () => {
    for (const [key, agent] of subagents()) {
        assert.match(agent.id, /^a[0-9a-f]{16}$/);
        const rows = rowsOf(agent.file);
        for (const row of rows) {
            assert.strictEqual(row.agentId, agent.id, `${key} ${row.type}`);
            if (["user", "assistant", "attachment", "system"].includes(row.type))
                assert.strictEqual(row.isSidechain, true, `${key} ${row.type}`);
        }
        if (key === "cut") {
            assert.strictEqual(content(rows.at(-1))[0].text, agent.report);
            assert.doesNotMatch(JSON.stringify(rows), /SubagentHandback/);
            continue;
        }
        const [call] = rows.at(-2).message.content;
        assert.strictEqual(call.name, "SubagentHandback", key);
        assert.strictEqual(call.input.message, agent.report, key);
        assert.strictEqual(rows.at(-1).message.content[0].tool_use_id, call.id, key);
    }
});

test("meta files: real keys, one agent without, a nested one tied to its parent's log", () => {
    const real = new Set(["agentType", "isBuiltIn", "launchedOnNamedModel", "description", "toolUseId", "spawnDepth",
        "requestShape", "requestNonInteractive", "model", "pickedEffortModel", "finished", "stoppedByUser",
        "parentAgentId", "spawnedWithWorktree", "worktreePath", "worktreeBranch"]);
    const withMeta = subagents().filter(([, x]) => x.metaFile).map(([, x]) => x);
    const { a, b, nested, noMeta, excluded, main } = s.agents;
    assert.strictEqual(noMeta.metaFile, null);
    assert.strictEqual(fs.readdirSync(s.subagentsDir).filter((n) => n.endsWith(".meta.json")).length, withMeta.length);
    assert.strictEqual(withMeta.length, subagents().length - 1);
    for (const agent of withMeta) {
        const meta = metaRead(agent);
        assert.deepStrictEqual(Object.keys(meta).filter((k) => !real.has(k)), []);
        assert.strictEqual(meta.toolUseId, agent.toolUseId);
        const parent = agent === s.agents.orphan ? null : meta.parentAgentId ?? "main";
        assert.strictEqual(s.refs.find((r) => r.id === agent.id).parentId, parent);
    }
    const meta = JSON.parse(fs.readFileSync(nested.metaFile, "utf8"));
    assert.deepStrictEqual([meta.spawnDepth, meta.parentAgentId], [2, a.id]);
    const calls = (file) => rowsOf(file).filter((r) => r.type === "assistant").flatMap((r) => r.message.content)
        .filter((c) => c.name === "Agent").map((c) => c.id);
    assert.ok(calls(a.file).includes(nested.toolUseId));
    assert.ok(!calls(main.file).includes(nested.toolUseId));
    assert.strictEqual(a.type, b.type);
});

test("finished and stoppedByUser are true or absent: finished, stopped, and neither on an old log", () => {
    const pair = (key) => [metaRead(s.agents[key]).finished, metaRead(s.agents[key]).stoppedByUser];
    for (const [, agent] of subagents().filter(([, x]) => x.metaFile))
        assert.ok(metaRead(agent).finished !== false && metaRead(agent).stoppedByUser !== false, agent.file);
    assert.deepStrictEqual(pair("a"), [true, undefined]);
    assert.deepStrictEqual(pair("cut"), [true, true]);
    assert.deepStrictEqual(pair("stale"), [undefined, undefined]);
    for (const agent of Object.values(s.agents))
        assert.ok(Date.now() - fs.statSync(agent.file).mtimeMs > 24 * 3600 * 1000, agent.file);
    const status = (key) => s.refs.find((r) => r.id === s.agents[key].id).status;
    assert.deepStrictEqual(["a", "cut", "stale"].map(status), ["finished", "stopped", "unknown"]);
});

test("a log that starts with queued_command holds other text than the prompt", () => {
    const { b } = s.agents;
    const [first, ...rest] = rowsOf(b.file);
    assert.deepStrictEqual(Object.keys(first.attachment).sort(),
        ["forwardedIntent", "isMeta", "origin", "prompt", "reminderId", "source_uuid", "timestamp", "type"]);
    assert.strictEqual(first.attachment.type, "queued_command");
    const prompt = rest.find((r) => r.type === "user" && !r.isMeta);
    assert.strictEqual(prompt.message.content, b.prompt);
    assert.notStrictEqual(first.attachment.prompt, b.prompt);
    assert.ok(!first.attachment.prompt.includes(b.prompt) && !b.prompt.includes(first.attachment.prompt));
});

test("requests span several rows, and the totals count each once", () => {
    let spread = 0;
    let requests = 0;
    for (const [key, agent] of Object.entries(s.agents)) {
        const rows = replies(rowsOf(agent.file));
        const byId = new Map();
        for (const row of rows) {
            assert.ok(row.requestId && row.requestRef && row.requestId !== row.requestRef, key);
            byId.set(row.requestRef, [...byId.get(row.requestRef) ?? [], row]);
        }
        assert.strictEqual(new Set(rows.map((r) => r.requestId)).size, byId.size, key);
        for (const group of byId.values()) {
            assert.ok(group.length >= 1 && group.length <= 4);
            assert.strictEqual(new Set(group.map((r) => JSON.stringify([r.message.usage, r.message.id]))).size, 1);
        }
        const sum = (list, field) => list.reduce((n, r) => n + r.message.usage[field], 0);
        const once = [...byId.values()].map((g) => g[0]);
        const tokens = { input: sum(once, "input_tokens"), cacheRead: sum(once, "cache_read_input_tokens"),
            cacheWrite: sum(once, "cache_creation_input_tokens"), output: sum(once, "output_tokens") };
        const last = once.at(-1).message.usage;
        assert.deepStrictEqual(agent.totals, { requests: byId.size, tokens, context: { totalTokens: last.input_tokens
            + last.cache_read_input_tokens + last.cache_creation_input_tokens } }, key);
        assert.notStrictEqual(sum(rows, "output_tokens"), tokens.output, key);
        requests += byId.size;
        spread += [...byId.values()].filter((g) => g.length > 1).length;
    }
    assert.ok(spread > requests / 2);
});

test("a resumed agent: later isMeta input, a second prompt, a second handback", () => {
    const rows = rowsOf(s.agents.a.file);
    const hands = rows.flatMap(content).filter((c) => c.name === "SubagentHandback").map((c) => c.input.message);
    assert.strictEqual(hands.length, 2);
    assert.strictEqual(hands[1], s.agents.a.report);
    assert.notStrictEqual(hands[0], hands[1]);
    const later = rows.filter((r) => r.type === "user" && r.isMeta && typeof r.message.content === "string");
    assert.deepStrictEqual(later.map((r) => r.message.content), s.agents.a.laterPrompts);
    assert.strictEqual(later.length, 2);
    for (const row of later)
        assert.strictEqual(row.origin.kind, "coordinator");
    // Resumed: the new input arrives between the two handbacks.
    const [one, two] = rows.flatMap((r, i) => content(r).some((c) => c.name === "SubagentHandback") ? [i] : []);
    assert.ok(later.every((r) => rows.indexOf(r) > one && rows.indexOf(r) < two));
    assert.strictEqual(rows.find((r) => r.type === "user" && !r.isMeta).message.content, s.agents.a.prompt);
});

test("main and one agent log were compacted", () => {
    for (const key of ["main", "b"]) {
        const rows = rowsOf(s.agents[key].file);
        const at = rows.findIndex((r) => r.subtype === "compact_boundary");
        assert.ok(at > 0, key);
        assert.ok(rows[at + 1].isCompactSummary && rows[at + 1].isVisibleInTranscriptOnly, key);
        assert.strictEqual(typeof rows[at + 1].message.content, "string");
    }
});

test("every reply names its model, and every agent log has a prompt_snapshot", () => {
    for (const [key, agent] of Object.entries(s.agents)) {
        const rows = rowsOf(agent.file);
        assert.ok(replies(rows).every((r) => typeof r.message.model === "string"), key);
        assert.ok(rows.some((r) => r.attachment?.type === "prompt_snapshot"), key);
    }
});

test("api-request, call-started and task_status rows hold no field that real ones lack", () => {
    const inputs = ["command", "description", "content", "file_path", "args", "skill"];
    let started = 0;
    for (const agent of Object.values(s.agents)) {
        for (const row of rowsOf(agent.file)) {
            if (row.type === "api-request")
                assert.ok(!("uuid" in row) && !("cwd" in row), agent.file);
            if (row.type === "call-started") {
                started += 1;
                assert.deepStrictEqual(Object.keys(row.input).filter((k) => !inputs.includes(k)), []);
            }
            if (row.attachment?.type === "task_status")
                assert.ok(!("content" in row.attachment) && row.attachment.description);
        }
    }
    assert.ok(started > 0);
});

test("what the digests are tested with is there", () => {
    const { a, b, nested } = s.agents;
    const results = (file) => rowsOf(file).filter((r) => r.type === "user" && Array.isArray(r.message.content));
    const commands = (file) => {
        const all = rowsOf(file).filter((r) => r.type === "assistant").flatMap((r) => r.message.content);
        return all.filter((c) => c.name === "Bash").map((c) => ({ command: c.input.command,
            result: results(file).find((r) => r.message.content[0].tool_use_id === c.id) }));
    };
    const tests = (file) => commands(file).filter((c) => c.command === "npm test")
        .map((c) => !c.result.message.content[0].is_error);
    assert.deepStrictEqual(tests(a.file), [false, true]);
    assert.deepStrictEqual(tests(b.file), [false]);
    assert.match(b.report, /All tests pass/);
    assert.doesNotMatch(nested.report, /tests/);
    const commit = (file) => commands(file).find((c) => c.command.startsWith("git commit")).result.toolUseResult.stdout;
    assert.match(commit(a.file), /\b[0-9a-f]{7}\]/);
    assert.strictEqual(commit(b.file), "");
    assert.ok(results(b.file).some((r) => r.toolDenialKind === "permission-rule"));
    assert.ok(results(b.file).some((r) => !r.toolDenialKind && r.message.content[0].is_error));
    const edited = (file) => rowsOf(file).filter((r) => r.type === "assistant").flatMap((r) => r.message.content)
        .filter((c) => c.name === "Edit").map((c) => c.input.file_path);
    assert.ok(edited(a.file).includes(`${f.CWD}/${f.SHARED_FILE}`));
    assert.ok(edited(b.file).includes(`${f.CWD}/.claude/worktrees/b-fix/${f.SHARED_FILE}`));
});

test("the excluded and the unknown-type agent are the ones the real limits exclude", () => {
    const at = (name) => path.join(top, name);
    fs.mkdirSync(at("data"), { recursive: true });
    fs.writeFileSync(path.join(at("data"), "config.jsonc"), JSON.stringify({ trace: { exclude: { agents: ["security-reviewer"] } } }));
    const limits = loadLimits({ dataRoot: at("data"), pluginRoot: at("plugin"), folders: [at("data")], sessionId: s.sessionId,
        root: at("claude"), home: top, managedDir: at("managed"), profileDirs: [] });
    const byType = (key) => limits.excludesAgent({ id: s.agents[key].id,
        type: s.agents[key].metaFile ? s.agents[key].type : undefined });
    // Rule 4: by who started it, and with an unknown parent while any exclusion is active.
    const lost = (key) => s.refs.find((r) => r.id === s.agents[key].id).parentId === null;
    const excluded = subagents().map(([key]) => key).filter((key) => lost(key) || [key, ...ancestors(key)].some(byType));
    assert.deepStrictEqual(excluded, ["noMeta", "excluded", "inner", "child", "orphan"]);
    // The child is excluded only because of who started it, the orphan only because its parent is unknown.
    assert.ok(!byType("child") && !byType("orphan"));
});

test("an agent whose parent can't be found: no log names it, and its link is unknown", () => {
    const { orphan } = s.agents;
    const ref = s.refs.find((r) => r.id === orphan.id);
    assert.deepStrictEqual([ref.parentId, ref.depth, ref.linkLabel, ref.access], [null, null, "unknown", "open"]);
    assert.strictEqual(s.refs.at(-1), ref);
    const meta = metaRead(orphan);
    assert.deepStrictEqual([meta.spawnDepth, meta.parentAgentId], [2, undefined]);
    for (const [key, agent] of Object.entries(s.agents).filter(([key]) => key !== "orphan")) {
        const text = fs.readFileSync(agent.file, "utf8");
        assert.ok(!text.includes(orphan.id) && !text.includes(orphan.toolUseId), key);
    }
});

// ---- the copy rule
test("revivedAgentId is the only thing that names the agent in its row", () => {
    const { id, toolUseId } = s.agents.excluded;
    const rows = rowsOf(s.mainFile);
    const [row] = rows.filter((r) => r.toolUseResult?.revivedAgentId === id);
    assert.strictEqual(JSON.stringify(row).split(id).length, 2);
    const call = rows.flatMap(content).find((c) => c.id === row.message.content[0].tool_use_id);
    assert.ok(![id, toolUseId].some((name) => JSON.stringify(call).includes(name)));
});

test("a report under 8 characters: named once, then quoted as a whole line and inside one", () => {
    const { report, quotes } = f.SHORT;
    assert.ok(report.length < 8);
    const { id } = s.agents.excluded;
    const rows = rowsOf(s.mainFile);
    const results = rows.filter((r) => JSON.stringify(r).includes(`<result>${report}</result>`));
    assert.ok(results.length === 1 && JSON.stringify(results[0]).includes(id));
    assert.deepStrictEqual(quotes.map((q) => q.hidden), [true, false]);
    for (const { marker, hidden } of quotes) {
        const [row] = rows.filter((r) => JSON.stringify(r).includes(marker));
        assert.ok(!JSON.stringify(row).includes(id), marker);
        const lines = row.message.content[0].content.split("\n");
        assert.ok(lines.some((line) => line.includes(report)), marker);
        assert.strictEqual(lines.includes(report), hidden, marker);
    }
});

test("every place carries its marker, once, in the log and at the path it says", () => {
    for (const [key, agent] of Object.entries(s.agents)) {
        const found = new Map();
        for (const row of rowsOf(agent.file)) {
            for (const [at, value] of strings(row)) {
                for (const [marker] of value.matchAll(/zz-copy-\d+-zz/g))
                    found.set(marker, [...found.get(marker) ?? [], `${kindOf(row)} ${at}`]);
            }
        }
        const mine = f.COPIES.filter((c) => c.log === key);
        assert.deepStrictEqual([...found.keys()].sort(), mine.map((c) => c.marker).sort(), key);
        for (const { place, marker } of mine)
            assert.deepStrictEqual(found.get(marker), [place.replace(/ \(.*\)$/, "")], place);
    }
    assert.strictEqual(new Set(f.COPIES.map((c) => c.marker)).size, f.COPIES.length);
    assert.deepStrictEqual([...new Set(f.COPIES.map((c) => c.log))], ["main", "b"]);
});

test("an open agent's log holds the prompt, report and messages of an excluded one it started", () => {
    const { b, inner } = s.agents;
    assert.strictEqual(s.refs.find((r) => r.id === inner.id).parentId, b.id);
    const places = f.COPIES.filter((c) => c.log === "b");
    for (const kind of ["prompt", "report", "description"])
        assert.ok(places.some((c) => c.kind === kind), kind);
    for (const path of ["input.prompt (Agent)", "input.message (SendMessage)", "(agent-message)", "toolUseResult.content"])
        assert.ok(places.some((c) => c.place.includes(path)), path);
});

test("the contract's rule reaches every marker, the way the table says", () => {
    const logs = { main: rowsOf(s.mainFile), b: rowsOf(s.agents.b.file) };
    const all = [...logs.main, ...logs.b];
    const excluded = [s.agents.excluded, s.agents.inner];
    const known = subagents().flatMap(([, agent]) => [agent.id, agent.toolUseId]);
    const holds = (row, word) => JSON.stringify(row).includes(word);
    const namesKnown = (row) => strings(row).some(([at, value]) =>
        (/(^|\.)origin\.(from|senderTaskId)$/.test(at) && known.includes(value))
        || [...value.matchAll(/<(task-id|tool-use-id)>([^<]*)</g)].some((m) => known.includes(m[2])));
    const routesOf = (row) => [
        excluded.some((x) => holds(row, x.id)) && "id",
        excluded.some((x) => holds(row, x.toolUseId)) && "toolUseId",
        strings(row).some(([, v]) => /<task-notification>|<agent-message/.test(v)) && !namesKnown(row) && "notice",
        content(row).some((c) => c.input?.subagent_type === "security-reviewer" && !known.includes(c.id)) && "type",
    ].filter(Boolean);
    // Calls of a hidden row, and the excluded agents' own lines as they appear in rows reached by name.
    const named = all.filter((r) => excluded.some((x) => holds(r, x.id) || holds(r, x.toolUseId)) || routesOf(r).includes("type"));
    const hiddenCalls = replies(named).flatMap(content).map((c) => c.id).filter(Boolean);
    const hiddenLines = [f.LINES.prompt, f.LINES.description, f.LINES.report].filter((line) => named.some((r) => strings(r).some(([, v]) => v.includes(line))));
    assert.strictEqual(hiddenLines.length, 3);

    for (const { place, marker, by, log } of f.COPIES) {
        const row = logs[log].find((r) => strings(r).some(([, v]) => v.includes(marker)));
        const routes = routesOf(row);
        if (content(row).some((b) => hiddenCalls.includes(b.tool_use_id)))
            routes.push("call");
        if (strings(row).some(([, v]) => hiddenLines.some((line) => v.includes(line))))
            routes.push("line");
        assert.ok(routes.includes(by), `${log} ${place}: ${routes}`);
        // Places marked call or line must not be reachable by name, or the fixture does not test that route.
        if (by === "call" || by === "line" || by === "type")
            assert.deepStrictEqual(routes.filter((r) => r === "id" || r === "toolUseId" || r === "notice"), [], place);
    }
});

test("main started an agent that has no log, of an excluded type", () => {
    const { id, toolUseId } = f.GHOST;
    assert.ok(!subagents().some(([, a]) => a.id === id || a.toolUseId === toolUseId));
    assert.ok(!fs.readdirSync(s.subagentsDir).some((n) => n.includes(id)));
    const rows = rowsOf(s.mainFile);
    const [call] = rows.flatMap(content).filter((c) => c.id === toolUseId);
    assert.strictEqual(call.input.subagent_type, "security-reviewer");
    assert.ok(rows.some((r) => r.toolUseResult?.agentId === id));
    // Its texts are its own, so only the type and the call can hide them.
    const places = f.COPIES.filter((c) => c.place.includes("without a log"));
    assert.deepStrictEqual([...new Set(places.map((c) => `${c.kind} ${c.by}`))].sort(),
        ["ghostPrompt call", "ghostPrompt type", "ghostReport call"]);
});

test("a request uses every stored copy, so a view can be asked to show it", () => {
    let stored = 0;
    for (const [key, agent] of Object.entries(s.agents)) {
        const rows = rowsOf(agent.file);
        const { entries, list } = buildRequests(rows);
        const blobs = rows.filter((r) => r.type === "api-request-blob");
        const used = new Set(list.flatMap((q) => q.expand().hashes));
        for (const row of blobs)
            assert.ok(entries.has(row.hash) && used.has(row.hash), `${key} ${row.hash}`);
        stored += blobs.filter((r) => JSON.stringify(r).includes("zz-copy-")).length;
        const asked = replies(rows).map((r) => r.requestRef);
        assert.ok(list.every((q) => asked.includes(q.id)), key);
    }
    assert.strictEqual(stored, f.COPIES.filter((c) => c.place.startsWith("api-request-blob")).length);
});

test("every request has its own row before its reply, and its context can be rebuilt", () => {
    for (const [key, agent] of Object.entries(s.agents)) {
        const rows = rowsOf(agent.file);
        const { list, byId, entries } = buildRequests(rows);
        const refs = new Set(replies(rows).map((r) => r.requestRef));
        assert.strictEqual(list.length, refs.size, key);
        for (const ref of refs) {
            const request = byId.get(ref);
            assert.ok(request && request.index < rows.findIndex((r) => r.requestRef === ref), `${key} ${ref}`);
            // As in real logs, a request keeps what the one before it had and adds to it.
            assert.strictEqual(request.keep, request.prev?.length ?? 0, `${key} ${ref}`);
            const { hashes, missing } = request.expand();
            assert.ok(missing === 0 && hashes.every((h) => entries.has(h)), `${key} ${ref}`);
            const before = request.prev?.expand().hashes ?? [];
            assert.deepStrictEqual(hashes.slice(0, before.length), before, `${key} ${ref}`);
            assert.ok(hashes.length > before.length, `${key} ${ref} adds nothing`);
        }
    }
});

test("a later request adds the excluded agent's text to what it keeps", () => {
    const rows = rowsOf(s.mainFile);
    const { marker } = f.COPIES.find((c) => c.place.endsWith("(later request)"));
    const { hash } = rows.find((r) => r.type === "api-request-blob" && JSON.stringify(r).includes(marker));
    const request = buildRequests(rows).list.find((q) => q.tail.includes(hash));
    assert.ok(request.keep > 0 && request.prev.tail.length > 0);
});

test("main reports come back after the agents start", () => {
    const reported = rowsOf(s.mainFile).filter((r) => r.timestamp && JSON.stringify(r).includes("<result>"));
    const started = subagents().map(([, agent]) => rowsOf(agent.file).find((r) => r.timestamp).timestamp);
    assert.ok(reported.length && reported.every((r) => started.every((t) => r.timestamp > t)));
});

test("a tool description mentions the notice tag and names no agent", () => {
    const [row] = rowsOf(s.mainFile).filter((r) => JSON.stringify(r).includes(f.TOOL_DOC));
    assert.strictEqual(row.type, "api-request-shape");
    assert.match(row.shape.tools[0].description, /<task-notification>/);
    assert.ok(subagents().every(([, a]) => [a.id, a.toolUseId].every((id) => !JSON.stringify(row).includes(id))));
});

test("a background notice stays visible only when a Bash or Monitor call in the log explains it", () => {
    const rows = rowsOf(s.mainFile);
    const ids = subagents().flatMap(([, agent]) => [agent.id, agent.toolUseId]);
    const commands = rows.filter((r) => r.type === "assistant").flatMap((r) => r.message.content)
        .filter((c) => ["Bash", "Monitor"].includes(c.name)).map((c) => c.id);
    for (const { taskId, toolUseId, marker, visible } of f.BACKGROUND) {
        const text = JSON.stringify(rows.find((r) => JSON.stringify(r).includes(marker)));
        assert.ok(text.includes(taskId));
        assert.ok(!ids.includes(taskId) && !ids.includes(toolUseId));
        const [, named] = /<tool-use-id>([^<]*)</.exec(text) ?? [];
        assert.strictEqual(commands.includes(named), visible, marker);
    }
});
