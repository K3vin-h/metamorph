"use strict";
// One log folded into numbers, row by row. No log text outlives its row: paths, skill names and IDs that must be told
// apart are kept as hashes.
const path = require("path");
const { sha256 } = require("../security.js");
const { openSession, linesOf, isUsable, isTooDeep, KNOWN_TYPES } = require("./readSession.js");
const { textOf, SKILL_BODY, INTERRUPTED, LOCAL_OUTPUT, isErrorObject, pathsOf, callType,
    promptType } = require("./steps.js");
const { blocksOf, isObject } = require("./requests.js");
const { toolLabel, modelLabel, failedTitle, API_ERROR } = require("./factsCheck.js");
const { tokenize } = require("./shellFiles.js");

const EDITORS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const MAX_COMMAND = 10000;
// How a command that ran and failed says so; 124 and up are a time limit, a command that can't run, or a signal.
const EXIT_CODE = /^Exit code (?:[1-9]\d?|1[01]\d|12[0-3])(?!\d)/;
const SILENT = "(?: -s| --silent)*";
// Silent options again after "run" only: two repeated groups side by side would take quadratic time.
const PACKAGE = `(?:npm|pnpm|yarn|bun)${SILENT}(?: run${SILENT})?`;
const CHECKS = [
    ["test", new RegExp(`^(?:${PACKAGE} test\\b|node(?: -\\S+)* --test\\b|(?:npx )?(?:jest|vitest|mocha|playwright test)\\b`
        + `|(?:python3? -m )?(?:pytest|unittest)\\b|(?:go|cargo) test\\b|make${SILENT} test\\b|ctest\\b)`)],
    ["build", new RegExp(`^(?:${PACKAGE} build\\b|(?:cargo|go|docker) build\\b|cmake --build\\b|(?:npx )?tsc\\b`
        + `|make${SILENT}(?: build${SILENT})?$)`)],
    ["lint", new RegExp(`^(?:${PACKAGE} lint\\b|(?:npx )?eslint\\b|ruff\\b|flake8\\b|cargo clippy\\b)`)],
];

// The only forms that can say a check passed or failed: the command, the options known to still run it, and whether it
// takes paths. Anything else may have only listed, printed or skipped, so it says nothing.
const FORMS = [
    ["(?:pnpm|yarn|bun)(?: -s| --silent)*(?: run(?: -s| --silent)*)? (?:test|build|lint)", "-s --silent"],
    ["npm(?: -s| --silent)*(?: run(?: -s| --silent)* (?:test|build|lint)| test)", "-s --silent"],
    ["node --test", "", true],
    ["(?:python3? -m )?pytest", "-q -v -vv -x -s --quiet --verbose --exitfirst", true],
    ["python3? -m unittest(?: discover)?", "-q -v -f -b", true],
    ["(?:npx )?jest", "--ci --silent --verbose --runInBand", true],
    ["(?:npx )?vitest(?: run)?", "--run --silent", true],
    ["(?:npx )?mocha", "-b --bail", true],
    ["(?:npx )?playwright test", "--quiet --headed", true],
    ["(?:npx )?tsc", "--noEmit --pretty", true],
    ["(?:npx )?eslint", "--quiet --fix", true],
    ["ruff check", "-q --quiet --fix", true],
    ["flake8", "-q -v --quiet", true],
    ["go (?:test|build)", "-v -race", true],
    ["cargo (?:test|build|clippy)", "-q -v --quiet --verbose --release --workspace --all-targets --all-features --locked"],
    [`make${SILENT}(?: test| build)?`, "-s --silent"],
    ["ctest", "-V -VV -Q --verbose --quiet --output-on-failure"],
    ["cmake --build [\\w./-]+", "-v --verbose"],
    ["docker build", "-q --quiet --no-cache --pull", true],
].map(([form, options, paths]) => ({ form: new RegExp(`^${form}(?= |$)`), options: new Set(options.split(" ")), paths }));
// "@" first would name a file of more options (tsc, pytest).
const PATH_ARGUMENT = /^(?=.*[./])[\w./][\w./@:-]*$/;
// Other variables can make a command only list or skip, as PYTEST_ADDOPTS and MAKEFLAGS do.
const PLAIN_VARIABLE = /^(?:CI|NODE_ENV|FORCE_COLOR|NO_COLOR)=/;
const PREFIX = /^(?:\w+=\S*(?: +|$)|timeout \d+ +)+/;

function isKnownForm(segment) {
    return FORMS.some(({ form, options, paths }) => {
        const found = segment.match(form);
        return found !== null && segment.slice(found[0].length).split(" ").filter(Boolean)
            .every((word) => options.has(word) || (paths === true && PATH_ARGUMENT.test(word)));
    });
}

// The checks a command runs, each with what a success and a failure of the whole command say about it.
function checksOf(command) {
    if (typeof command !== "string")
        return [];
    const words = [[]];
    const ops = [];
    let redirect = null; // the operator whose target comes next
    let isRedirected = false; // to or from anything but another output
    for (const { word, op, dynamic } of tokenize(command.slice(0, MAX_COMMAND))) {
        if (op === undefined) {
            // A space inside a word was quoted, so the word can't read as two. "$" stands for what only the shell knows.
            if (redirect === null)
                words.at(-1).push(dynamic ? "$" : word.replace(/\s/g, "_"));
            else
                isRedirected ||= !(redirect === ">&" && /^\d$/.test(word));
            redirect = null;
        }
        else if (/[<>]/.test(op))
            redirect = op;
        else if (op !== "\n" || words.at(-1).length > 0) {
            ops.push(op);
            words.push([]);
        }
    }
    if (ops.at(-1) === "\n" && words.at(-1).length === 0) {
        ops.pop();
        words.pop();
    }
    const segments = words.map((w) => {
        const whole = w.join(" ").trim();
        const prefix = whole.match(PREFIX)?.[0] ?? "";
        const text = whole.slice(prefix.length);
        const variables = prefix.replace(/timeout \d+ +/g, "").split(" ").filter(Boolean);
        return { text, isTimed: /(?:^| )timeout \d/.test(prefix),
            isKnown: variables.every((v) => PLAIN_VARIABLE.test(v)) && isKnownForm(text) };
    });
    // A command cut here may go on with a pipe or "||", so its result says nothing.
    const isWhole = command.length <= MAX_COMMAND;
    // Another command beside it could end the shell or change what runs, so only "cd" and known checks may stand there.
    const isAllKnown = words.every((w, i) => w.length === 0 || segments[i].isKnown || /^cd(?: |$)/.test(segments[i].text));
    return segments.flatMap((segment, i) => CHECKS.filter(([, pattern]) => pattern.test(segment.text)).map(([kind]) => ({
        kind,
        passes: isWhole && isAllKnown && segment.isKnown
            && ops.slice(0, i).every((op) => op === "&&" || op === ";" || op === "\n")
            && ops.slice(i).every((op) => op === "&&"),
        // Only alone: a "cd", a redirect or a time limit can fail without the check having run.
        fails: isWhole && segment.isKnown && ops.length === 0 && !segment.isTimed && !isRedirected,
    })));
}

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;

// A time from the log, only as a number, within the years a log can be from.
function timeOf(value) {
    // Date.parse alone also reads dates out of other text.
    if (typeof value !== "string" || !ISO_TIME.test(value))
        return null;
    const ms = Date.parse(value);
    const year = new Date(ms).getUTCFullYear();
    return year >= 2020 && year <= 2100 ? ms : null;
}
const isoOf = (ms) => ms === null ? null : new Date(ms).toISOString();

const count = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

function usageOf(usage) {
    if (!isObject(usage))
        return null;
    const out = { input: count(usage.input_tokens), cacheRead: count(usage.cache_read_input_tokens ?? 0),
        cacheWrite: count(usage.cache_creation_input_tokens ?? 0), output: count(usage.output_tokens) };
    return Object.values(out).includes(null) ? null : out;
}

// A logged ID as it is kept, or null when the value is none.
const keyOf = (id) => typeof id === "string" && id ? sha256(id) : null;

// A plugin skill is called "plugin:name" and announced by its folder name.
const skillKey = (name) => sha256(name.slice(name.lastIndexOf(":") + 1));

// The step rules of steps.js, without any text in the result.
function folder(isMain) {
    const log = { steps: [], tools: new Map(), skills: new Set(), files: new Map(), errors: [], checks: [],
        requests: new Set(), callIds: new Map(), children: new Map(), model: null, first: null, last: null };
    const calls = new Map();
    const usedIds = new Map(); // id -> the hashed uuid of the row that made the call
    const requestsByName = new Map(); // message.id, requestRef or requestId -> the request it names
    const failedResults = new Set(); // hashed uuid and call id of the failed results already counted
    const add = (row, type, tool = null, failed = false) => {
        const step = { n: log.steps.length, type, time: isoOf(timeOf(row.timestamp)), tool, failed };
        log.steps.push(step);
        return step;
    };
    const commit = (files) => {
        for (const file of files) {
            const key = `${file.action} ${file.hash}`;
            if (log.files.get(key)?.label !== "logged")
                log.files.set(key, file);
        }
    };
    const onCall = (row, block) => {
        const name = typeof block.name === "string" ? block.name : "";
        const label = toolLabel(name);
        const type = callType(name);
        const step = add(row, type, label);
        const id = keyOf(block.id);
        // The same row twice is one call. It stays a step, as in steps.js.
        const uuid = keyOf(row.uuid);
        if (uuid && usedIds.get(id) === uuid)
            return;
        const tool = log.tools.get(label) ?? { name: label, calls: 0, errors: 0, denials: 0 };
        log.tools.set(label, tool);
        tool.calls += 1;
        const input = isObject(block.input) ? block.input : {};
        const action = EDITORS.has(name) ? "edited" : "read";
        const files = pathsOf(name, input, row.cwd).map((f) => ({ hash: sha256(f.path), action, label: f.label }));
        const isForeground = input.run_in_background !== true;
        const checks = (name === "Bash" ? checksOf(input.command) : []).map(({ kind, passes, fails }) =>
            ({ n: step.n, kind, ok: null, passes: passes && isForeground, fails: fails && isForeground, denied: false }));
        log.checks.push(...checks);
        // An id used twice can't say which call a later result belongs to.
        if (id === null || usedIds.has(id)) {
            calls.delete(id);
            return;
        }
        usedIds.set(id, uuid);
        if (type === "subagent")
            log.callIds.set(id, log.callIds.size);
        calls.set(id, { step, tool, files, checks, done: false,
            skill: name === "Skill" && typeof input.skill === "string" ? skillKey(input.skill) : null });
    };
    const finish = (row, block) => {
        const id = keyOf(block.tool_use_id);
        const call = calls.get(id);
        const denied = Boolean(row.toolDenialKind);
        const failed = !denied && Boolean(block.is_error || isErrorObject(block.content));
        const label = call?.tool.name ?? null;
        if (denied || failed) {
            const step = add(row, denied ? "denial" : "error", label, true);
            // The same row twice is one error.
            const uuid = keyOf(row.uuid);
            if (failed && !call?.done && !(uuid && failedResults.has(`${uuid} ${id}`)))
                log.errors.push({ n: step.n, title: failedTitle(label ?? toolLabel()) });
            if (failed && uuid)
                failedResults.add(`${uuid} ${id}`);
        }
        const agentId = keyOf(row.toolUseResult?.agentId);
        if (agentId && id && !log.children.has(agentId))
            log.children.set(agentId, id);
        if (!call || call.done)
            return;
        call.done = true;
        call.step.failed = denied || failed;
        call.tool.errors += failed ? 1 : 0;
        call.tool.denials += denied ? 1 : 0;
        // Moved to the background or interrupted: the command had not finished.
        const isUnfinished = Boolean(row.toolUseResult?.backgroundTaskId || row.toolUseResult?.interrupted);
        // A cancelled, refused or hook-blocked call is an error too, but no command ran.
        const hasExitCode = block.is_error === true && EXIT_CODE.test(textOf(block.content));
        for (const check of call.checks) {
            check.denied = denied;
            check.ok = isUnfinished ? null : !failed && check.passes ? true : hasExitCode && check.fails ? false : null;
        }
        if (denied || failed)
            return;
        commit(call.files);
        if (call.skill)
            log.skills.add(call.skill);
    };
    // Not every row of a request carries all its names, so a later row can show that two entries are one. A shared
    // requestRef or requestId never joins two message.ids.
    const requestOf = (id, refs) => {
        let request = requestsByName.get(id);
        for (const other of refs.map((ref) => requestsByName.get(ref))) {
            if (!other || other === request)
                continue;
            if (!request) {
                if (!id || !other.id || other.id === id)
                    request = other;
            }
            else if (!other.id && log.requests.delete(other)) {
                request.usage ??= other.usage;
                for (const name of other.names) {
                    requestsByName.set(name, request);
                    request.names.push(name);
                }
            }
        }
        request ??= { id: null, usage: null, names: [] };
        request.id ??= id;
        log.requests.add(request);
        for (const name of [id, ...refs]) {
            if (name && !requestsByName.has(name)) {
                requestsByName.set(name, request);
                request.names.push(name);
            }
        }
        return request;
    };
    const onAssistant = (row) => {
        if (row.isApiErrorMessage === true) {
            log.errors.push({ n: add(row, "error", null, true).n, title: API_ERROR });
            return;
        }
        const { message } = row;
        // A "<synthetic>" reply is written by Claude Code itself, without a request.
        if (message.model !== "<synthetic>") {
            const id = keyOf(message.id);
            const request = requestOf(id, [keyOf(row.requestRef), keyOf(row.requestId)].filter(Boolean));
            // Rows of one request repeat its usage; the last one that can be read counts.
            request.usage = usageOf(message.usage) ?? request.usage;
            log.model = modelLabel(message.model);
        }
        for (const block of blocksOf(message.content)) {
            if (block.type === "text") {
                if (typeof block.text === "string" && block.text.trim())
                    add(row, "reply");
            }
            else if (block.type === "tool_use" || block.type === "server_tool_use")
                onCall(row, block);
            else if (block.tool_use_id !== undefined)
                finish(row, block);
        }
    };
    const onUser = (row) => {
        if (row.isCompactSummary)
            return;
        const blocks = blocksOf(row.message.content);
        const results = blocks.filter((b) => b.type === "tool_result");
        if (results.length > 0) {
            results.forEach((b) => finish(row, b));
            return;
        }
        if (blocks.some((b) => b.type === "text" && typeof b.text !== "string"))
            return;
        const text = textOf(row.message.content);
        const body = text.match(SKILL_BODY);
        // A body tied to a Skill call belongs to that step. One without a call came from a slash command.
        if (body) {
            if (!row.sourceToolUseID) {
                add(row, "skill");
                log.skills.add(skillKey(path.basename(body[1].trim())));
            }
            return;
        }
        const isNotice = text.startsWith(INTERRUPTED) || LOCAL_OUTPUT.test(text);
        // The caveat line alone is bookkeeping.
        if (isNotice && row.isMeta && text.includes("<local-command-caveat>"))
            return;
        const type = isNotice ? "notice" : promptType(row);
        if (type && text.trim())
            add(row, type);
    };
    const onAttachment = (row) => {
        const a = row.attachment;
        if (a.type !== "queued_command" || !textOf(a.prompt).trim())
            return;
        const kind = a.origin?.kind;
        const human = kind ? kind === "human" : a.humanTurn !== false && a.commandMode !== "task-notification";
        add(row, human ? "prompt" : "notice");
    };
    const onRow = (row) => {
        if (isMain && row.isSidechain)
            return;
        const time = timeOf(row.timestamp);
        if (time !== null) {
            log.first = Math.min(log.first ?? time, time);
            log.last = Math.max(log.last ?? time, time);
        }
        if (row.type === "assistant")
            onAssistant(row);
        else if (row.type === "user")
            onUser(row);
        else if (row.type === "attachment")
            onAttachment(row);
        else if (row.type === "system" && row.subtype === "compact_boundary")
            add(row, "summary");
    };
    return { log, onRow };
}

// null when the log can't be read; broken counts its damaged lines. isRecent: it may still be being written.
async function readLog(file, { isMain = false, isRecent = false } = {}) {
    const { log, onRow } = folder(isMain);
    let broken = 0;
    let isLastBroken = false;
    try {
        const handle = await openSession(file);
        try {
            const { size } = await handle.stat();
            for await (const line of linesOf(handle)) {
                isLastBroken = false;
                if (!line.trim())
                    continue;
                try {
                    const row = JSON.parse(line);
                    if (!isUsable(row) || isTooDeep(row))
                        isLastBroken = true;
                    else if (KNOWN_TYPES.has(row.type))
                        onRow(row);
                }
                catch {
                    // One row that is damaged or of an unfamiliar shape must not lose the log.
                    isLastBroken = true;
                }
                broken += isLastBroken ? 1 : 0;
            }
            if ((await handle.stat()).size < size)
                return null;
        }
        finally {
            await handle.close();
        }
    }
    catch {
        return null;
    }
    // A last line without its end is still being written. After a line's end comes one more, empty, which resets this.
    log.broken = broken - (isRecent && isLastBroken ? 1 : 0);
    return log;
}

module.exports = { readLog, checksOf, keyOf };
