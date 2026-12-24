#!/usr/bin/env node
// Shows the web page with made-up data, for looking at it. It reads no session: nothing here opens a log.
//   node scripts/serve-sample.mjs [name | overview.json] [--port N] [--none]
// --none leaves /api/overview out, which is the page as version 1 shows it.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import http from "node:http";

const require = createRequire(import.meta.url);
const { SAMPLES } = require("../tests/_overviewSamples.js");
const { checkOverview } = require("../tests/_overviewCheck.js");

const args = process.argv.slice(2);
const none = args.includes("--none");
const at = args.indexOf("--port");
const port = at < 0 ? 0 : /^\d{1,5}$/.test(args[at + 1] ?? "") ? Number(args[at + 1]) : NaN;
if (!(port <= 65535)) {
    console.error("--port needs a number from 0 to 65535.");
    process.exit(1);
}
const wanted = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
const fixture = new URL("../tests/fixtures/overview.json", import.meta.url);

function overviewOf(name) {
    const sample = SAMPLES.find((s) => s.name === name);
    if (sample)
        return sample.make();
    const file = name ?? fixture;
    // A session log is .jsonl: refused by the name of what a link leads to, before anything is read.
    if (name && !realpathSync(name).endsWith(".json") || !statSync(file).isFile())
        throw new Error("not an overview file");
    const overview = JSON.parse(readFileSync(file, "utf8"));
    checkOverview(overview);
    return overview;
}

let overview;
try {
    overview = overviewOf(wanted);
}
catch {
    console.error(`Not a sample name or a made-up overview file. Samples: ${SAMPLES.map((s) => s.name).join(", ")}`);
    process.exit(1);
}

// A short made-up trace for the step list below the overview.
const value = (text) => ({ text, label: "logged", redacted: false, withheld: false, truncated: false, length: text.length });
const steps = ["prompt", "reply", "tool", "error", "reply"].map((type, n) => ({ n, type, linkTo: null,
    title: type === "tool" || type === "error" ? "Bash · npm test" : `Made-up ${type}`, time: "2026-01-05T09:00:00.000Z" }));
const trace = {
    steps,
    summary: { sessionId: "sample", title: "Sample data", counts: { error: 1 }, usedSkills: [], fileCount: 0,
        stepSkills: {}, skipped: 0, unknownTypes: {} },
    step: (n) => steps[n] ? { ...steps[n], skillTag: null, paths: [], input: value("Made-up text."), result: null } : null,
    context: () => ({ basis: "unknown", reason: "unknown: sample data", unresolved: null, totalTokens: null,
        blocks: [], parts: [], skills: [] }),
    entry: () => null,
    findings: () => ({ overhead: null, findings: [], notChecked: [] }),
};
const live = { trace: () => trace, version: () => 1, poll: () => ({ version: 1, reason: null, running: false }) };

// The real server does everything but /api/overview, which it does not have yet.
const { startServer, HEADERS, HOST } = require("../dist/trace/server.js");
let token;
const create = http.createServer;
http.createServer = (handler) => create((req, res) => {
    if (none || req.url !== "/api/overview" || req.method !== "GET" || !HOST.test(req.headers.host ?? "")
        || req.headers.authorization !== `Bearer ${token}`)
        return handler(req, res);
    res.writeHead(200, { ...HEADERS, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ success: true, data: overview }));
});
const server = await startServer(live, { port });
token = server.token;
console.log(server.url);
