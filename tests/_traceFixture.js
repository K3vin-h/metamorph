"use strict";
// Synthetic Claude Code session rows for the trace tests. Nothing here comes from a real log.
const fs = require("fs");
const path = require("path");
const { hashMessage } = require("../dist/trace/requests.js");

const SESSION_ID = "0a1b2c3d-0000-4000-8000-000000000001";
let counter = 0;

const meta = () => {
    counter += 1;
    return { uuid: `u${counter}`, sessionId: SESSION_ID, cwd: "/work/proj", version: "2.1.357",
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, counter)).toISOString() };
};
const text = (value) => ({ type: "text", text: value });
const toolUse = (id, name, input) => ({ type: "tool_use", id, name, input });
const toolResultBlock = (id, content, isError) => ({ type: "tool_result", tool_use_id: id, content,
    ...(isError ? { is_error: true } : {}) });
const user = (content, extra = {}) => ({ type: "user", ...meta(), message: { role: "user", content }, ...extra });
const prompt = (value) => user(value, { promptSource: "typed" });
const toolResult = (id, content, { isError, ...extra } = {}) => user([toolResultBlock(id, content, isError)], extra);
const assistant = (content, { requestRef, id, usage, ...extra } = {}) => ({ type: "assistant", ...meta(), requestRef,
    message: { role: "assistant", id: id ?? `msg${counter}`, content, usage }, ...extra });
const attachment = (value) => ({ type: "attachment", ...meta(), attachment: value });
const summaryBoundary = (preTokens, postTokens) => ({ type: "system", subtype: "compact_boundary", ...meta(),
    compactMetadata: { preTokens, postTokens } });

// A stored blob plus the hash a request uses to point at it.
function blob(role, content) {
    const hash = hashMessage(role, content);
    return { hash, row: { type: "api-request-blob", hash, message: { role, content } } };
}
const request = (id, tail, { keep = 0, querySource = "repl_main_thread", shapeHash = "shape1" } = {}) =>
    ({ type: "api-request", ...meta(), id, keep, tail, querySource, shapeHash });
const shape = (shapeHash, system, tools) =>
    ({ type: "api-request-shape", shapeHash, shape: { system: system.map(text), tools } });

function writeSession(projectsRoot, rows, id = SESSION_ID) {
    const dir = path.join(projectsRoot, "-work-proj");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(file, rows.map((r) => typeof r === "string" ? r : JSON.stringify(r)).join("\n") + "\n");
    return file;
}

// What followTrace() returns, for a trace that never changes.
const still = (trace) => ({ trace: () => trace, version: () => 1, poll: () => ({ version: 1, reason: null, running: false }) });

const RULE = "Always write the failing test before the code in this repository.";
const BODY = "Base directory for this skill: /skills/planner\n\nPlan carefully before editing anything.";

// Steps: 0 prompt, 1 Skill, 2 reply (tagged), 3 prompt, 4 summary, 5 reply, 6 prompt (nothing after it).
function skillSession() {
    const call = [toolUse("t1", "Skill", { skill: "planner" })];
    const after = [toolResultBlock("t1", "Launching skill: planner"), text(BODY)];
    const first = blob("user", [
        text(`<system-reminder>\nContents of /work/proj/CLAUDE.md (project instructions):\n\n${RULE}\n</system-reminder>`),
        text("go"),
    ]);
    const second = blob("assistant", call);
    const third = blob("user", after);
    const recap = "This session is being continued. Summary of earlier work.";
    const compacted = blob("user", [text(recap), text("next"), text("Words that nothing in the log explains.")]);
    return [
        attachment({ type: "skill_listing", content: "- planner: Plan things\n- kit:test: Test things", names: ["planner", "kit:test"] }),
        attachment({ type: "instructions", files: [{ path: "/work/proj/CLAUDE.md", content: RULE }] }),
        shape("shape1", ["You are a coding agent."], [{ name: "Read" }, { name: "Bash" }]),
        first.row,
        prompt("go"),
        request("r1", [first.hash]),
        assistant(call, { requestRef: "r1", usage: { input_tokens: 10, cache_read_input_tokens: 80,
            cache_creation_input_tokens: 10 } }),
        toolResult("t1", "Launching skill: planner"),
        user([text(BODY)], { isMeta: true, sourceToolUseID: "t1" }),
        second.row,
        third.row,
        request("r2", [second.hash, third.hash], { keep: 1 }),
        assistant([text("Planning now")], { requestRef: "r2", attributionSkill: "planner" }),
        prompt("next"),
        summaryBoundary(180000, 22000),
        user(recap, { isCompactSummary: true }),
        compacted.row,
        request("title", [compacted.hash], { querySource: "generate_session_title" }),
        request("r3", [compacted.hash]),
        assistant([text("After the summary")], { requestRef: "r3" }),
        prompt("bye"),
    ];
}

// Ten main requests, a large unused tool and a skill list: enough for the tools and skills findings.
function heavySession({ requests = 10, skills = 25, tools } = {}) {
    const names = Array.from({ length: skills }, (_, i) => `kit:skill${i}`);
    const content = names.map((n) => `- ${n}: Does one thing`).join("\n");
    const sent = blob("user", [text(content)]);
    const rows = [attachment({ type: "skill_listing", content, names }),
        shape("shape1", ["sys"], tools ?? [{ name: "Read" }, { name: "WebFetch", description: "x".repeat(3000) },
            { name: "mcp__db__query", description: "y".repeat(100) }, { name: "mcp__db__list" }]),
        sent.row];
    for (let i = 0; i < requests; i++) {
        const reply = assistant([text(`reply ${i}`)], { requestRef: `h${i}` });
        rows.push(request(`h${i}`, [sent.hash]), reply);
    }
    return rows;
}

// A made-up home with a repo, a data folder and a session, in a temp folder that is removed after run.
async function world(run) {
    const { mkTemp, rmTemp } = require("./_setup.js");
    const top = mkTemp("mm-facts-");
    const at = (...names) => path.join(top, ...names);
    for (const dir of ["home/.claude/projects/-repo", "repo/.git/HEAD", "repo/src", "data", "plugin", "managed"])
        fs.mkdirSync(at(dir), { recursive: true });
    const env = { HOME: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude"), CLAUDE_PLUGIN_DATA: at("data") };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    const facts = require("../dist/trace/facts.js");
    const w = {
        at, env,
        projects: at("home/.claude/projects"),
        options: { dataRoot: at("data"), pluginRoot: at("plugin"), env, home: at("home"), root: at("home/.claude"),
            managedDir: at("managed"), profileDirs: [], windowsDir: at("windows") },
        write(file, value) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
            return file;
        },
        log: (file, rows) => w.write(file, rows.map((r) => typeof r === "string" ? r : JSON.stringify(r)).join("\n") + "\n"),
        main: at("home/.claude/projects/-repo", `${SESSION_ID}.jsonl`),
        agent: (raw, ext = "jsonl") => at("home/.claude/projects/-repo", SESSION_ID, "subagents", `agent-${raw}.${ext}`),
        flow: (run, raw, ext = "jsonl") => at("home/.claude/projects/-repo", SESSION_ID, "subagents", "workflows", run,
            `agent-${raw}.${ext}`),
        config: (value) => w.write(at("data", "config.jsonc"), value),
        settings: (value) => w.write(at("home/.claude/settings.json"), value),
        snapshot: (more) => facts.buildSnapshot(w.main, w.projects, { ...w.options, ...more }),
        build: (more) => facts.buildFacts(w.main, w.projects, { ...w.options, ...more }),
        trace: (more) => facts.buildFactsTrace(w.main, w.projects, { ...w.options, ...more }),
    };
    try {
        return await run(w);
    }
    finally {
        for (const [key, value] of Object.entries(before)) {
            if (value === undefined)
                delete process.env[key];
            else
                process.env[key] = value;
        }
        rmTemp(top);
    }
}

module.exports = { world, still, heavySession, SESSION_ID, BODY, RULE, text, toolUse, toolResultBlock, user, prompt,
    toolResult, assistant, attachment, summaryBoundary, blob, request, shape, writeSession, skillSession };
