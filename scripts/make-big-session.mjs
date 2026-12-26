#!/usr/bin/env node
// Writes a 60-agent, about 40 MB session into the folder you name, for speed tests. Same rows on every run.
// A second argument multiplies the calls of every agent: 1.68 gives about 72 MB, 2.52 about 108 MB.
import { createRequire } from "node:module";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const f = require("../tests/_traceFixture.js");
const a = require("../tests/_agentsFixture.js");

const AGENTS = 60;
const FACTOR = Number(process.argv[3] ?? 1);
const AGENT_CALLS = Math.round(100 * FACTOR);
const MAIN_CALLS = Math.round(300 * FACTOR);
const OUTPUT_LINES = 52; // about 2.5 KB a result
const TYPES = ["general-purpose", "Explore", "code-reviewer", "test-runner"];

const folder = process.argv[2];
if (!folder || !(FACTOR > 0) || (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).length > 0))) {
    console.error("Usage: make-big-session.mjs <folder that is new or empty> [factor]");
    process.exit(1);
}

const output = (seed) => Array.from({ length: OUTPUT_LINES },
    (_, i) => `ok ${seed} ${i} limiter keeps the window small`).join("\n");

// Reads, edits and test runs in turn, so digests have something to count.
function work(name, calls) {
    return Array.from({ length: calls }, (_, i) => {
        const id = a.callId(`${name} ${i}`);
        if (i % 10 === 9)
            return a.edit(id, `${a.CWD}/src/file${i}.js`);
        return a.bash(id, i % 10 === 4 ? "npm test" : `sed -n 1,52p src/file${i}.js`, output(`${name} ${i}`));
    }).flat();
}

const agents = Array.from({ length: AGENTS }, (_, n) => {
    const name = `big ${n}`;
    return { id: a.agentId(name), toolUseId: a.callId(name), name, type: TYPES[n % TYPES.length],
        description: `Part ${n} of the limiter`, parent: n % 10 === 9 ? n - 1 : null };
});

const spawn = (agent) => {
    const input = { subagent_type: agent.type, description: agent.description, prompt: `Do part: ${agent.description}.` };
    return [a.say("Agent", input, agent.toolUseId), f.toolResult(agent.toolUseId, [f.text(`Done: ${agent.description}.`)],
        { toolUseResult: { status: "completed", agentId: agent.id, prompt: input.prompt } })];
};

const mainFile = f.writeSession(join(resolve(folder), "projects"), a.asRequests([f.prompt("Split the rate limiter work."),
    ...agents.filter((x) => x.parent === null).flatMap(spawn), ...work("main", MAIN_CALLS)], "main").rows);
const dir = join(mainFile.slice(0, -".jsonl".length), "subagents");

for (const [n, agent] of agents.entries()) {
    const children = agents.filter((x) => x.parent === n).flatMap(spawn);
    const rows = [f.user(`Do part: ${agent.description}.`), ...children, ...work(agent.name, AGENT_CALLS),
        ...a.handback(agent.name, `Finished ${agent.description}. All tests pass.`)];
    const parent = agent.parent === null ? {} : { spawnDepth: 2, parentAgentId: agents[agent.parent].id };
    a.writeAgent(dir, agent.id, a.sidechain(a.asRequests(rows, agent.name).rows, agent.id, n * 30, a.CWD),
        a.metaOf({ agentType: agent.type, description: agent.description, toolUseId: agent.toolUseId, ...parent }));
}

const names = readdirSync(dir);
const size = (file) => statSync(file).size;
const logs = names.filter((x) => x.endsWith(".jsonl")).map((x) => size(join(dir, x)));
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const total = logs.reduce((sum, x) => sum + x, size(mainFile));
console.log(`agents: ${logs.length} (${agents.filter((x) => x.parent !== null).length} started by another agent)`);
console.log(`files: ${names.length + 1}`);
console.log(`main log: ${mb(size(mainFile))}, largest agent log: ${mb(Math.max(...logs))}, all logs: ${mb(total)}`);
console.log(`session: ${f.SESSION_ID}`);
console.log(`main file: ${mainFile}`);
