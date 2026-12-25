"use strict";
// Every string a facts-only result can hold, and the check that runs on each one before it leaves. Nothing here is
// made from log text.
const { TraceError } = require("./findSession.js");
const { NOTICE } = require("./limits.js");

const REASONS = {
    "no-log": "There is no session log that can be read.",
    settings: "Reading transcripts is off, or metamorph's settings can't be used.",
    blocked: "Your permission rules do not let metamorph open this session.",
    excluded: "You exclude this session.",
    "too-large": "The session log is too large to read.",
    failed: "The facts of this session could not be worked out.",
};

class FactsError extends TraceError {
    constructor(reason) {
        super(REASONS[reason]);
        this.reason = reason;
    }
}

const MCP = "MCP tools";
const OTHER = "other tools";
const TOOLS = new Set(["Agent", "AskUserQuestion", "Bash", "BashOutput", "CronCreate", "CronDelete", "CronList", "Edit",
    "EnterPlanMode", "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep", "KillBash", "KillShell",
    "ListMcpResourcesTool", "LS", "LSP", "Monitor", "MultiEdit", "NotebookEdit", "NotebookRead", "PowerShell", "Read",
    "ReadMcpResourceTool", "ScheduleWakeup", "SendMessage", "Skill", "SlashCommand", "SubagentHandback", "Task",
    "TaskCreate", "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate", "TeamCreate", "TeamDelete",
    "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Workflow", "Write"]);
const AGENT_TYPES = new Set(["general-purpose", "Explore", "Plan", "claude", "claude-code-guide", "statusline-setup",
    "output-style-setup", "verification"]);
const STEP_TYPES = new Set(["prompt", "notice", "reply", "tool", "skill", "subagent", "error", "denial", "summary"]);
const SKILL_NAME = "name not shown";
const API_ERROR = "API error";

const toolLabel = (name) => TOOLS.has(name) ? name : typeof name === "string" && name.startsWith("mcp__") ? MCP : OTHER;
const isToolLabel = (s) => TOOLS.has(s) || s === MCP || s === OTHER;
const failedTitle = (label) => `${label} failed`;

const FAMILY = "(fable|haiku|mythos|opus|sonnet)";
const VERSION = "(\\d{1,2})(?:-(\\d{1,2}))?";
const SUFFIX = "(?:-\\d{8})?(?:\\[1m\\])?$";
const NEW_MODEL = new RegExp(`^claude-${FAMILY}-${VERSION}${SUFFIX}`);
const OLD_MODEL = new RegExp(`^claude-${VERSION}-${FAMILY}${SUFFIX}`);

// The model rebuilt from its family word and version numbers, or null.
function modelLabel(raw) {
    if (typeof raw !== "string")
        return null;
    const now = NEW_MODEL.exec(raw);
    if (now)
        return ["claude", now[1], ...now.slice(2, 4).filter(Boolean).map(Number)].join("-");
    const old = OLD_MODEL.exec(raw);
    return old ? ["claude", ...old.slice(1, 3).filter(Boolean).map(Number), old[3]].join("-") : null;
}

const isIsoTime = (s) => {
    const date = new Date(s);
    const year = date.getUTCFullYear();
    return year >= 2020 && year <= 2100 && date.toISOString() === s;
};

const SKIPPED_FILES = /^[1-9]\d* agent files? (?:was|were) skipped\.$/;
const BROKEN_LINES = /^[1-9]\d* log lines? could not be read\.$/;
const UNREAD_LOG = "A log could not be read in full, so its numbers are unknown.";
const UNREAD_FOLDER = "The subagent logs could not be listed.";
const UNLOGGED_AGENTS = "Some subagents have no log that could be read.";
const skippedNotice = (n) => `${n} agent ${n === 1 ? "file was" : "files were"} skipped.`;
const brokenNotice = (n) => `${n} log ${n === 1 ? "line" : "lines"} could not be read.`;
const NO_SETTINGS = "No metamorph settings were found in CLAUDE_PLUGIN_DATA, so the defaults apply.";
const NOTICES = new Set([...Object.values(NOTICE), UNREAD_LOG, UNREAD_FOLDER, UNLOGGED_AGENTS, NO_SETTINGS]);

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const AGENT_ID = /^(?:main|agent [1-9]\d*)$/;
const oneOf = (...words) => (s) => words.includes(s);

// Key -> the strings it may hold. A key that is listed in KEYS only may hold no string at all.
const STRINGS = new Map(Object.entries({
    id: (s) => s === "session" || AGENT_ID.test(s) || UUID.test(s),
    parentId: (s) => AGENT_ID.test(s),
    type: (s) => AGENT_TYPES.has(s) || STEP_TYPES.has(s),
    model: (s) => modelLabel(s) === s,
    status: oneOf("running", "finished", "stopped", "unknown"),
    linkLabel: oneOf("logged", "unknown"),
    access: oneOf("open", "excluded", "denied"),
    startedAt: isIsoTime,
    endedAt: isIsoTime,
    time: isIsoTime,
    name: isToolLabel,
    tool: isToolLabel,
    skills: (s) => s === SKILL_NAME,
    path: (s) => /^file [1-9]\d*$/.test(s),
    action: oneOf("read", "edited"),
    label: oneOf("logged", "inferred"),
    kind: oneOf("test", "build", "lint"),
    title: (s) => s === API_ERROR || (s.endsWith(" failed") && isToolLabel(s.slice(0, -" failed".length))),
    notices: (s) => NOTICES.has(s) || SKIPPED_FILES.test(s) || BROKEN_LINES.test(s),
}));
const KEYS = new Set([...STRINGS.keys(), "version", "factsOnly", "session", "goal", "running", "agents", "depth",
    "description", "toolUseId", "report", "steps", "requests", "durationMs", "tokens", "input", "cacheRead",
    "cacheWrite", "output", "context", "totalTokens", "tools", "calls", "errors", "denials", "files", "commits",
    "checks", "n", "ok", "conflicts", "claims", "timeline", "start", "end", "spans", "longestPath", "failed"]);
// Not worked out from facts alone, so they stay empty.
const EMPTY = new Set(["commits", "conflicts", "claims", "spans", "longestPath"]);

function isAllowed(value, key) {
    // An array's items are judged under the array's own key.
    if (Array.isArray(value))
        return typeof value.toJSON !== "function" && (!EMPTY.has(key) || value.length === 0)
            && value.every((item) => isAllowed(item, key));
    if (EMPTY.has(key))
        return false;
    if (value === null || typeof value === "boolean")
        return true;
    if (typeof value === "number")
        return Number.isSafeInteger(value) && value >= 0;
    if (typeof value === "string")
        return STRINGS.has(key) && STRINGS.get(key)(value);
    return Object.prototype.toString.call(value) === "[object Object]" && typeof value.toJSON !== "function"
        && Object.keys(value).every((name) => KEYS.has(name) && isAllowed(value[name], name));
}

// The backstop before any JSON leaves: returns the tree, or throws without quoting what it refused.
function checkFacts(tree) {
    if (typeof tree !== "object" || tree === null || !isAllowed(tree, ""))
        throw new FactsError("failed");
    return tree;
}

module.exports = { checkFacts, FactsError, REASONS, toolLabel, modelLabel, failedTitle, skippedNotice, brokenNotice,
    AGENT_TYPES, SKILL_NAME, API_ERROR, UNREAD_LOG, UNREAD_FOLDER, UNLOGGED_AGENTS,
    NO_SETTINGS, UUID };
