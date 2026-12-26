"use strict";
const fs = require("fs");
const path = require("path");
const { findSession, TraceError, usage } = require("./findSession.js");
const { loadPrivacy } = require("./privacySettings.js");
// Read through the module when used.
const facts = require("./facts.js");
const { followTrace } = require("./live.js");
const { startServer, checkPort } = require("./server.js");

const DEFAULT_PORT = 4870;
const SHORT_ID = /^[0-9a-f][0-9a-f-]{0,6}$/i;
// Everything but the newline that separates the lines of a match list.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

const printable = (text) => String(text).replace(CONTROL, "");
// TraceError messages are our own words; anything else may quote log content or paths.
const errorText = (err) => printable(err instanceof TraceError ? err.message : "The trace could not start.");

function parseArgs(args) {
    const sessions = [];
    let port = DEFAULT_PORT;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--port") {
            const value = args[++i] ?? "";
            port = Number(value);
            if (!/^\d+$/.test(value) || port < 1 || port > 65535)
                throw new TraceError("--port must be a number from 1 to 65535");
        }
        else if (args[i].startsWith("-") || sessions.length === 2)
            throw new TraceError(`Unexpected argument "${args[i]}". ${usage()}`);
        else
            sessions.push(args[i]);
    }
    if (!sessions[0])
        throw new TraceError(usage());
    const short = sessions.find((one) => SHORT_ID.test(one) && !fs.existsSync(one));
    if (short !== undefined)
        throw new TraceError(`"${short}" is too short. Session IDs need at least 8 characters.`);
    return { sessions, port };
}

// Changes when the config, or the file a link leads to, is edited, replaced or renamed; null when there is none.
// The change time, unlike the modification time, also moves with a rename.
function stampOf(file) {
    const one = (look) => {
        try {
            const stat = look(file, { throwIfNoEntry: false });
            return stat ? `${stat.ino}:${stat.size}:${stat.ctimeMs}` : "";
        }
        catch (err) {
            // A link loop: loadPrivacy says what is wrong.
            return err.code;
        }
    };
    const link = one(fs.lstatSync);
    return link ? `${link} ${one(fs.statSync)}` : null;
}

// Reads the settings for each build. When the config in use is gone, loadPrivacy falls back to the next one (the data
// folder's, the plugin's copy, the defaults), which would drop the user's deny rules, so that is an error.
function followedPrivacy(dataRoot, pluginRoot, claudeRoot) {
    const configs = [dataRoot, pluginRoot].map((root) => path.join(root, "config.jsonc"));
    const stamps = () => configs.map(stampOf);
    // Which one is read: 0 data, 1 plugin, 2 defaults.
    const rank = (found) => found[0] ? 0 : found[1] ? 1 : 2;
    let used = rank(stamps());
    return () => {
        const before = stamps();
        let privacy;
        try {
            privacy = loadPrivacy(dataRoot, pluginRoot, claudeRoot);
        }
        catch (err) {
            if (err.message.startsWith("Transcript reading is off"))
                err.code = "READING_OFF";
            // live.js drops what it holds: without usable settings nothing may be shown.
            err.closes = true;
            throw err;
        }
        const after = stamps();
        if (String(after) !== String(before) || rank(after) > used)
            throw Object.assign(new TraceError("The settings file is gone or changing"), { code: "SETTINGS_GONE", closes: true });
        used = rank(after);
        return privacy;
    };
}

// One session's own life: its own numbers, and limits, exclusions and names from its own folders.
function follow(file, settings, projects, { dataRoot, pluginRoot }) {
    // Facts only: nothing here builds the text of a log. The settings are read again for each rebuild, so a new
    // exclusion applies to a session being followed; settings() before and after refuses a config that went away.
    // The log is confined again too: a folder on the way to it may since have become a link out of projects.
    return followTrace(file, async ({ revision, numbers }) => {
        settings();
        let log;
        try {
            log = findSession(file, projects);
        }
        catch {
            // The same sentence as the check before an answer gives.
            throw new facts.FactsError("no-log");
        }
        const snapshot = await facts.buildSnapshot(log, projects, { dataRoot, pluginRoot, revision, numbers });
        settings();
        return snapshot;
    });
}

async function runTrace(args, { dataRoot, pluginRoot, claudeRoot }) {
    const { sessions, port } = parseArgs(args);
    const settings = followedPrivacy(dataRoot, pluginRoot, claudeRoot);
    // Refused here, before a session is looked up, when reading is off or the settings can't be used.
    settings();
    const projects = path.join(claudeRoot, "projects");
    const files = sessions.map((session) => findSession(session, projects));
    // By the file itself, so that a second name for it (a hard link) is not a second session.
    const [one, two] = files.map((file) => fs.statSync(file, { bigint: true }));
    if (two && one.dev === two.dev && one.ino === two.ino)
        throw new TraceError("Pass two different sessions.");
    await checkPort(port);
    // One after the other: a build blocks the process.
    const lives = [];
    for (const file of files)
        lives.push(await follow(file, settings, projects, { dataRoot, pluginRoot }));
    const [live, other] = lives;
    const server = await startServer(live, { port, other });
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

module.exports = { runTrace, errorText, followedPrivacy };
