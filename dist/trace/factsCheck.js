"use strict";
// Every string a facts-only result can hold, and the check that runs on each one before it leaves. Nothing here is
// made from log text; the only other strings are names from the name list, in the three places for them.
const { TraceError } = require("./findSession.js");
const { NOTICE } = require("./limits.js");
const { COMMANDS, PROGRAMS } = require("./commands.js");

const REASONS = {
    "no-log": "There is no session log that can be read.",
    settings: "Reading transcripts is off, or metamorph's settings can't be used.",
    blocked: "Your permission rules, or links to this session, do not let metamorph open it.",
    saved: "The saved rules of this session are damaged. Open /metamorph in that session to save them again.",
    excluded: "You exclude this session.",
    "too-large": "The session log is too large to read.",
    failed: "The facts of this session could not be worked out.",
    changed: "Your settings or names changed. The session is being read again.",
    "no-agent": "This agent isn't in the session.",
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
    "output-style-setup", "verification", "workflow-subagent", "web-fetch"]);
const STEP_TYPES = new Set(["prompt", "notice", "reply", "tool", "skill", "subagent", "error", "summary"]);
const SKILL_NAME = "name not shown";

const toolLabel = (name) => TOOLS.has(name) ? name : typeof name === "string" && name.startsWith("mcp__") ? MCP : OTHER;
const isToolLabel = (s) => TOOLS.has(s) || s === MCP || s === OTHER;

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

// A number in a string is at most six digits: a longer one could be somebody's number.
const NUMBER = "[1-9]\\d{0,5}";
const MOST = 999999;
const SKIPPED_FILES = new RegExp(`^${NUMBER} agent files? (?:was|were) skipped\\.$`);
const BROKEN_LINES = new RegExp(`^${NUMBER} log lines? could not be read\\.$`);
const UNREAD_LOG = "A log could not be read in full, so its numbers are unknown.";
const UNREAD_FOLDER = "The subagent logs could not be listed.";
const UNLOGGED_AGENTS = "Some subagents have no log that could be read.";
const skippedNotice = (n) => `${Math.min(n, MOST)} agent ${n === 1 ? "file was" : "files were"} skipped.`;
const brokenNotice = (n) => `${Math.min(n, MOST)} log ${n === 1 ? "line" : "lines"} could not be read.`;
const NO_SETTINGS = "No metamorph settings were found, so the defaults apply.";
const NOTICES = new Set([...Object.values(NOTICE), UNREAD_LOG, UNREAD_FOLDER, UNLOGGED_AGENTS, NO_SETTINGS]);

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const AGENT_ID = new RegExp(`^(?:main|agent-${NUMBER})$`);
const NAMED = new RegExp(`^(.*?)(?: ${NUMBER})?$`);
const oneOf = (...words) => (s) => words.includes(s);

const isAgentType = (s, names) => AGENT_TYPES.has(s) || names.agents.has(s);
// "main", or what an agent is called: its type or "custom agent", with a number when several share it.
const isName = (s, names) => {
    const base = NAMED.exec(s)?.[1];
    return s === "main" || base === "custom agent" || isAgentType(base, names);
};

// Key -> the strings it may hold, given the name list. A key that is listed in KEYS only may hold no string at all.
const STRINGS = new Map(Object.entries({
    id: (s) => s === "session" || AGENT_ID.test(s) || UUID.test(s),
    parentId: (s) => AGENT_ID.test(s),
    agent: (s) => s === "hidden" || AGENT_ID.test(s),
    type: (s) => STEP_TYPES.has(s),
    agentType: isAgentType,
    name: isName,
    skill: (s, names) => s === SKILL_NAME || names.skills.has(s),
    model: (s) => modelLabel(s) === s,
    status: oneOf("running", "finished", "stopped", "unknown"),
    startedAt: isIsoTime,
    tool: isToolLabel,
    doing: oneOf("model", "tool", "waiting for you", "waiting for agents", "unknown"),
    end: oneOf("known", "guessed", "running"),
    outcome: oneOf("ok", "failed", "denied", "unknown"),
    command: (s) => COMMANDS.has(s),
    program: (s) => PROGRAMS.has(s),
    action: oneOf("read", "edited"),
    label: oneOf("logged", "inferred"),
    kind: oneOf("test", "build", "lint"),
    notices: (s) => NOTICES.has(s) || SKIPPED_FILES.test(s) || BROKEN_LINES.test(s),
}));
const KEYS = new Set([...STRINGS.keys(), "version", "factsOnly", "revision", "session", "running", "time", "work",
    "clock", "waitingForYou", "waitingForAgents", "unknown", "about", "missing", "hidden", "background", "agents",
    "depth", "startedBy", "start", "steps", "requests", "tokens", "input", "cacheRead", "cacheWrite", "output",
    "context", "contexts", "tools", "calls", "failed", "denied", "own", "files", "file", "read", "edited", "first",
    "skills", "uses", "errors", "n", "checks", "same", "ok", "segments", "ms", "turn", "request", "segment", "added",
    "removed", "lines"]);

function isAllowed(value, key, names) {
    // An array's items are judged under the array's own key.
    if (Array.isArray(value))
        return typeof value.toJSON !== "function" && value.every((item) => isAllowed(item, key, names));
    if (value === null || typeof value === "boolean")
        return true;
    if (typeof value === "number")
        return Number.isSafeInteger(value) && value >= 0;
    if (typeof value === "string")
        return STRINGS.has(key) && STRINGS.get(key)(value, names);
    return Object.prototype.toString.call(value) === "[object Object]" && typeof value.toJSON !== "function"
        && Object.keys(value).every((name) => KEYS.has(name) && isAllowed(value[name], name, names));
}

// The backstop before any JSON leaves: returns the tree, or throws without quoting what it refused.
// names: the name list of the snapshot the tree is from.
function checkFacts(tree, names = { agents: new Set(), skills: new Set() }) {
    if (typeof tree !== "object" || tree === null || !isAllowed(tree, "", names))
        throw new FactsError("failed");
    return tree;
}

module.exports = { checkFacts, FactsError, REASONS, toolLabel, modelLabel, skippedNotice, brokenNotice, AGENT_TYPES,
    SKILL_NAME, UNREAD_LOG, UNREAD_FOLDER, UNLOGGED_AGENTS, NO_SETTINGS, UUID };
