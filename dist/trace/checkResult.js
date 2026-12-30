"use strict";
// Passed or failed, from the runner's own summary, for a check whose exit status can't say. A false "passed" is far worse
// than "unknown": whatever leaves a doubt is null. checkPlan.js says from the command which summary can be the check's
// own; verdict reads the result text, takes it only when there is exactly one, and gives only true, false or null.
const { planOf, TESTS } = require("./checkPlan.js");

const MAX_TEXT = 1e6;
// A summary line is short. A longer one is not looked at, so no expression ever runs over a long text.
const MAX_LINE = 200;
// Every line is looked at by every reader: a million line breaks would take long.
const MAX_LINES = 20000;

// Part of the output was left out, and a second summary may have been in it.
const CUT_OUTPUT = /(?:characters|lines) truncated\]|<persisted-output>|Output too large/;
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const PACKAGE_ERROR = /^\s*(?:npm (?:ERR!|error)(?= |$)|ELIFECYCLE\b|error Command failed|error: script )/;
const BUILD_ERROR = /error|fail|✖|✗|err!/i;
const CD_TROUBLE = /(?:^|\n)[^\n]{0,100}\bcd:(?:\d{1,9}:)? /;
const FILE_TROUBLE = /[Nn]o such file|[Pp]ermission denied|cannot overwrite|file exists: |[Rr]ead-only file system|No space left/;
// What a failing run of node prints around its summary.
const FAILURE_LINE = /^(?:\s*✖|not ok\b|test at | {4,}at |\s+(?:code: 'ERR_|operator: |expected: |actual: |generatedMessage: ))/;
// What a script's later step says when it fails: the lines of common tools, and, where nothing but the script can have
// printed it, any word for a failure.
const TOOL_FAILURE = /^\[(?:warn|error)\] |^(?:ERROR|Error): |^error (?:during|Command)|does not meet |^Found [1-9]\d* errors?\b|^Failed to compile|^✗|Build failed/;
const LATER_FAILURE = /\berrors?\b|\bfail(?:ed|ures?|s)?\b|\bwarn|\bissues?\b|threshold|[✖✗✘]/i;
const NO_FAILURE = /^(?:[^\w]*0 (?:errors?|failures?|warnings?|issues?)\b|Found 0 (?:errors?|issues?)\b)/i;
const COVERAGE_OUTPUT = /start of coverage report|% Stmts|[Cc]overage summary|coverage threshold|Required test coverage/;

// Whether a line after the last count of node's summary, or anywhere for another runner but in a passed test's name,
// speaks of a failure.
function hasLaterFailure(lines, { isLast, of }) {
    const isCount = (line) => /^(?:ℹ|#) (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line);
    // Between two runs only the lines of common tools: the names of the second run's tests stand there too.
    if (of === 2 && lines.slice(lines.findIndex(isCount)).some((line) => TOOL_FAILURE.test(line)))
        return true;
    return lines.slice(lines.findLastIndex(isCount) + 1).some((line) => TOOL_FAILURE.test(line) || (isLast && LATER_FAILURE.test(line)
        && !NO_FAILURE.test(line) && !/^\s*(?:[✓✔√]|ok\b|PASS\b)/.test(line) && !/^ ?\d+ fail$/.test(line)));
}

// ---- summaries -----------------------------------------------------------------------------------------------------

const sum = (counts, ...words) => words.reduce((n, word) => n + (counts.get(word) ?? 0), 0);
// "1 failed | 11 passed" or "1 failed, 11 passed": a count for each word, or null when a part is something else.
function countsOf(body, between) {
    const counts = new Map();
    for (const part of body.split(between)) {
        const found = /^(\d{1,9}) ([a-z]+(?: [a-z]+){0,2})$/.exec(part);
        if (!found || counts.has(found[2]))
            return null;
        counts.set(found[2], Number(found[1]));
    }
    return counts;
}

const matches = (lines, pattern) => lines.map((line) => pattern.exec(line)).filter(Boolean);
const NONE = { seen: false, ok: null };
const said = (ok) => ({ seen: true, ok });

// The words of node's summary, in the order it prints them.
const NODE_WORDS = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"];

// The summaries of node's runner: a count line that doesn't come after the one before it starts the next one. Any of
// them may be filtered away, so one needs no more than "pass" and "fail".
function nodeSummaries(lines) {
    const summaries = [];
    let last = NODE_WORDS.length;
    for (const [, mark, word, number] of matches(lines, /^(ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo) (\d{1,9})$/)) {
        const at = NODE_WORDS.indexOf(word);
        if (at <= last || summaries.at(-1).mark !== mark)
            summaries.push({ mark, counts: new Map() });
        summaries.at(-1).counts.set(word, Number(number));
        last = at;
    }
    return summaries;
}

// A failed hook of a suite is in no count: only its "✖" or "not ok" line tells, so without suites or where that would show.
function nodeOk({ mark, counts }, plan) {
    if (!counts.has("pass") || !counts.has("fail"))
        return null;
    if (sum(counts, "fail", "cancelled") > 0)
        return false;
    // Nothing was cancelled: the line says so, or every test is accounted for.
    const isWhole = counts.has("cancelled") || counts.get("tests") === sum(counts, "pass", "skipped", "todo");
    const isShown = counts.get("suites") === 0 || (mark === "#" ? plan.isStartOnly : plan.showsCross);
    return counts.get("pass") > 0 && isWhole && isShown ? true : null;
}

// Every reader gives { seen, ok }. seen: the text holds lines of this runner. ok is true only with no failure and at
// least one test that passed, both shown by the runner itself.
const READERS = {
    node(lines, plan) {
        const found = nodeSummaries(lines);
        return found.length === 0 ? NONE : said(found.length === 1 ? nodeOk(found[0], plan) : null);
    },
    vitest(lines, plan) {
        const tests = matches(lines, /^ *Tests {2,}(\S.*) \((\d{1,9})\)$/);
        const files = matches(lines, /^ *Test Files {2,}(\S.*) \((\d{1,9})\)$/);
        if (tests.length === 0 && files.length === 0)
            return NONE;
        if (tests.length > 1 || files.length > 1)
            return said(null);
        const t = tests[0] && countsOf(tests[0][1], " | ");
        const f = files[0] && countsOf(files[0][1], " | ");
        if (sum(t ?? new Map(), "failed") > 0 || sum(f ?? new Map(), "failed") > 0)
            return said(false);
        // Unhandled errors have a line of their own, which only the unfiltered end of the output surely keeps.
        const isProven = plan.isEndOnly && t && f && !matches(lines, /^ *Errors +\d/).length && sum(t, "passed") > 0
            && sum(t, "passed", "skipped", "todo", "expected fail") === Number(tests[0][2])
            && sum(f, "passed", "skipped") === Number(files[0][2]);
        return said(isProven ? true : null);
    },
    jest(lines) {
        const tests = matches(lines, /^Tests: +(\S.*), (\d{1,9}) total$/);
        const suites = matches(lines, /^Test Suites: +(\S.*), (\d{1,9}) total$/);
        if (tests.length === 0 && suites.length === 0)
            return NONE;
        if (tests.length > 1 || suites.length > 1)
            return said(null);
        const t = tests[0] && countsOf(tests[0][1], ", ");
        const s = suites[0] && countsOf(suites[0][1], ", ");
        if (sum(t ?? new Map(), "failed") > 0 || sum(s ?? new Map(), "failed") > 0)
            return said(false);
        const isProven = t && s && sum(t, "passed") > 0 && sum(t, "passed", "skipped", "todo") === Number(tests[0][2])
            && sum(s, "passed", "skipped") === Number(suites[0][2]);
        return said(isProven ? true : null);
    },
    pytest(lines) {
        const found = matches(lines, /^(?:=+ )?(\d{1,9} [a-z]+(?:, \d{1,9} [a-z]+)*) in \d+(?:\.\d+)?s(?: \([\d:]+\))?(?: =+)?$/)
            .map((m) => countsOf(m[1], ", "))
            .filter((c) => c && [...c.keys()].every((word) => /^(?:passed|failed|errors?|skipped|deselected|xfailed|xpassed|warnings?|rerun)$/.test(word)));
        if (found.length === 0)
            return NONE;
        if (found.length > 1)
            return said(null);
        const failures = sum(found[0], "failed", "error", "errors");
        return said(failures > 0 ? false : sum(found[0], "passed") > 0 ? true : null);
    },
    // Failures have a line of their own, so only the number of tests that ran can prove there were none.
    playwright(lines, plan) {
        const running = matches(lines, /^Running (\d{1,9}) tests? using \d{1,4} workers?(?:, shard [\d/]+)?$/);
        const counts = matches(lines, /^ {2}(\d{1,9}) (passed|failed|flaky|skipped|interrupted|did not run)(?: \(\d+(?:\.\d+)?(?:ms|s|m|h)\))?$/);
        if (counts.length === 0)
            return NONE;
        const by = new Map(counts.map((m) => [m[2], Number(m[1])]));
        if (by.size < counts.length || running.length > 1)
            return said(null);
        if (sum(by, "failed") > 0)
            return said(false);
        const isProven = plan.isEndOnly && running.length === 1 && sum(by, "passed") > 0
            && sum(by, "interrupted", "did not run") === 0 && sum(by, "passed", "flaky", "skipped") === Number(running[0][1])
            && !lines.some((line) => /not a part of any test/.test(line));
        return said(isProven ? true : null);
    },
    unittest(lines, plan) {
        const ran = matches(lines, /^Ran (\d{1,9}) tests? in \d+(?:\.\d+)?s$/);
        const failed = matches(lines, /^FAILED \(([a-z ]+=\d{1,9}(?:, [a-z ]+=\d{1,9})*)\)$/);
        const ok = matches(lines, /^OK(?: \(([a-z ]+=\d{1,9}(?:, [a-z ]+=\d{1,9})*)\))?$/);
        if (ran.length === 0 && failed.length === 0)
            return NONE;
        if (ran.length > 1 || failed.length + ok.length > 1)
            return said(null);
        const of = (body) => new Map((body ?? "").split(", ").filter(Boolean).map((p) => [p.split("=")[0], Number(p.split("=")[1])]));
        if (failed.length === 1)
            return said(sum(of(failed[0][1]), "failures", "errors") > 0 ? false : null);
        // "OK" is a word any command may print, so it counts only at the end of the output.
        const isProven = plan.isEndOnly && ran.length === 1 && ok.length === 1 && Number(ran[0][1]) > sum(of(ok[0][1]), "skipped");
        return said(isProven ? true : null);
    },
    bun(lines) {
        const counts = matches(lines, /^ (\d{1,9}) (pass|fail|skip|todo|errors?)$/);
        const ran = matches(lines, /^Ran (\d{1,9}) tests? across \d{1,9} files?\. /);
        if (counts.length === 0 && ran.length === 0)
            return NONE;
        const by = new Map(counts.map((m) => [m[2], Number(m[1])]));
        if (by.size < counts.length || ran.length > 1)
            return said(null);
        if (sum(by, "fail", "error", "errors") > 0)
            return said(false);
        const isProven = by.has("fail") && sum(by, "pass") > 0 && Number(ran[0]?.[1]) === sum(by, "pass", "skip", "todo");
        return said(isProven ? true : null);
    },
    tsc(lines, plan, long) {
        if (!long.some((line) => /(?:^|: | - )error TS\d{1,6}: /.test(line)))
            return NONE;
        // In a package's lint or build, the errors may be those of the command's other check.
        return said(plan.isPackage && plan.hasOther ? null : false);
    },
    eslint(lines, plan, long) {
        const found = matches(lines, /^✖ (\d{1,9}) problems? \((\d{1,9}) errors?, (\d{1,9}) warnings?\)$/);
        if (found.length === 0)
            return NONE;
        if (found.length > 1)
            return said(null);
        if (Number(found[0][2]) > 0)
            return said(false);
        // A script may go on after eslint, and npm need not say that a later step failed.
        return said(plan.isPackage || plan.maxWarnings || long.some((line) => /too many warnings/.test(line)) ? null : true);
    },
    vite(lines, plan, long) {
        const built = matches(lines, /^✓ built in \d+(?:\.\d+)?m?s$/);
        if (lines.some((line) => /^error during build/.test(line)))
            return said(false);
        if (built.length === 0)
            return NONE;
        // What runs after vite has no summary of its own, and npm need not say that it failed.
        const isProven = built.length === 1 && plan.isEndOnly && !long.some((line) => BUILD_ERROR.test(line));
        return said(isProven ? true : null);
    },
};

// failed: the call ended with an exit status of its own.
function verdict(plan, result, failed) {
    if (!plan || typeof result !== "string" || result.length > MAX_TEXT || CUT_OUTPUT.test(result) || CD_TROUBLE.test(result)
        || (plan.readsFile && FILE_TROUBLE.test(result)))
        return null;
    const split = result.replace(ANSI, "").split("\n", MAX_LINES + 1);
    if (split.length > MAX_LINES)
        return null;
    const long = split.map((line) => line.trimEnd());
    const lines = long.filter((line) => line.length <= MAX_LINE);
    const found = plan.runners.map((runner) => READERS[runner](lines, plan, long)).filter((r) => r.seen);
    const isTest = TESTS.includes(plan.runners[0]);
    let ok;
    if (plan.of === 2) {
        const both = nodeSummaries(lines);
        ok = both.length === 2 ? nodeOk(both[plan.nth], plan) : null;
    }
    // Two test runners' summaries can't both be the one check's.
    else if (isTest)
        ok = found.length === 1 ? found[0].ok : null;
    else
        ok = found.some((r) => r.ok === false) ? false : found.length === 1 ? found[0].ok : null;
    if (ok !== true)
        return ok;
    // A failed call: which part of it failed is not said.
    const isDoubted = failed || long.some((line) => PACKAGE_ERROR.test(line))
        // A test check says what its runner's summary says, unless the output shows a failure beside it: also one that
        // a script's later step printed. A coverage limit fails a run whose tests all passed.
        || (isTest ? plan.hasCoverage || (plan.isPackage && hasLaterFailure(long, plan)) || long.some((line) => FAILURE_LINE.test(line) || COVERAGE_OUTPUT.test(line)
            || /(?:^|: | - )error TS\d{1,6}: /.test(line) || /^✖ \d{1,9} problems? \([1-9]/.test(line))
            // A build or lint is only proven by the whole end of a script's output.
            : plan.isPackage && !plan.isEndOnly);
    return isDoubted ? null : true;
}

module.exports = { planOf, verdict };
