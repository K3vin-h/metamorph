"use strict";
// Wave 0's own check: the multi-agent session through the real limits and the real filter.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { loadLimits } = require("../dist/trace/limits.js");
const { createFilter, output } = require("../dist/trace/safeText.js");
const { isDeniedPath, loadPrivacy } = require("../dist/trace/privacy.js");
const { plantedSecrets, leaks } = require("./_secrets.js");
const f = require("./_agentsFixture.js");

const top = fs.realpathSync(mkTemp("mm-filter-"));
const at = (...names) => path.join(top, ...names);
const s = f.writeAgentsSession(at("home/.claude/projects"));
process.on("exit", () => rmTemp(top));

const rowsOf = (file) => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const strings = (value) => typeof value === "string" ? [value]
    : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
const calls = (rows) => rows.filter((r) => r.type === "assistant").flatMap((r) => r.message.content)
    .filter((c) => c.type === "tool_use");

fs.mkdirSync(at("repo/.git/HEAD"), { recursive: true });
fs.mkdirSync(at("data"));
const load = () => loadLimits({ dataRoot: at("data"), pluginRoot: at("plugin"), folders: [at("repo")], sessionId: s.sessionId,
    root: at("home/.claude"), home: at("home"), managedDir: at("managed"), profileDirs: [] });

// What a view would do with every text of every open log, in the contract's order.
function show(limits) {
    // refs hold what discovery can know: an agent without a meta file has no type.
    // An agent started by an excluded one is excluded too, and so is one with an unknown parent while any is excluded.
    const excluding = s.refs.some((r) => r.id !== "main" && limits.excludesAgent(r));
    const out = (ref) => ref && ref.id !== "main" && (limits.excludesAgent(ref) || (excluding && ref.parentId === null)
        || out(s.refs.find((r) => r.id === ref.parentId)));
    const open = Object.entries(s.agents).filter(([, a]) => !out(s.refs.find((r) => r.id === a.id))
        && limits.mayOpenLog(a.file));
    const logs = open.map(([key, a]) => [key, rowsOf(a.file)]);
    const filter = createFilter();
    for (const [, rows] of logs) {
        rows.flatMap(strings).forEach(filter.learn);
        // A tool input as JSON too: only there does a key stand next to its value.
        calls(rows).forEach((c) => filter.learn(JSON.stringify(c.input)));
        const hidden = new Set(calls(rows).filter((c) => c.input.file_path && limits.withholds(c.input.file_path)).map((c) => c.id));
        const results = rows.filter((r) => r.type === "user" && Array.isArray(r.message.content)).flatMap((r) => r.message.content);
        results.filter((r) => hidden.has(r.tool_use_id)).flatMap((r) => strings(r.content)).forEach(filter.deny);
    }
    filter.seal();
    return { keys: open.map(([key]) => key), json: output(logs.map(([, rows]) => rows.flatMap(strings).map((t) => filter.text(t)))) };
}

test("no planted secret and no line of the denied .env leaves the filter", () => {
    const { keys, json } = show(load());
    assert.deepStrictEqual(keys.sort(), Object.keys(s.agents).sort());
    // The fixture must hold what is looked for, or this proves nothing.
    const written = Object.values(s.agents).map((a) => fs.readFileSync(a.file, "utf8")).join("\n");
    for (const { type, value: whole } of s.secrets) {
        // The host of a webhook is public; "slack.co" is also in the name of a file.
        const value = whole.replace(/^https?:\/\/[^/]+\//, "");
        assert.ok(leaks(written, value), `${type} is planted`);
        assert.ok(!leaks(json, value), type);
    }
    for (const line of [s.env.line, s.env.note])
        assert.ok(written.includes(line) && !json.includes(line), line);
    assert.ok(!leaks(json, s.env.secret.value) && !leaks(json, s.fileNameSecret.value));
});

test("ordinary text of the same session is still there", () => {
    const { json } = show(load());
    for (const text of ["Add rate limiting to the API.", "npm run watch", "rate limiter service"])
        assert.ok(json.includes(text), text);
});

test("with an agent excluded, its log and the logs of unknown type stay closed", () => {
    fs.writeFileSync(at("data/config.jsonc"), JSON.stringify({ trace: { exclude: { agents: ["security-reviewer"] } } }));
    assert.deepStrictEqual(show(load()).keys.sort(), ["a", "b", "cut", "main", "nested", "stale"]);
});

// ---- planted secrets

const textsOf = (file) => rowsOf(file).flatMap(strings);

test("each planted secret is in its setting in one log and bare in another agent's report", () => {
    assert.deepStrictEqual(s.secrets.map((x) => x.type), plantedSecrets().map((x) => x.type));
    for (const secret of s.secrets) {
        assert.notStrictEqual(secret.settingFile, secret.proseFile, secret.type);
        assert.ok(textsOf(secret.settingFile).includes(secret.text), `${secret.type}: setting`);
        const report = s.agents[secret.proseIn].report;
        assert.ok(report.includes(`the value ${secret.value} is`), `${secret.type}: prose`);
        assert.ok(textsOf(secret.proseFile).includes(report));
    }
});

test("one secret is in a file name, and a denied .env line is quoted in a report", () => {
    const name = s.fileNameSecret;
    assert.ok(path.basename(name.path).includes(name.value));
    assert.ok(textsOf(s.agents[name.agent].file).includes(name.path));
    const privacy = loadPrivacy(path.join(top, "none"), path.join(__dirname, ".."), path.join(top, "claude"));
    assert.ok(isDeniedPath(`${f.CWD}/.env`, privacy));
    const agent = s.agents[s.env.agent];
    const read = textsOf(agent.file).find((v) => v.startsWith(`1\t${s.env.line}`));
    assert.ok(read.includes(s.env.secret.value));
    assert.ok(agent.report.includes(s.env.line) && agent.report.includes(`DB_PASSWORD=${s.env.secret.value}`));
    // Nothing planted sits in a log that an exclusion keeps closed.
    for (const key of ["noMeta", "excluded", "inner", "child"]) {
        const text = fs.readFileSync(s.agents[key].file, "utf8");
        assert.ok(![s.env.value, ...s.secrets.map((x) => x.value)].some((v) => text.includes(v)), key);
    }
});

// ---- the copy places

test("every row of the spec's table has a place", () => {
    const table = [
        "assistant message.content[].input.prompt", "assistant message.content[].input.description",
        "assistant message.content[].input.message", "assistant message.content[].input.content",
        "assistant message.content[].input.summary", "assistant wireToolInputs.",
        "user message.content[].content", "user toolUseResult.prompt", "user toolUseResult.content",
        "user toolUseResult.handbackReport", "user toolUseResult.description",
        "user message.content (task-notification)", "user message.content (agent-message)",
        "queue-operation content",
        "attachment:queued_command attachment.prompt", "attachment:queued_command rendered[]",
        "attachment:queued_command renderedInHumanTurn[]", "attachment:queued_command attachment.reportPointer",
        "attachment:critical_system_reminder attachment.content", "attachment:critical_system_reminder rendered[]",
        "attachment:hook_additional_context attachment.content", "attachment:hook_success attachment.stdout",
        "attachment:task_status", "attachment:prompt_snapshot attachment.systemPrompt",
        "api-request-blob message.content", "api-request-shape shape.",
        // The table of further fields.
        "user origin.body", "user origin.handbackReportText", "user origin.name", "user origin.failure.message",
        "user origin.failure.details", "attachment:queued_command attachment.origin.body",
        "attachment:queued_command attachment.origin.handbackReportText",
        "attachment:queued_command attachment.origin.name",
        "attachment:queued_command attachment.origin.failure.message",
        "attachment:queued_command attachment.origin.failure.details", "user reportPointer.note",
        "user toolUseResult.reportPointer.note", "user toolUseResult.adviceNotes[]", "user toolUseResult.message",
        "attachment:task_status attachment.description", "attachment:task_status attachment.deltaSummary",
        "call-started input.",
    ];
    for (const row of table)
        assert.ok(f.COPIES.some((c) => c.place.startsWith(row)), row);
});
