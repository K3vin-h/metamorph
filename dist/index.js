"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const runtime_js_1 = require("./runtime.js");
const hookErrors_js_1 = require("./hookErrors.js");
const limits_js_1 = require("./trace/limits.js");
const utils_js_1 = require("./utils.js");
// Both folders are decided here, once: resolvePluginRoot and resolveDataRoot say which environment values count.
const PLUGIN_ROOT = (0, runtime_js_1.resolvePluginRoot)();
const CLAUDE_ROOT = (0, limits_js_1.configRoot)();
let DATA_ROOT;
try {
    DATA_ROOT = (0, runtime_js_1.resolveDataRoot)(PLUGIN_ROOT);
}
catch (err) {
    if (require.main !== module)
        throw err;
    // Before any command, and not logged: the log is in the data folder.
    console.error(`metamorph: ${err.message}`);
    process.exit(1);
}
utils_js_1.useDataRoot(DATA_ROOT);
function logError(context, err) {
    // A log that can't be written falls back to stderr, which would repeat the message printed there
    try {
        fs.accessSync(DATA_ROOT, fs.constants.W_OK);
    }
    catch {
        return;
    }
    (0, hookErrors_js_1.logHookError)(DATA_ROOT, context, err);
}
async function runConfigSet(key, value) {
    const { setConfigValue } = await Promise.resolve().then(() => __importStar(require("./config.js")));
    setConfigValue(DATA_ROOT, key, value, PLUGIN_ROOT);
    console.log(`Set ${key} = ${value}`);
}
async function runConfigWrite(json) {
    if (json.length > 64 * 1024) {
        throw new Error("config-write payload too large (max 64KB)");
    }
    const { writeConfig, mergeWithDefaults, assertValidPayload, keepExclusions, configBeforeSave, warnLeftOut } = await Promise.resolve().then(() => __importStar(require("./config.js")));
    let parsed;
    try {
        parsed = JSON.parse(json);
    }
    catch {
        throw new Error("Invalid JSON for config-write");
    }
    assertValidPayload(parsed);
    const validated = mergeWithDefaults(keepExclusions(DATA_ROOT, PLUGIN_ROOT, parsed));
    const before = configBeforeSave(DATA_ROOT, PLUGIN_ROOT);
    writeConfig(DATA_ROOT, validated);
    warnLeftOut(before, parsed);
    console.log("Config saved.");
}
async function runImproveApprove(id) {
    const { approveImprovement } = await Promise.resolve().then(() => __importStar(require("./improve/improver.js")));
    await approveImprovement(DATA_ROOT, CLAUDE_ROOT, id);
}
async function runImproveReview(id) {
    const { reviewImprovement } = await Promise.resolve().then(() => __importStar(require("./improve/improver.js")));
    const res = await reviewImprovement(DATA_ROOT, CLAUDE_ROOT, id);
    console.log(res.noop ? res.message : res.diff);
}
async function runPaths() {
    console.log(JSON.stringify({
        pluginRoot: PLUGIN_ROOT,
        dataRoot: DATA_ROOT,
        claudeRoot: CLAUDE_ROOT,
        suggestionsDir: path.join(DATA_ROOT, "suggestions"),
    }, null, 2));
}
async function runImproveReject(id) {
    const { rejectImprovement } = await Promise.resolve().then(() => __importStar(require("./improve/improver.js")));
    await rejectImprovement(DATA_ROOT, id);
}
async function runImproveList() {
    const { listImprovements } = await Promise.resolve().then(() => __importStar(require("./improve/improver.js")));
    console.log((0, utils_js_1.printable)(listImprovements(DATA_ROOT)));
}
async function runRollbackList(damaged) {
    const { rollbackList } = await Promise.resolve().then(() => __importStar(require("./rollback/rollback.js")));
    const status = { damaged };
    console.log(rollbackList(DATA_ROOT, status));
    if (status.failed)
        process.exitCode = 1;
}
async function runRollbackFile(filePath) {
    const { rollbackFile } = await Promise.resolve().then(() => __importStar(require("./rollback/rollback.js")));
    const result = await rollbackFile(DATA_ROOT, filePath);
    if (!result.ok)
        throw new Error(result.error);
    console.log(result.message);
}
async function runRollbackRun(runId) {
    const { rollbackRun } = await Promise.resolve().then(() => __importStar(require("./rollback/rollback.js")));
    const status = {};
    console.log(await rollbackRun(DATA_ROOT, runId, status));
    if (status.failed)
        process.exitCode = 1;
}
const USAGE = `${utils_js_1.usage("<command>")}

Commands:
  trace <session-id | path> [<other session>] [--port N]
  improve-list
  improve-review <id>
  improve-approve <id>
  improve-reject <id>
  rollback-list
  rollback-file <path>
  rollback-run <run ID>
  config-set <key> <value>
  config-write <json>
  paths`;
const COMMANDS = ["trace", "improve-list", "improve-review", "improve-approve", "improve-reject", "rollback-list",
    "rollback-file", "rollback-run", "config-set", "config-write", "paths"];
function damagedNote({ file, left, held, copy }) {
    const list = `the backup list ${(0, runtime_js_1.clean)(file)}`;
    const kept = copy ? ` A copy of the whole list is kept as backups/${copy} in the data folder.` : "";
    if (left > 0)
        return `metamorph: ${left} damaged record(s) in ${list} were left out.${kept}`;
    const wait = held ? ", and older records are not brought in until it is repaired" : "";
    return `metamorph: ${list} is damaged or unreadable. It was left as it is${wait}.${kept}`;
}
async function main(damaged) {
    const [, , command, ...args] = process.argv;
    try {
        const needs = { "improve-approve": "id", "improve-review": "id", "improve-reject": "id", "rollback-file": "path", "rollback-run": "run ID" };
        if (needs[command] === "id" && !args[0])
            throw new Error(`Missing suggestion id. ${utils_js_1.printable(`List suggestions with: ${utils_js_1.CLI} improve-list`)}`);
        if (Object.hasOwn(needs, command) && !args[0])
            throw new Error(`Usage: ${command} <${needs[command]}>`);
        switch (command) {
            case "config-set":
                if (args[0] === undefined || args[1] === undefined)
                    throw new Error("Usage: config-set <key> <value>");
                await runConfigSet(args[0], args[1]);
                break;
            case "config-write":
                if (args[0] === undefined)
                    throw new Error("Usage: config-write <json>");
                await runConfigWrite(args[0]);
                break;
            case "improve-approve":
                await runImproveApprove(args[0]);
                break;
            case "improve-review":
                await runImproveReview(args[0]);
                break;
            case "paths":
                await runPaths();
                break;
            case "improve-reject":
                await runImproveReject(args[0]);
                break;
            case "improve-list":
                await runImproveList();
                break;
            case "rollback-list":
                await runRollbackList(damaged);
                break;
            case "rollback-file":
                await runRollbackFile(args[0]);
                break;
            case "rollback-run":
                await runRollbackRun(args[0]);
                break;
        }
    }
    catch (err) {
        logError(command ?? "unknown", err);
        // Say why nothing changed; the log alone is invisible to whoever ran the command
        console.error(err.message);
        process.exit(1);
    }
}
if (require.main === module) {
    // Help writes nothing either.
    if (process.argv[2] === undefined || process.argv[2] === "--help") {
        const asked = process.argv[2] !== undefined;
        (asked ? console.log : console.error)(USAGE);
        process.exitCode = asked ? 0 : 1;
        return;
    }
    // Refused here, so that a mistyped command writes nothing.
    if (!COMMANDS.includes(process.argv[2])) {
        console.error(`Unknown command: ${(0, runtime_js_1.clean)(process.argv[2])}\n\n${USAGE}`);
        process.exitCode = 1;
        return;
    }
    // Before ensurePersistentData, which gives a new data folder the shipped settings.
    if (["trace", "paths", "rollback-list", "improve-list"].includes(process.argv[2])) {
        const note = (0, runtime_js_1.missingSettingsNote)(PLUGIN_ROOT, DATA_ROOT);
        if (note)
            console.error(note);
    }
    // Before ensurePersistentData and without logError: trace writes nothing to disk.
    if (process.argv[2] === "trace") {
        const { runTrace, errorText } = require("./trace/cli.js");
        runTrace(process.argv.slice(3), { dataRoot: DATA_ROOT, pluginRoot: PLUGIN_ROOT, claudeRoot: CLAUDE_ROOT })
            .catch((err) => {
                console.error(errorText(err));
                process.exitCode = 1;
            });
        return;
    }
    let damaged;
    try {
        damaged = (0, runtime_js_1.ensurePersistentData)(PLUGIN_ROOT, DATA_ROOT);
    }
    catch (err) {
        if (!err.code || !/^(config|rollback|improve)-/.test(process.argv[2]))
            throw err;
        console.error(`metamorph: could not set up ${(0, runtime_js_1.clean)(err.dest ?? err.path ?? DATA_ROOT)} (${err.code}), so ${process.argv[2]} did not run. None of your settings or files were changed.`);
        process.exitCode = 1;
        return;
    }
    for (const list of damaged)
        console.error(damagedNote(list));
    main(damaged.length > 0).catch((err) => {
        logError("main", err);
        process.exit(1);
    });
}
//# sourceMappingURL=index.js.map
