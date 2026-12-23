"use strict";
const fs = require("fs");
const path = require("path");
const { findSession, TraceError } = require("./findSession.js");
const { loadPrivacy } = require("./privacy.js");
const { buildTrace } = require("./trace.js");
const { loadHistory } = require("./history.js");
const { startServer } = require("./server.js");
const { scrubSecrets } = require("../security.js");

const DEFAULT_PORT = 4870;
const USAGE = "Usage: node dist/index.js trace <session-id | path> [--port N]";
const SHORT_ID = /^[0-9a-f][0-9a-f-]{0,6}$/i;
// Everything but the newline that separates the lines of a match list.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

const printable = (text) => String(text).replace(CONTROL, "");
// TraceError messages are our own words plus paths; anything else may quote log content.
const errorText = (err) => printable(err instanceof TraceError ? err.message : scrubSecrets(String(err?.message ?? err)));

function parseArgs(args) {
    let session = null;
    let port = DEFAULT_PORT;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--port") {
            const value = args[++i] ?? "";
            port = Number(value);
            if (!/^\d+$/.test(value) || port < 1 || port > 65535)
                throw new TraceError("--port must be a number from 1 to 65535");
        }
        else if (args[i].startsWith("-") || session !== null)
            throw new TraceError(`Unexpected argument "${args[i]}". ${USAGE}`);
        else
            session = args[i];
    }
    if (!session)
        throw new TraceError(USAGE);
    if (SHORT_ID.test(session) && !fs.existsSync(session))
        throw new TraceError(`"${session}" is too short. Session IDs need at least 8 characters.`);
    return { session, port };
}

async function runTrace(args, { dataRoot, pluginRoot, claudeRoot }) {
    const { session, port } = parseArgs(args);
    const privacy = loadPrivacy(dataRoot, pluginRoot, claudeRoot);
    const file = findSession(session, path.join(claudeRoot, "projects"));
    const server = await startServer(await buildTrace(file, privacy, { history: loadHistory(dataRoot) }), { port });
    const stop = () => {
        console.log("Server stopped.");
        return server.close();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log(printable(`Trace ready: ${server.url}`));
    console.log(`From another computer, first run: ssh -L ${server.port}:127.0.0.1:${server.port} <this-machine>`);
    console.log("The link stops working when this command stops. Ctrl+C to stop");
}

module.exports = { runTrace, errorText };
