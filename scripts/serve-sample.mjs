#!/usr/bin/env node
// Shows the web page with a made-up session, through the real server. It reads no session: nothing here opens a log.
//   node scripts/serve-sample.mjs [1 | 8 | 60] [--port N]
// The name is how many agents the session has; 8 by default.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const SAMPLES = new Map([["1", "../tests/fixtures/flame-1.json"], ["8", "../dist/chip/demo.json"],
    ["60", "../tests/fixtures/flame-60.json"]]);

const args = process.argv.slice(2);
const at = args.indexOf("--port");
const port = at < 0 ? 0 : /^\d{1,5}$/.test(args[at + 1] ?? "") ? Number(args[at + 1]) : NaN;
if (!(port <= 65535)) {
    console.error("--port needs a number from 0 to 65535.");
    process.exit(1);
}
const wanted = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1)) ?? "8";
if (!SAMPLES.has(wanted)) {
    console.error(`Not a sample name. Samples: ${[...SAMPLES.keys()].join(", ")}`);
    process.exit(1);
}

const { names, snapshot } = require(SAMPLES.get(wanted));
const held = { ...snapshot, names: { agents: new Set(names.agents), skills: new Set(names.skills) } };
const live = { snapshot: () => held, check: () => null, revision: () => held.revision,
    poll: () => ({ revision: held.revision, reason: null, running: held.overview.session.running, retrying: false }) };

const { startServer } = require("../dist/trace/server.js");
console.log((await startServer(live, { port })).url);
