"use strict";
// One log folded into numbers, row by row. No log text outlives its row: paths, commands and IDs that must be told apart
// are kept as hashes. A skill keeps a name only when it is one from the name list.
const fs = require("fs");
const path = require("path");
const { sha256 } = require("../security.js");
const { openSession, linesOf, isUsable, isTooDeep, KNOWN_TYPES } = require("./readSession.js");
const { textOf, SKILL_BODY, INTERRUPTED, LOCAL_OUTPUT, isErrorObject, pathsOf, callType,
    promptType } = require("./steps.js");
const { blocksOf, isObject } = require("./requests.js");
const { toolLabel, modelLabel, SKILL_NAME } = require("./factsCheck.js");
const { tokenize } = require("./shellFiles.js");
const commands = require("./commands.js");
const { planOf, verdict } = require("./checkResult.js");
const { match, wholeSkill } = require("./names.js");

const CONSTRUCT_OR_EXIT = /[(){}]|\[\[|\b(?:exit|if|then|fi|for|while|until|select|do|done|case|esac)\b/;
const SLASH_COMMAND = /^\s*<command-(?:name|message)>/;
const COMMAND_OUTPUT = /^\s*<local-command-(?:stdout|stderr)>/;
const EDITORS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const MAX_COMMAND = 10000;
const MAX_FOLDER = 4096;
// Characters of the paths worked out for one log's calls: MAX_PARTS paths of 200 characters each.
const MAX_PATH_TEXT = 40e6;
// Far more than a real log holds; past it the log is not read in full, so that it can't fill the memory.
const MAX_CALLS = 100000;
// And of the files and checks of those calls: one command can name hundreds.
const MAX_PARTS = 200000;
// Of steps, of the rows that say who had the time, and of rows of any kind: millions of tiny ones would fill the memory.
const MAX_STEPS = 200000;
const MAX_ROWS = 500000;
// How a command that ran and failed says so; 124 and up are a time limit, a command that can't run, or a signal.
const EXIT_CODE = /^Exit code (?:[1-9]\d?|1[01]\d|12[0-3])(?!\d)/;
// The start of an error from a command the shell did run, whatever ended it
const COMMAND_RAN = /^(?:Exit code \d|Command timed out)/;
// Broken off, or cancelled because a call beside it failed: the log doesn't say whether it had started.
const MAY_HAVE_RUN = /^(?:\[Request interrupted by user for tool use\]$|(?:<tool_use_error>)?(?:Cancelled: parallel tool call|Sibling tool call errored))/;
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
    // The folder is no option: "cmake --build -n" names no folder.
    ["cmake --build [\\w./][\\w./-]*", "-v --verbose"],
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

// How many segments can run: nothing does after an "exit" that stands on its own. Inside a construct nobody can say
// whether it was reached.
function reached(segments, ops, parts) {
    if (!parts?.every((p) => !p.isUnknown))
        return segments.length;
    const at = segments.findIndex(({ text }, i) => /^exit(?: \d+)?$/.test(text)
        && [undefined, ";", "\n"].includes(ops[i - 1]) && !["|", "|&", "&"].includes(ops[i]));
    return at === -1 ? segments.length : at;
}

// The kinds of check one command's words are.
const kindsOf = (text) => CHECKS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);

// The checks a command runs, each with what a success and a failure of the whole command say about it.
function checksOf(command) {
    if (typeof command !== "string")
        return [];
    const words = [[]];
    const ops = [];
    let redirect = null; // the operator whose target comes next
    let isRedirected = false; // to or from anything but another output
    let hasHeredoc = false;
    for (const { word, op, dynamic } of tokenize(command.slice(0, MAX_COMMAND))) {
        hasHeredoc ||= op === "<<" || op === "<<-";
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
    const found = words.map((w) => {
        const whole = w.join(" ").trim();
        const prefix = whole.match(PREFIX)?.[0] ?? "";
        const text = whole.slice(prefix.length);
        return { prefix, text, kinds: kindsOf(text) };
    });
    // Most commands hold no check, and the rest of the work is only for those that do.
    if (found.every(({ kinds }) => kinds.length === 0))
        return [];
    // Bash runs nothing of a text whose constructs don't pair up.
    // Read once more only when it can matter: a long list of commands takes long to read.
    const isRead = command.length <= MAX_COMMAND && (hasHeredoc || CONSTRUCT_OR_EXIT.test(command));
    const parts = isRead ? commands.partsOf(command) : undefined;
    // With a heredoc that can't be read (<<'E F'), lines of its body would pass for commands.
    if (parts === null || (hasHeredoc && (isRead ? parts === undefined : commands.ODD_HEREDOC.test(command.slice(0, MAX_COMMAND)))))
        return [];
    const segments = found.map(({ prefix, text, kinds }) => {
        const variables = prefix.replace(/timeout \d+ +/g, "").split(" ").filter(Boolean);
        return { text, kinds, isTimed: /(?:^| )timeout \d/.test(prefix),
            isKnown: variables.every((v) => PLAIN_VARIABLE.test(v)) && isKnownForm(text) };
    });
    // A command cut here may go on with a pipe or "||", so its result says nothing.
    const isWhole = command.length <= MAX_COMMAND;
    // Another command beside it could end the shell or change what runs, so only "cd" and known checks may stand there.
    const isAllKnown = words.every((w, i) => w.length === 0 || segments[i].isKnown || /^cd(?: |$)/.test(segments[i].text));
    // Found once: asked for every segment, a long chain of commands would take quadratic time.
    const other = ops.findIndex((op) => op !== "&&" && op !== ";" && op !== "\n");
    const lastLoose = ops.findLastIndex((op) => op !== "&&");
    return segments.slice(0, reached(segments, ops, parts)).flatMap((segment, i) => segment.kinds.map((kind) => ({
        kind,
        passes: isWhole && isAllKnown && segment.isKnown && (other === -1 || other >= i) && lastLoose < i,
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

function lineCount(text) {
    let lines = 0;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
        lines += 1;
    return text === "" || text.endsWith("\n") ? lines : lines + 1;
}

// How many lines a result says it added, removed and read; null when it says nothing. No file is opened for them.
function linesChanged(result) {
    if (!isObject(result))
        return null;
    let added = null;
    let removed = null;
    if (result.type === "create" && typeof result.content === "string") {
        added = lineCount(result.content);
        removed = 0;
    }
    else if (Array.isArray(result.structuredPatch)) {
        added = 0;
        removed = 0;
        for (const hunk of result.structuredPatch) {
            for (const line of Array.isArray(hunk?.lines) ? hunk.lines : []) {
                added += typeof line === "string" && line.startsWith("+") ? 1 : 0;
                removed += typeof line === "string" && line.startsWith("-") ? 1 : 0;
            }
        }
    }
    const read = count(result.file?.numLines);
    return added === null && read === null ? null : { added, removed, read };
}

// No real folder is longer. Every path of a call is resolved against it, so a longer one is taken as none.
const folderOf = (row) => typeof row.cwd === "string" && row.cwd.length <= MAX_FOLDER ? row.cwd : undefined;

// The files of a search whose result shows that the path it was given is one; the path may as well be a folder. Glob's
// always is.
function searchedFiles(call, row) {
    const result = row.toolUseResult;
    if (call.search === "Glob")
        return [];
    // Only when it searches a single file does Grep leave the file's name out of its numbered lines.
    if (result?.mode === "content")
        return typeof result.content === "string" && result.content.split("\n").every((l) => /^\d+:/.test(l))
            ? call.files : [];
    // A search of one file can list no other one, and a long list would cost a hash of the folder for each entry.
    const listed = result?.filenames;
    if (!Array.isArray(listed) || listed.length !== 1 || typeof listed[0] !== "string")
        return [];
    const hash = sha256(path.resolve(folderOf(row) ?? "/", listed[0]));
    return call.files.filter((f) => f.hash === hash);
}

// What the result of an agent's call says of that agent's end: null for a launch in the background, which says nothing.
function endOfAgent(call, result, failed) {
    if (failed || result?.status === "completed")
        return failed ? "unknown" : "finished";
    const isLaunch = call.background || result?.isAsync === true || result?.status !== undefined;
    return isLaunch ? null : "unknown";
}

// The origins of a row that a person, or the program they wrote, sent.
const PERSONS = new Set(["human", "sdk"]);
const FINISHED = new Set(["end_turn", "stop_sequence"]);

// The request that a request was joined into, itself when it wasn't. The way there is shortened for the next one.
function finalRequest(request) {
    let last = request;
    while (last?.into)
        last = last.into;
    while (request !== last) {
        const next = request.into;
        request.into = last;
        request = next;
    }
    return last;
}

// The step rules of the trace contract, without any text in the result. moments and calls are what time.js asks for;
// they point at their steps, which get their numbers only when the whole log is read.
// contents: file contents and tool results may be read, so a check's result may come from its summary.
function folder(isMain, names = { agents: new Set(), skills: new Set() }, contents = false) {
    const log = { steps: [], moments: [], calls: [], requests: new Set(), spawns: new Map(), children: new Map(),
        runs: new Set(), model: null, first: null, started: null, firstQueued: null, parts: 0, pathText: 0, isOver: false,
        ids: new Set() };
    const open = new Map(); // id -> the call a result with that id answers
    const usedIds = log.ids;
    const seenRows = new Set();
    const requestsByName = new Map(); // message.id, requestRef or requestId -> the request it names
    let rows = 0;
    let lastAt = -Infinity; // a step without a time stands behind the step before it
    let time = null; // of the row being read
    let isQueued = false; // the row being read is an attachment
    let isAfterFinished = false; // no reply since the last one that finished
    let isIdle = true; // as above, or no reply yet, or main was interrupted
    let isOwed = false; // a prompt or notice that is no command has had no reply
    let command = null; // the moment of the slash command that was asked last
    const add = (type) => {
        lastAt = time ?? lastAt;
        const step = { n: 0, type, time, at: lastAt, made: log.steps.length, call: null, skill: null, request: null,
            isDropped: false, isQueued };
        log.steps.push(step);
        return step;
    };
    const moment = (kind, block = 0, extra = {}) => {
        // Queued notices and prompts don't change it: an agent that has finished stays so until it replies.
        if (kind === "reply" || kind === "result")
            isAfterFinished = isIdle = extra.finishes === true;
        isOwed &&= kind !== "reply";
        command = kind === "reply" ? null : command;
        isIdle ||= isMain && kind === "cut";
        if (time !== null)
            log.moments.push({ kind, at: time, order: [rows, block], step: null, request: null, finishes: false, isQueued,
                ...extra });
    };
    const skillStep = (step, logged) => {
        const name = match(names.skills, logged);
        // The whole logged name tells two skills apart; a name from the list is its own identity.
        step.skill = { name: name ?? SKILL_NAME, id: name ?? keyOf(logged) ?? "" };
    };
    const onCall = (row, block, index, request) => {
        if (log.calls.length >= MAX_CALLS || log.parts >= MAX_PARTS || log.pathText >= MAX_PATH_TEXT) {
            log.isOver = true;
            return;
        }
        const name = typeof block.name === "string" ? block.name : "";
        const input = isObject(block.input) ? block.input : {};
        const step = add(callType(name));
        step.request = request;
        const isForeground = input.run_in_background !== true;
        const call = { step, tool: toolLabel(name), order: [rows, index], request, result: null, done: false,
            outcome: "unknown", background: !isForeground, agentKey: null, lines: null,
            files: [], checks: [], command: null, program: null, ended: null,
            search: name === "Grep" || name === "Glob" ? name : null };
        step.call = call;
        log.calls.push(call);
        if (step.type === "skill")
            skillStep(step, input.skill);
        const action = EDITORS.has(name) ? "edited" : "read";
        const paths = pathsOf(name, input, folderOf(row));
        log.pathText += paths.reduce((sum, f) => sum + f.path.length, 0);
        const files = new Map(paths.map((f) => [sha256(f.path), f.label]));
        call.files = [...files].map(([hash, label]) => ({ hash, action, label }));
        if (name === "Bash") {
            // The words for a command that worked, and for one that failed or whose end nobody knows. The second holds
            // until a result says which it is.
            call.words = commands.bothOf(input.command);
            Object.assign(call, call.words[1]);
            // Hashed once for the call: once for each check of a long command would take quadratic time.
            const text = typeof input.command === "string" ? input.command.trim() : "";
            const hash = sha256(JSON.stringify([row.cwd, text]));
            const checks = checksOf(input.command);
            // Read now: no text of the command is kept until the result comes.
            const plans = contents && isForeground && checks.length > 0 ? planOf(input.command, kindsOf) : new Map();
            call.checks = checks.map(({ kind, passes, fails }) => ({ kind, ok: null, same: `${kind} ${hash}`,
                passes: passes && isForeground, fails: fails && isForeground }));
            // A check the plans don't show, as one in a group, leaves no saying whose summary shows.
            for (const [kind, list] of plans) {
                const same = call.checks.filter((check) => check.kind === kind);
                if (same.length === list.length)
                    same.forEach((check, i) => check.plan = list[i]);
            }
        }
        log.parts += call.files.length + call.checks.length;
        const id = keyOf(block.id);
        // An id used twice can't say which call a later result belongs to.
        if (id === null || usedIds.has(id)) {
            open.delete(id);
            return;
        }
        usedIds.add(id);
        open.set(id, call);
        if (step.type === "subagent")
            log.spawns.set(id, call);
    };
    const finish = (row, block, index) => {
        const call = open.get(keyOf(block.tool_use_id));
        const denied = Boolean(row.toolDenialKind);
        const failed = !denied && Boolean(block.is_error || isErrorObject(block.content));
        // An agent that handed in its report has finished: what comes next, it waited for.
        moment("result", index, { finishes: call?.tool === "SubagentHandback" && !denied && !failed });
        const agentKey = keyOf(row.toolUseResult?.agentId);
        // Only a call that starts agents shows whose an agent is; a message to one names it too.
        if (agentKey && call?.step.type === "subagent" && !log.children.has(agentKey))
            log.children.set(agentKey, call);
        if (!call)
            return;
        call.agentKey ??= agentKey;
        // A workflow's agents are in a folder named after its run.
        const run = call.tool === "Workflow" && keyOf(row.toolUseResult?.runId);
        if (run)
            log.runs.add(run);
        if (call.done)
            return;
        call.done = true;
        if (time !== null)
            call.result = { at: time, order: [rows, index] };
        const toBackground = Boolean(row.toolUseResult?.backgroundTaskId);
        // Moved to the background or interrupted: the command had not finished.
        const isUnfinished = toBackground || Boolean(row.toolUseResult?.interrupted);
        call.background = !denied && !failed && (call.background || toBackground);
        call.outcome = denied ? "denied" : failed ? "failed" : call.background || isUnfinished ? "unknown" : "ok";
        if (call.step.type === "subagent" && !denied)
            call.ended = endOfAgent(call, row.toolUseResult, failed);
        // Refused, blocked by a hook or broken off before the shell started: it did nothing.
        const isUnclear = !denied && failed && !isUnfinished && MAY_HAVE_RUN.test(textOf(block.content));
        const didRun = !denied && (!failed || isUnfinished || isUnclear || COMMAND_RAN.test(textOf(block.content)));
        if (call.words) {
            Object.assign(call, didRun ? call.words[call.outcome === "ok" ? 0 : 1] : { command: commands.NOT_RUN, program: null });
            if (isUnclear)
                Object.assign(call, { command: commands.NO_MATCH, program: null });
        }
        // A cancelled, refused or hook-blocked call is an error too, but no command ran.
        const hasExitCode = block.is_error === true && EXIT_CODE.test(textOf(block.content));
        // A summary counts only when the command ran to its own end.
        const isWhole = didRun && !isUnfinished && !isUnclear && (!failed || hasExitCode);
        const resultText = isWhole && call.checks.some((check) => check.plan) ? textOf(block.content) : null;
        for (const check of call.checks) {
            check.ok = isUnfinished ? null : !failed && check.passes ? true : hasExitCode && check.fails ? false : null;
            check.ok ??= verdict(check.plan, resultText, failed);
            delete check.plan;
        }
        if (!didRun)
            call.checks = [];
        if (call.outcome !== "ok")
            return;
        call.lines = linesChanged(row.toolUseResult);
        if (call.search)
            call.files = searchedFiles(call, row);
    };
    // Not every row of a request carries all its names, so a later row can show that two entries are one. A shared
    // requestRef or requestId never joins two message.ids.
    const requestOf = (id, refs) => {
        const named = (name) => finalRequest(requestsByName.get(name));
        let request = named(id);
        for (const ref of refs) {
            const other = named(ref);
            if (!other || other === request)
                continue;
            if (!request) {
                if (!id || !other.id || other.id === id)
                    request = other;
            }
            else if (!other.id && log.requests.delete(other)) {
                if (other.usageRow > request.usageRow) {
                    request.usage = other.usage;
                    request.usageRow = other.usageRow;
                }
                // One request, one reply step: the earlier one stays. Its names follow it through "into".
                other.into = request;
                const [kept, dropped] = [request.step, other.step].sort((a, b) => a.made - b.made);
                request.step = kept;
                dropped.isDropped = true;
            }
        }
        request ??= { id: null, usage: null, usageRow: 0, step: null, into: null }; // usageRow: where the usage stands
        request.id ??= id;
        log.requests.add(request);
        for (const name of [id, ...refs]) {
            if (name && !requestsByName.has(name))
                requestsByName.set(name, request);
        }
        return request;
    };
    const onAssistant = (row) => {
        const { message } = row;
        const isApiError = row.isApiErrorMessage === true;
        let request = null;
        let step;
        if (isApiError)
            step = add("error");
        // A "<synthetic>" reply is written by Claude Code itself, without a request.
        else if (message.model === "<synthetic>")
            step = add("reply");
        else {
            request = requestOf(keyOf(message.id), [keyOf(row.requestRef), keyOf(row.requestId)].filter(Boolean));
            if (!request.step) {
                request.step = add("reply");
                request.step.request = request;
            }
            // Rows of one request repeat its usage; the last one that can be read counts.
            const usage = usageOf(message.usage);
            if (usage) {
                request.usage = usage;
                request.usageRow = rows;
            }
            step = request.step;
            log.model = modelLabel(message.model);
        }
        // time.js tells requests apart by this value, so a row without one gets its own.
        const owner = request ?? {};
        moment("reply", 0, { step, request: owner, finishes: FINISHED.has(message.stop_reason) });
        if (isApiError)
            return;
        blocksOf(message.content).forEach((block, i) => {
            if (block.type === "tool_use" || block.type === "server_tool_use")
                onCall(row, block, i, owner);
            else if (block.type !== "text" && block.tool_use_id !== undefined)
                finish(row, block, i);
        });
    };
    // A prompt below main comes from another agent, so the gap before it is not a wait for the user.
    const asked = (type, text) => {
        add(type);
        const isCommand = SLASH_COMMAND.test(text);
        isOwed ||= !isCommand;
        moment(isMain && type === "prompt" ? "prompt" : "notice");
        command = isMain && isCommand && time !== null ? log.moments.at(-1) : null;
    };
    // Claude Code answered the command itself, so no reply is owed: you are the next to act, from when it was typed.
    const answeredHere = (text) => {
        if (command && isIdle && !isOwed && COMMAND_OUTPUT.test(text))
            moment("cut", 0, { at: command.at, order: [command.order[0], 1] });
    };
    const onUser = (row) => {
        if (row.isCompactSummary) {
            moment("other");
            return;
        }
        const blocks = blocksOf(row.message.content);
        if (blocks.some((b) => b.type === "tool_result")) {
            blocks.forEach((b, i) => b.type === "tool_result" && finish(row, b, i));
            return;
        }
        if (blocks.some((b) => b.type === "text" && typeof b.text !== "string"))
            return;
        const text = textOf(row.message.content);
        const body = text.match(SKILL_BODY);
        // A body tied to a Skill call belongs to that step. One without a call came from a slash command.
        if (body) {
            if (!row.sourceToolUseID)
                skillStep(add("skill"), wholeSkill(body[1].trim()));
            return;
        }
        if (text.startsWith(INTERRUPTED)) {
            add("notice");
            moment("cut");
            return;
        }
        if (LOCAL_OUTPUT.test(text)) {
            // The caveat line alone is bookkeeping.
            if (!(row.isMeta && text.includes("<local-command-caveat>")))
                add("notice");
            answeredHere(text);
            return;
        }
        // A row that says it is not from a person is from another agent or a task. Below main, such a row may say nothing
        // about itself: then it is one when it follows a finished reply.
        const type = row.origin?.kind && !PERSONS.has(row.origin.kind) ? "notice"
            : promptType(row) ?? (!isMain && isAfterFinished ? "notice" : null);
        if (type && text.trim())
            asked(type, text);
    };
    const onAttachment = (row) => {
        const a = row.attachment;
        if (a.type !== "queued_command" || !textOf(a.prompt).trim())
            return;
        const kind = a.origin?.kind;
        const human = kind ? kind === "human" : a.humanTurn !== false && a.commandMode !== "task-notification";
        asked(human ? "prompt" : "notice", textOf(a.prompt));
    };
    const onRow = (row) => {
        if (isMain && row.isSidechain)
            return;
        log.isOver ||= log.steps.length >= MAX_STEPS || log.moments.length >= MAX_STEPS || rows >= MAX_ROWS;
        if (log.isOver)
            return;
        const uuid = keyOf(row.uuid);
        if (uuid && seenRows.has(uuid))
            return;
        seenRows.add(uuid);
        rows += 1;
        time = timeOf(row.timestamp);
        isQueued = row.type === "attachment";
        if (time !== null) {
            // An attachment's time counts apart: see dropEarlier.
            const key = isQueued ? "firstQueued" : "first";
            log[key] = Math.min(log[key] ?? time, time);
            if (row.type === "user" || row.type === "assistant")
                log.started = Math.min(log.started ?? time, time);
        }
        if (row.type === "assistant")
            onAssistant(row);
        else if (row.type === "user")
            onUser(row);
        else if (row.type === "attachment")
            onAttachment(row);
        else if (row.type === "system" && row.subtype === "compact_boundary")
            add("summary");
        // A command's output is logged as a system row too.
        else if (row.type === "system" && typeof row.content === "string")
            answeredHere(row.content);
    };
    return { log, onRow };
}

// A new agent's log can begin with messages queued hours before it existed. They are its parent's: an attachment from
// before the first user or assistant row makes no step, no moment and no start.
function dropEarlier(log) {
    if (log.started === null) {
        const times = [log.first, log.firstQueued].filter((t) => t !== null);
        log.first = times.length > 0 ? Math.min(...times) : null;
        return;
    }
    const isEarlier = (isQueued, time) => isQueued && time !== null && time < log.started;
    log.moments = log.moments.filter((m) => !isEarlier(m.isQueued, m.at));
    log.steps = log.steps.filter((s) => !isEarlier(s.isQueued, s.time));
    // A step without a time stands behind the step before it, which may be another one now.
    let at = -Infinity;
    for (const step of log.steps) {
        at = step.time ?? at;
        step.at = at;
    }
}

// Younger than this, one more change could leave a file's times as they are.
const SETTLED_MS = 3000;
// The file and state a log was read in, and how it was read: with all of it the same, reading it again gives the same.
const stampOf = ({ dev, ino, size, mtimeNs, ctimeNs }, how) => [dev, ino, size, mtimeNs, ctimeNs, how].join(":");

// What was kept of the log a path leads to now. The file is not opened: the stamp is that of the file that was read.
function keptOf(file, how, { before }) {
    const kept = before.get(file);
    try {
        return kept?.stamp === stampOf(fs.lstatSync(file, { bigint: true }), how) ? kept : undefined;
    }
    catch {
        // The read says what is wrong.
        return undefined;
    }
}

// null when the log can't be read; broken counts its damaged lines. isRecent: it may still be being written.
// logs: { before, now }, what the last build kept and what this one keeps. The caller has asked whether the log may be
// opened, also when it is then not opened; nobody may change a log that was given.
async function readLog(file, { isMain = false, isRecent = false, contents = false, names, logs } = {}) {
    const how = logs && JSON.stringify([isMain, isRecent, contents, [...names.agents], [...names.skills]]);
    const kept = logs && keptOf(file, how, logs);
    if (kept) {
        logs.now.set(file, kept);
        return kept.log;
    }
    let stamp = null; // of a log that can be kept
    const { log, onRow } = folder(isMain, names, contents);
    let broken = 0;
    let isLastBroken = false;
    try {
        const handle = await openSession(file);
        try {
            const began = Date.now();
            const stat = await handle.stat({ bigint: true });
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
            const after = await handle.stat({ bigint: true });
            if (after.size < stat.size)
                return null;
            if (!isLastBroken && began - Number(stat.ctimeMs) > SETTLED_MS && stampOf(after, how) === stampOf(stat, how))
                stamp = stampOf(stat, how);
        }
        finally {
            await handle.close();
        }
    }
    catch {
        return null;
    }
    dropEarlier(log);
    // A last line without its end is still being written. After a line's end comes one more, empty, which resets this.
    log.broken = broken - (isRecent && isLastBroken ? 1 : 0);
    log.ordered = log.steps.filter((s) => !s.isDropped).sort((a, b) => a.at === b.at ? 0 : a.at < b.at ? -1 : 1);
    log.ordered.forEach((step, i) => step.n = i + 1);
    if (logs && stamp)
        logs.now.set(file, { stamp, log });
    return log;
}

module.exports = { readLog, checksOf, keyOf, finalRequest };
