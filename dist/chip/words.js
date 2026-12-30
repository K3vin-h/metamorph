"use strict";
// Every sentence, label and duration of the page, the pane and the terminal. Runs in Node and as a plain
// browser script. Never changes its input.
(() => {
    const UNKNOWN = "unknown";
    const PAGE = 8;
    const GONE = "What you opened is no longer in the session.";
    const WAITING = ["Agent", "Task", "AskUserQuestion", "ExitPlanMode"]; // their time is not their own
    const BASE = { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 };
    const PARTS = [["Tools", "cells"], ["Context", "rails"], ["Files", "lines"], ["Skills", "frames"], ["Errors", "cells"], ["Checks", "lines"]];
    const EDITS = ["Edit", "MultiEdit", "Write", "NotebookEdit"];
    const DID = {
        Grep: "Searched text", Glob: "Searched for files", LS: "Listed files", WebFetch: "Asked a web address",
        WebSearch: "Searched the web", AskUserQuestion: "Asked you a question", ExitPlanMode: "Showed you its plan",
    };

    // The words of the views' own controls and labels.
    const SAYS = Object.freeze({
        views: Object.freeze({ agents: "Agents", flame: "Flame graph", timeline: "Timeline", steps: "Steps" }),
        play: "Play", stop: "Stop", all: "All", failed: "Failed", time: "Time", tokens: "Tokens",
        thinking: "thinking", using: "using tools", wrong: "failed",
        session: "Whole session", none: "no work", unknown: UNKNOWN,
        openAgent: "Click a block to open that agent.", openBlock: "Click a block to see its details.",
        point: "Point at a line to see what it was. Click it for the steps.",
        tree: "Agents and who started them", pick: "Agent", graph: "When each agent worked",
        inside: (label, owner) => `${label} in ${owner}`,
        open: (name) => `Open ${name}`,
        from: (n) => `start, ${n}`, to: (n) => `end, ${n}`,
        grew: (from, to) => `Context at each request, from ${from} to ${to} tokens`,
    });
    // What pointing at a thing says, and each item of the list for screen readers.
    const tip = (name, value) => `${name}, ${value}`;
    const isFailed = (step) => step.outcome === "failed" || step.type === "error";
    // Refused, blocked or broken off before the shell ran it.
    const isNotRun = (step) => step.command === "A command that didn't run";

    const flameApi = () => globalThis.metamorphFlame || require("./flame.js");

    // ---- numbers in words ----

    function spent(ms) {
        if (ms === null || ms === undefined)
            return UNKNOWN;
        if (ms < 1000)
            return "under 1 s";
        if (Math.round(ms / 1000) < 60)
            return `${Math.round(ms / 1000)} s`;
        if (Math.round(ms / 6000) < 600)
            return `${Math.round(ms / 6000) / 10} min`;
        const minutes = Math.round(ms / 60000);
        const over = minutes % 60;
        return `${Math.floor(minutes / 60)} h${over ? ` ${over} min` : ""}`;
    }
    const at = (ms) => ms !== null && ms < 1000 ? "start" : spent(ms);
    // Under 1 s has no "about" or "at least". `isTool`: the time of one tool, which "at least" doesn't fit.
    function amount({ ms, about, missing, isTool }) {
        if (ms === null || ms === undefined || (missing && !ms))
            return UNKNOWN;
        const text = about && ms >= 1000 ? `about ${spent(ms)}` : spent(ms);
        if (!missing)
            return text;
        return about || isTool || ms < 1000 ? `${text}, some time unknown` : `at least ${text}`;
    }
    function short(n) {
        if (!Number.isFinite(n) || n < 0)
            return UNKNOWN;
        if (n < 1000)
            return String(n);
        const units = ["k", "M", "G", "T"];
        let of = n / 1000;
        let unit = 0;
        while (Number(of.toFixed(1)) >= 1000 && unit < units.length - 1) {
            of /= 1000;
            unit++;
        }
        return of.toFixed(1).replace(/\.0$/, "") + units[unit];
    }
    const plural = (n, word) => n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`;
    const many = (n, word) => `${short(n)} ${plural(n, word)}`;
    const token = (n) => plural(n, "token");
    const percent = (share) => share === null || share === undefined ? null
        : share > 0 && share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`;
    function modelWords(model) {
        const newer = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model || "");
        const older = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)/.exec(model || "");
        const [name, major, minor] = newer ? newer.slice(1) : older ? [older[3], older[1], older[2]] : [];
        return name ? `${name[0].toUpperCase()}${name.slice(1)} ${major}${minor ? `.${minor}` : ""}` : null;
    }

    const times = (n) => n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
    const andList = (list) => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
    const total = (values) => values.reduce((a, b) => a + b, 0);
    // A count over several agents: the known ones added up, and SOME says when others are missing.
    function counted(values) {
        const list = values.filter((v) => v !== null);
        return values.length && !list.length ? UNKNOWN : short(total(list));
    }
    const isPartly = (values) => values.includes(null) && values.some((v) => v !== null);
    const SOME = "Some unknown.";
    const noted = (...notes) => notes.filter(Boolean).join(" ");
    const num = (value, label) => ({ value: String(value), label });
    // For a number that is text by now: `1 tool call`, `1.2k tool calls`, `unknown tool calls`.
    const numOf = (value, word) => num(value, plural(value === "1" ? 1 : 2, word));
    const stateOf = (state, o) => ({ ...BASE, measure: state.measure, ...o });
    // A list of thousands of rows names an agent in each: looked up, not searched for.
    const byId = new WeakMap(); // overview.agents -> id to row
    function rowOf(overview, id) {
        let rows = byId.get(overview.agents);
        if (!rows)
            byId.set(overview.agents, rows = new Map(overview.agents.map((a) => [a.id, a])));
        return rows.get(id) || null;
    }
    const nameOf = (overview, id) => (rowOf(overview, id) || {}).name || "an agent";
    const callsOf = (row) => row.tools ? total(row.tools.map((t) => t.calls)) : null;
    // "failed" is failed tool calls. An API error has no tool: it is no call, and is named on its own.
    const failedOf = (row) => row.errors ? row.errors.filter((e) => e.tool !== null).length : null;
    const apiOf = (row) => row.errors ? row.errors.length - failedOf(row) : 0;
    const apiNums = (n) => n ? [num(short(n), plural(n, "API error"))] : [];
    // Calls whose outcome is unknown, of these tools or of all. null: the tools aren't known, or don't say.
    function unknownOf(row, tool) {
        const list = row.tools && row.tools.filter((t) => tool === undefined || t.tool === tool);
        return list && list.every((t) => t.unknown !== undefined) ? total(list.map((t) => t.unknown)) : null;
    }
    // "0 failed" alone would read as "all worked".
    const failedNum = (value, rows, tool) => {
        const unknown = total(rows.map((row) => unknownOf(row, tool) || 0));
        return num(value, String(value) === "0" && unknown ? `failed, ${unknown} unknown` : "failed");
    };
    const tokensOf = (row) => row.tokens ? row.tokens.input + row.tokens.cacheWrite + row.tokens.output : null;
    const timeOf = (row) => row.time ? amount({ ms: row.time.work, about: row.time.about, missing: row.time.missing }) : UNKNOWN;
    const worked = (row) => row.time && row.time.work === 0 && !row.time.missing ? "no work" : timeOf(row);

    // [a name, the number that tells it from the others, or ""]
    function nameParts(text) {
        const tail = (/ ×?\d+(, step \d+)?$/.exec(text) || [""])[0];
        return [text.slice(0, text.length - tail.length), tail];
    }
    // Cut to `max` letters, a name keeps its number: "general-p.. 1".
    function cutName(text, max) {
        if (text.length <= max)
            return text;
        if (max < 3)
            return "";
        const [, tail] = nameParts(text);
        const head = max - 2 - tail.length;
        return head > 0 ? `${text.slice(0, head)}..${tail}` : `${text.slice(0, max - 2)}..`;
    }

    // ---- steps ----

    function didOf(step, overview, agentId) {
        const file = step.files[0] ? `file ${step.files[0].file}` : "a file";
        let did;
        if (step.type === "prompt") {
            const parent = agentId === "main" ? null : rowOf(overview, (rowOf(overview, agentId) || {}).parentId);
            did = agentId === "main" ? "You sent a prompt" : step.turn > 0 ? "Got a message"
                : parent ? `Got its task from ${parent.name}` : "Got its task";
        }
        else if (step.type === "notice")
            did = "Got a notice";
        else if (step.type === "reply")
            did = "Thought and replied";
        else if (step.type === "error")
            did = "The API gave an error";
        else if (step.type === "summary")
            did = "Its context was summarized";
        else if (step.type === "subagent")
            did = step.agent === "hidden" ? "Started an agent that isn't shown"
                : step.agent && rowOf(overview, step.agent) ? `Started ${nameOf(overview, step.agent)}` : "Started an agent";
        else if (step.type === "skill")
            did = step.skill && step.skill !== "name not shown" ? `Used the skill ${step.skill}` : "Used a skill";
        else if (step.tool === "Bash")
            did = step.command || "Ran a command";
        else if (EDITS.includes(step.tool))
            did = `Edited ${file}`;
        else if (step.tool === "Read" || step.tool === "NotebookRead")
            did = `Read ${file}`;
        else
            did = DID[step.tool] || `Used ${step.tool}`;
        return did + (step.outcome === "failed" && !isNotRun(step) ? ", failed" : step.outcome === "denied" ? ", not allowed" : "");
    }

    // Steps whose length can be compared, and whether it is known well enough to do so.
    const comparable = (s) => !WAITING.includes(s.tool) && s.outcome !== "denied" && (s.outcome !== null || s.type === "reply" || s.type === "error");
    const exact = (s) => s.ms !== null && s.end !== "guessed" && s.end !== "running" && !s.background;
    const sameCheck = (same) => (s) => s.checks.some((c) => c.same === same);

    // Sentences 5 to 9: only for a step with exactly one check.
    function checkWords(s, before, after, name, isRunning) {
        if (s.checks.length !== 1)
            return null;
        const { same, ok } = s.checks[0];
        const okOf = (step) => step.checks.find((c) => c.same === same).ok;
        if (ok === false) {
            const next = after.find(sameCheck(same));
            if (!next) {
                // A call that did not run holds no check: it may have been the next try.
                if (after.some((o) => (o.outcome === "denied" || isNotRun(o)) && o.tool === s.tool))
                    return null;
                return isRunning ? "It has not tried again yet." : "It did not try again.";
            }
            const then = okOf(next) === false ? "which failed too" : okOf(next) === true ? "which passed" : "result unknown";
            return `It tried again in step ${next.n}, ${then}.`;
        }
        if (ok === true) {
            const earlier = before.filter(sameCheck(same)).reverse();
            if (!earlier.length)
                return `Passed the first time ${name} ran it.`;
            const stop = earlier.findIndex((step) => okOf(step) !== false);
            const failed = stop < 0 ? earlier.length : stop;
            return failed ? `Passed after ${failed} failed ${plural(failed, "try")}.` : null;
        }
        // Sentence 4 already says a result isn't known. A length that is a guess says nothing about the check.
        const isOpen = s.end === "running" || s.background
            || (s.outcome === "unknown" && (s.end === "guessed" || (s.ms === null && s.start !== null)));
        return isOpen ? null : "The result of this check is unknown.";
    }

    function startedWords(s, overview) {
        const row = s.type === "subagent" && s.agent !== "hidden" ? rowOf(overview, s.agent) : null;
        if (!row)
            return null;
        if (timeOf(row) === UNKNOWN)
            return `How long ${row.name} worked is unknown.`;
        let how = "";
        if (row.errors) {
            const calls = failedOf(row);
            const api = apiOf(row);
            how = `, with ${calls ? many(calls, "failed call") : `no failed calls${unknownOf(row) === 0 ? "" : " that are known"}`}`
                + (api ? ` and ${many(api, "API error")}` : "");
        }
        return row.status === "running" ? `${row.name} has worked for ${timeOf(row)} so far${how}.`
            : `${row.name} worked for ${timeOf(row)}${how}.`;
    }

    function lengthWords(s, steps, name, isRunning) {
        if (!comparable(s) || !exact(s))
            return null;
        const others = steps.filter((o) => o !== s && comparable(o));
        if (others.length >= 2 && others.every((o) => exact(o) && o.ms < s.ms))
            return isRunning ? `This is the longest step of ${name} so far.` : `This was the longest step of ${name}.`;
        const isReply = s.type === "reply";
        if (s.ms < 5000 || (!isReply && !s.tool))
            return null;
        const alike = others.filter((o) => isReply ? o.type === "reply" : o.tool === s.tool);
        if (alike.length < 3 || !alike.every(exact))
            return null;
        const peers = alike.map((o) => o.ms).sort((a, b) => a - b);
        const median = peers[Math.floor((peers.length - 1) / 2)];
        if (!median || s.ms < 1.5 * median)
            return null;
        return `That is ${(s.ms / median).toFixed(1)} times as long as its usual ${isReply ? "reply" : `${s.tool} step`}.`;
    }

    function fileWords(s, steps, name) {
        if (s.files.length !== 1)
            return null;
        const { file, action } = s.files[0];
        const uses = steps.filter((o) => o.files.some((f) => f.file === file && f.action === action)).map((o) => o.n);
        if (uses.length < 2)
            return null;
        const where = uses.length > 6 ? `${uses.slice(0, 6).join(", ")} and ${uses.length - 6} more` : andList(uses);
        // Only this agent's steps are counted: others may have used the file too.
        return `${name} ${action === "edited" ? "edited" : "read"} this file ${uses.length} times, in steps ${where}.`;
    }

    function meaning(trace, n, overview) {
        const steps = trace.steps || [];
        const i = steps.findIndex((s) => s.n === n);
        if (i < 0)
            return [];
        const s = steps[i];
        const before = steps.slice(0, i);
        const after = steps.slice(i + 1);
        const isCall = s.outcome !== null;
        const name = nameOf(overview, trace.agent);
        const isRunning = (rowOf(overview, trace.agent) || {}).status === "running";
        const said = [];
        if (s.outcome === "denied")
            said.push("It was not allowed, so it did not run.");
        else if (isNotRun(s))
            said.push("It didn't run.");
        if (s.end === "running")
            said.push("It is still running.");
        if (s.background && s.type !== "subagent")
            said.push("It went on in the background. That time isn't measured.");
        if (isCall && s.end === "guessed")
            said.push(s.outcome === "unknown" ? "Its result isn't known, so its length is a guess." : "Its length is a guess.");
        else if (isCall && s.ms === null && s.start !== null && s.agent !== "hidden" && s.outcome !== "denied")
            said.push("How long it took is unknown.");
        said.push(checkWords(s, before, after, name, isRunning));
        if (s.outcome === "failed" && !s.checks.length) {
            const next = after.find((o) => o.tool === s.tool);
            const then = next && { failed: " It failed too.", ok: " It worked.", denied: " It was not allowed." }[next.outcome];
            said.push(next ? `The next ${s.tool} call was step ${next.n}.${isNotRun(next) && next.outcome === "failed" ? " It didn't run." : then || ""}`
                : isRunning ? `No other ${s.tool} call has come after it yet.` : `No other ${s.tool} call came after it.`);
        }
        said.push(startedWords(s, overview), lengthWords(s, steps, name, isRunning), fileWords(s, steps, name));
        if (s.type === "prompt") {
            const end = after.findIndex((o) => o.type === "prompt");
            const followed = end < 0 ? after.length : end;
            const isOpen = isRunning && end < 0;
            if (followed)
                said.push(isOpen ? `${many(followed, "step")} ${followed === 1 ? "has" : "have"} followed so far.` : `${many(followed, "step")} followed.`);
        }
        const shown = said.filter(Boolean).slice(0, 2);
        if (shown.length)
            return shown;
        if (isFailed(s))
            return ["It failed."];
        if (s.checks.some((c) => c.ok === false))
            return ["A check in it failed."];
        const isUntimed = s.ms === null && s.start === null && s.agent !== "hidden" && (s.type === "reply" || isCall);
        return [isUntimed ? "When this happened isn't known." : "Nothing unusual about this one."];
    }

    function bits(trace, n) {
        const s = (trace.steps || []).find((step) => step.n === n);
        if (!s)
            return [];
        const out = [];
        const add = (label, value) => out.push({ label, value });
        if (s.start !== null)
            add("at", at(s.start));
        if (s.program)
            add("with", s.program);
        const { added = null, removed = null, read = null } = s.lines || {};
        if (added !== null || removed !== null)
            add("lines", [added === null ? null : `+${added}`, removed === null ? null : `−${removed}`].filter(Boolean).join(" "));
        else if (read !== null)
            add("lines", String(read));
        const request = (trace.requests || []).find((r) => r.n === s.request);
        if (request && request.context !== null)
            add("context", short(request.context));
        return out;
    }

    // A timeline link names a segment, not a bar: the view finds the bar with barOf.
    function links(trace, n, overview) {
        const steps = trace.steps || [];
        const s = steps.find((step) => step.n === n);
        if (!s)
            return [];
        const out = [];
        const add = (label, go) => out.push({ label, go: stateOf(BASE, go) });
        if (s.agent && rowOf(overview, s.agent))
            add(`Open ${nameOf(overview, s.agent)}`, { agent: s.agent });
        const sharing = steps.filter((o) => o !== s && o.files.some((f) => s.files.some((mine) => mine.file === f.file)));
        const same = sharing.find((o) => o.n > n) || sharing[0];
        if (same)
            add(`Step ${same.n}, same file`, { view: "steps", agent: trace.agent, step: same.n });
        if (s.segment !== null && !WAITING.includes(s.tool))
            add("See it in Timeline", { view: "timeline", agent: trace.agent, part: `${trace.agent}@${s.segment}`, step: n });
        return out;
    }

    // ---- the six parts of one agent ----

    // A running agent has no end yet.
    const atEnd = (row) => row.status === "running" ? "at the last request" : "at the end";
    // "mostly" is more than half; a tie has no first.
    function mostly(list, calls) {
        const most = list.reduce((best, t) => !best || t.calls > best.calls ? t : best, null);
        if (most.calls * 2 > calls)
            return `, mostly ${most.tool}`;
        return list.filter((t) => t.calls === most.calls).length === 1 ? `, most often ${most.tool}` : "";
    }

    // [the words, the short form for where those don't fit]
    function partLine(name, row) {
        const both = (long, brief = long) => [long, brief];
        if (name === "Context") {
            if (row.requests === 0)
                return both("none");
            return row.context === null ? both(UNKNOWN)
                : both(`${short(row.context)} ${token(row.context)} ${atEnd(row)}`, short(row.context));
        }
        const list = { Tools: row.tools, Files: row.files, Skills: row.skills, Errors: row.errors, Checks: row.checks }[name];
        if (!list)
            return both(UNKNOWN);
        if (name === "Tools") {
            const calls = callsOf(row);
            return calls ? both(`${many(calls, "call")}${mostly(list, calls)}`, many(calls, "call")) : both("none");
        }
        if (!list.length)
            return both("none");
        if (name === "Files")
            return both(many(list.length, "file"));
        if (name === "Skills") {
            const first = list.slice(0, 3).map((s) => s.skill).join(", ");
            return both(list.length > 3 ? `${first} and ${list.length - 3} more` : first, many(list.length, "skill"));
        }
        if (name === "Errors") {
            const calls = failedOf(row);
            const api = apiOf(row);
            return both([calls ? `${many(calls, "call")} failed` : "", api ? many(api, "API error") : ""].filter(Boolean).join(", "),
                calls ? `${calls} failed` : many(api, "API error"));
        }
        const passed = list.filter((c) => c.ok === true).length;
        const failed = list.filter((c) => c.ok === false).length;
        const unknown = list.length - passed - failed;
        // Only the counts there are: "0 passed" of results that are all unknown would read as all failed.
        const counts = [[passed, "passed"], [failed, "failed"], [unknown, "unknown"]]
            .filter(([n]) => n).map(([n, word]) => `${short(n)} ${word}`);
        return both(passed || failed ? counts.join(", ") : `${many(unknown, "result")} unknown`,
            failed ? `${short(failed)} failed` : passed ? `${short(passed)} passed` : `${short(unknown)} unknown`);
    }
    const partsOf = (row) => PARTS.map(([key, kind]) => {
        const [value, brief] = partLine(key, row);
        return {
            key, name: key, value, short: brief, kind,
            isBad: key === "Errors" && Boolean(row.errors && row.errors.length), isEmpty: value === "none",
        };
    });

    // ---- what each click shows ----

    const infoRow = (key, label, o) => ({ key, label, text: "", end: "", bar: null, tone: "plain", go: null, ...o });
    // Two rows can stand for one thing: two checks of one step, two skills without a name.
    function ownKeys(rows) {
        const seen = new Map();
        return rows.map((r) => {
            const n = (seen.get(r.key) || 0) + 1;
            seen.set(r.key, n);
            return n > 1 ? { ...r, key: `${r.key}#${n}` } : r;
        });
    }
    function details(title, sub, o) {
        const d = { title, sub, nums: [], rows: [], more: [], note: "", back: null, ...o };
        d.rows = ownKeys(d.rows);
        return d;
    }
    const backTo = (state, label, o) => ({ label, go: stateOf(state, o) });

    // At most 8 rows: one agent's go on in Steps, those of several agents page in place.
    function paged(d, state, owner) {
        const all = d.rows.length;
        // `whole`: every row of a list that would page in place, for a view that pages by itself.
        if (all <= PAGE || (state.whole && !owner))
            return d;
        if (owner) {
            d.rows = d.rows.slice(0, PAGE);
            d.more = [{ label: `${all - PAGE} more in Steps.`, go: stateOf(state, { view: "steps", agent: owner }) }];
            return d;
        }
        const from = Math.min(state.at, all - 1);
        const to = (at) => stateOf(state, { view: state.view, agent: state.agent, part: state.part, at });
        d.rows = d.rows.slice(from, from + PAGE);
        if (from > 0)
            d.more.push({ label: `Previous ${PAGE}`, go: to(Math.max(0, from - PAGE)) });
        if (from + PAGE < all)
            d.more.push({ label: `Next ${Math.min(PAGE, all - from - PAGE)} of ${all}`, go: to(from + PAGE) });
        return d;
    }

    // `isTokens`: tokens have no clock time to be longer than.
    function sessionNotes(overview, isTokens) {
        const notes = [];
        if (overview.hidden > 0)
            notes.push(`Without ${many(overview.hidden, "hidden agent")}.`);
        if (!isTokens && overview.time.work > overview.time.clock)
            notes.push("Work is longer than clock time because agents ran at once.");
        if (overview.background > 0)
            notes.push("Background time isn't counted.");
        return notes.join(" ");
    }
    const clockNums = ({ time }) => [
        num(amount({ ms: time.work, about: time.about, missing: time.missing }), "of work"),
        num(amount({ ms: time.clock, about: time.about, missing: time.missing }), "of clock time"),
    ];

    function agentSentence(overview, row) {
        const said = [];
        if (modelWords(row.model))
            said.push(`${modelWords(row.model)}.`);
        if (row.id === "main") {
            const started = overview.agents.filter((a) => a.parentId === "main").length;
            // Hidden agents, and agents whose parent isn't known, may be main's too.
            const isMore = overview.hidden > 0 || overview.agents.some((a) => a.id !== "main" && !a.parentId);
            if (started)
                said.push(`Started ${isMore ? "at least " : ""}${many(started, "agent")}.`);
        }
        else if (rowOf(overview, row.parentId)) {
            const when = row.start === null ? "" : ` at ${at(row.start)}`;
            said.push(`Started by ${nameOf(overview, row.parentId)}${when}.`);
        }
        return said.join(" ");
    }

    function agentRows(overview, ids, state) {
        const wanted = new Set(ids);
        const rows = overview.agents.filter((a) => wanted.has(a.id));
        const all = total(rows.map((a) => a.time ? a.time.work : 0));
        return rows.map((a) => {
            const failed = failedOf(a);
            const api = apiOf(a);
            // What went wrong: the end of the line, which the page colours.
            const wrong = [api ? many(api, "API error") : "", failed ? `${failed} failed` : ""].filter(Boolean).join(", ");
            return infoRow(a.id, a.name, {
                end: [worked(a), wrong].filter(Boolean).join(", "), wrong,
                bar: a.time && all ? a.time.work / all : null,
                tone: failed || api ? "bad" : "plain", go: stateOf(state, { agent: a.id }),
            });
        });
    }

    // All agents, or a shared block opened by its path of block keys.
    function sessionDetails({ flame, overview, most }, state) {
        let block = null;
        let only = null;
        const path = [];
        for (const key of state.part ? state.part.split("/") : []) {
            const found = flameApi().agentsOf(flame, overview, { most, only }).find((b) => b.key === key);
            if (!found || found.agents.length < 2)
                break;
            block = found;
            only = found.agents;
            path.push(key);
        }
        const ids = only || overview.agents.map((a) => a.id);
        const wanted = new Set(ids);
        const rows = overview.agents.filter((a) => wanted.has(a.id));
        const calls = numOf(counted(rows.map(callsOf)), "tool call");
        const failed = failedNum(counted(rows.map(failedOf)), rows);
        const some = isPartly(rows.map(callsOf)) || isPartly(rows.map(failedOf)) ? SOME : "";
        const api = apiNums(total(rows.map(apiOf)));
        const shown = agentRows(overview, ids, state);
        if (!block) {
            const files = sharedEdits(overview).length;
            return details(many(ids.length, "agent"), "Pick one to see what it did.", {
                nums: [...clockNums(overview), calls, failed, ...api], rows: shown, note: noted(sessionNotes(overview), some),
                // `key`: the focus finds the link again after its count changed.
                more: files ? [{ key: "files", label:`${many(files, "file")} edited by more than one agent`, go: stateOf(state, { part: "files" }) }] : [],
            });
        }
        return details(block.label, "Pick one to see what it did.", {
            nums: [num(amount({ ms: block.value, about: block.about, missing: block.missing }), "of work"), calls, failed, ...api],
            rows: shown, note: some, back: backTo(state, "All agents", { part: path.slice(0, -1).join("/") }),
        });
    }

    function agentDetails({ overview }, state, row) {
        return details(row.name, agentSentence(overview, row), {
            nums: [num(worked(row), "worked"), numOf(short(callsOf(row)), "tool call"), failedNum(short(failedOf(row)), [row]),
                num(short(tokensOf(row)), `new ${token(tokensOf(row))}`), ...apiNums(apiOf(row))],
            rows: partsOf(row).map((p) => infoRow(p.key, p.name, {
                end: p.value, tone: p.isBad ? "bad" : "plain", go: stateOf(state, { agent: row.id, part: p.key }),
            })),
            back: backTo(state, "All agents", {}),
        });
    }

    // ---- files that more than one agent edited ----

    const FILE_NAMES = "File names stay hidden while metamorph shows facts only.";
    const SHARED = "Files edited by more than one agent";
    const usedWords = (f) => [f.read ? `read ${times(f.read)}` : "", f.edited ? `edited ${times(f.edited)}` : ""].filter(Boolean).join(", ");
    const editsOf = (by) => total(by.map((b) => b.edited));

    // Files with a successful edit by two or more shown agents; rows whose files are unknown are left out.
    function sharedEdits(overview) {
        const files = new Map();
        for (const { id, files: used } of overview.agents) {
            for (const { file, read, edited, first } of used || []) {
                if (!(edited > 0))
                    continue;
                if (!files.has(file))
                    files.set(file, []);
                files.get(file).push({ agent: id, read, edited, first });
            }
        }
        return [...files].filter(([, by]) => by.length > 1).map(([file, by]) => ({ file, by }))
            .sort((a, b) => b.by.length - a.by.length || editsOf(b.by) - editsOf(a.by) || a.file - b.file);
    }

    // The file page a part stands for now: itself, "files" when its file is no longer shared, "" when none is. null: another part.
    function sharedPart(overview, part) {
        const found = /^files(?:\/([1-9]\d*))?$/.exec(part);
        if (!found)
            return null;
        const shared = sharedEdits(overview);
        if (!shared.length)
            return "";
        return shared.some((s) => s.file === Number(found[1])) ? part : "files";
    }

    function sharedNote(overview) {
        return noted(FILE_NAMES, "Edits made by commands aren't seen.",
            overview.hidden > 0 ? `Without ${many(overview.hidden, "hidden agent")}.` : "",
            overview.agents.some((a) => !a.files) ? SOME : "");
    }

    function sharedList(overview, state) {
        const shared = sharedEdits(overview);
        const who = (by) => by.length > 3 ? `${many(by.length, "agent")}, ${many(editsOf(by), "edit")}`
            : by.map((b) => `${nameOf(overview, b.agent)} ${times(b.edited)}`).join(", ");
        const rows = shared.map((s) => infoRow(`file ${s.file}`, `file ${s.file}`, {
            text: who(s.by), go: stateOf(state, { part: `files/${s.file}` }),
        }));
        return paged(details(SHARED, "Whether the edits got in each other's way isn't known.", {
            nums: [num(short(shared.length), plural(shared.length, "file"))], rows, note: sharedNote(overview),
            back: backTo(state, "All agents", {}),
        }), state, null);
    }

    function sharedFile(overview, state) {
        const file = Number(state.part.slice("files/".length));
        const { by } = sharedEdits(overview).find((s) => s.file === file);
        const rows = by.map((b) => infoRow(b.agent, nameOf(overview, b.agent), {
            text: usedWords(b), end: `first in step ${b.first}`, go: stateOf(state, { view: "steps", agent: b.agent, step: b.first }),
        }));
        const edits = editsOf(by);
        return paged(details(`file ${file}`, `Edited by ${many(by.length, "agent")}.`, {
            nums: [num(short(edits), plural(edits, "edit")), num(short(by.length), "agents")], rows, note: sharedNote(overview),
            back: backTo(state, SHARED, { part: "files" }),
        }), state, null);
    }

    function alsoEdited(overview, others) {
        if (!others.length)
            return "";
        return `, also edited by ${others.length > 2 ? many(others.length, "agent") : andList(others.map((b) => nameOf(overview, b.agent)))}`;
    }

    // What one agent's part holds: [sentence, numbers, rows, note].
    function partContent({ flame, overview, trace }, state, row) {
        const mine = trace && trace.agent === row.id ? trace.steps || [] : [];
        const toStep = (step) => step === undefined ? null : stateOf(state, { view: "steps", agent: row.id, step });
        const usedBy = `Used by ${row.name}.`;
        const when = (start) => start === null ? "" : `at ${at(start)}`;
        if (state.part === "Tools") {
            const tools = row.tools || [];
            const segments = (flame.agents.find((a) => a.id === row.id) || {}).segments || [];
            const own = total(tools.map((t) => t.own));
            const work = row.time ? row.time.work : 0;
            const line = (key, calls, word, ms, step, missing) => {
                // A call that waits shows its number, never a time of work.
                if (WAITING.includes(key))
                    return infoRow(key, key, { end: many(calls, word), go: toStep(step) });
                const about = segments.some((s) => s.end !== "known" && (key === "model" ? s.doing === "model" : s.doing === "tool" && s.tool === key));
                return infoRow(key, key, {
                    end: `${many(calls, word)}, ${amount({ ms, about, missing, isTool: true })}`,
                    bar: ms && work ? ms / work : null, go: toStep(step),
                });
            };
            const firstOf = (test) => (mine.find(test) || {}).n;
            const rows = !row.tools ? [] : [
                line("model", row.requests, "reply", row.time ? work - own : null, firstOf((s) => s.type === "reply")),
                ...tools.map((t) => line(t.tool, t.calls, "call", row.time ? t.own : null, firstOf((s) => s.tool === t.tool), t.missing)),
            ];
            return [usedBy, [
                numOf(short(callsOf(row)), "call"),
                num(row.tools && row.time ? amount({ ms: own, about: row.time.about, missing: row.time.missing }) : UNKNOWN, "in tools"),
                failedNum(row.tools ? short(total(tools.map((t) => t.failed))) : UNKNOWN, [row]),
            ], rows, "Bars show the share of the time this agent worked."];
        }
        if (state.part === "Context") {
            // The line of growth is drawn by the view, from row.contexts.
            const counts = [["cacheRead", "Read from cache"], ["cacheWrite", "Written to cache"], ["output", "Written by the model"], ["input", "New input"]];
            return [`How much ${row.name} had in mind at each request.`,
                [num(short(row.context), atEnd(row)), numOf(short(row.requests), "request")],
                counts.map(([key, label]) => infoRow(key, label, { end: row.tokens ? `${short(row.tokens[key])} ${token(row.tokens[key])}` : UNKNOWN })), ""];
        }
        if (state.part === "Files") {
            const files = row.files || [];
            const notes = [];
            if (files.some((f) => f.label === "inferred"))
                notes.push("The list may be incomplete.");
            notes.push(FILE_NAMES);
            const shared = new Map(sharedEdits(overview).map((s) => [s.file, s.by]));
            const others = (f) => f.edited ? (shared.get(f.file) || []).filter((b) => b.agent !== row.id) : [];
            return [usedBy, [num(row.files ? files.length : UNKNOWN, row.files && files.length === 1 ? "file" : "files")],
                files.map((f) => infoRow(`file ${f.file}`, `file ${f.file}`, {
                    text: usedWords(f) + alsoEdited(overview, others(f)),
                    end: `first in step ${f.first}`, go: toStep(f.first),
                })), notes.join(" ")];
        }
        if (state.part === "Skills") {
            const skills = row.skills || [];
            return [usedBy, [num(row.skills ? skills.length : UNKNOWN, row.skills && skills.length === 1 ? "skill used" : "skills used")],
                skills.map((s) => infoRow(s.skill, s.skill, { text: times(s.uses), end: `first in step ${s.first}`, go: toStep(s.first) })), ""];
        }
        if (state.part === "Errors") {
            const errors = row.errors || [];
            const failed = failedOf(row);
            const calls = callsOf(row);
            const nums = [failedNum(short(failed), [row])];
            if (calls && failed !== null && (failed || !unknownOf(row)))
                nums.push(num(percent(failed / calls), "of all calls"));
            nums.push(...apiNums(apiOf(row)));
            const sentence = errors.some((e) => e.tool === null) ? `Failed calls and API errors of ${row.name}.` : `Calls of ${row.name} that failed.`;
            return [sentence, nums, errors.map((e) => infoRow(`${row.id}/${e.n}`, `Step ${e.n}`, {
                text: e.tool === null ? "API error" : `${e.tool} failed`, end: when(e.start), tone: "bad", go: toStep(e.n),
            })), ""];
        }
        const checks = row.checks || [];
        const count = (ok) => row.checks ? checks.filter((c) => c.ok === ok).length : UNKNOWN;
        const nums = [num(count(true), "passed"), num(count(false), "failed")];
        if (row.checks && count(null))
            nums.push(num(count(null), "result unknown"));
        return [`Tests, builds and lint runs by ${row.name}.`, nums, checks.map((c) => infoRow(`${row.id}/${c.n}`, `Step ${c.n}`, {
            text: `${c.kind} ${c.ok === true ? "passed" : c.ok === false ? "failed" : "result unknown"}`,
            end: when(c.start), tone: c.ok === false ? "bad" : "plain", go: toStep(c.n),
        })), ""];
    }

    function partDetails(data, state, row) {
        const [sub, nums, rows, note] = partContent(data, state, row);
        const d = details(state.part, sub, { nums, rows, note, back: backTo(state, row.name, { agent: row.id }) });
        return paged(d, state, row.id);
    }

    function boxAmount(box, state) {
        if (box.value === null)
            return UNKNOWN;
        if (state.measure === "tokens")
            return short(box.value);
        return amount({ ms: box.value, about: box.about, missing: box.missing, isTool: box.kind === "tool" });
    }
    // How long a box or a block is, in words.
    function lengthOf(box, isTokens) {
        if (box.value === null)
            return UNKNOWN;
        if (box.value === 0 && (isTokens || !box.missing))
            return "no work";
        return isTokens ? many(box.value, "token")
            : amount({ ms: box.value, about: box.about, missing: box.missing, isTool: box.kind === "tool" });
    }
    function boxEnd(box, state, all) {
        const value = lengthOf(box, state.measure === "tokens");
        return all && box.value ? `${value}, ${percent(box.value / all)}` : value;
    }
    const hasStarted = (box) => (box.kind === "agent" || box.kind === "group")
        && box.children.some((c) => c.agents.some((id) => !box.agents.includes(id)));
    const whoStarted = (box) => `with the agents ${box.agents.length === 1 ? "it" : "they"} started`;
    // A row's time and bar hold the agents started too, while the box's own page says its own time first.
    // isWhole: these words are never to be cut.
    const boxRow = (box, state, all, o) => infoRow(box.key, box.label, {
        end: boxEnd(box, state, all), bar: box.value && all ? box.value / all : null,
        tone: box.failed || box.apiErrors ? "bad" : "plain", go: stateOf(state, { view: "flame", part: box.key }),
        ...(hasStarted(box) ? { text: whoStarted(box), isWhole: true } : {}), ...o,
    });
    const parentOf = (box, key) => box.children.some((c) => c.key === key) ? box
        : box.children.reduce((found, c) => found || parentOf(c, key), null);
    // A list of boxes goes longest first, unknown last; equals keep the tree's order. The drawing doesn't move.
    const bySize = (boxes) => [...boxes].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    const holdsAgents = (box) => box.kind === "agent" || box.kind === "group" || box.kind === "small";

    function flameOverview({ overview, box: root }, state) {
        const isTime = state.measure !== "tokens";
        const nums = [];
        if (isTime) {
            nums.push(...clockNums(overview));
            if (overview.time.waitingForYou > 0)
                nums.push(num(spent(overview.time.waitingForYou), "waiting for you"));
            if (overview.time.unknown > 0)
                nums.push(num(spent(overview.time.unknown), UNKNOWN));
        }
        else {
            const cached = overview.agents.map((a) => a.tokens ? a.tokens.cacheRead : null);
            nums.push(num(root.value === null ? UNKNOWN : short(root.value), `new ${token(root.value)}`), num(counted(cached), "read from cache"));
        }
        const rows = [...bySize(root.children).map((b) => boxRow(b, state, root.value)),
            ...root.tools.map((b) => boxRow(b, state, root.value, { text: "all agents" }))];
        const sub = isTime ? "Where the time went. Wider means longer." : "Where the tokens went. Wider means more.";
        const tokens = overview.agents.map((a) => a.tokens ? a.tokens.cacheRead : null);
        const some = !isTime && isPartly(tokens) ? SOME : "";
        return paged(details("Flame graph", sub, { nums, rows, note: noted(sessionNotes(overview, !isTime), some) }), state, null);
    }

    function boxSentence(overview, box, owner) {
        if (box.kind === "model")
            return "Thinking, writing and waiting for the answer. This includes network delays and retries.";
        if (box.kind === "tool")
            return `Time ${owner} spent in ${box.label}. This may include waiting for your permission.`;
        // Custom agents without a shown name may be of different types.
        if (box.kind === "group")
            return box.label.startsWith("custom agent ") ? `${box.agents.length} custom agents.` : `${box.agents.length} agents of the same type.`;
        if (box.kind === "small")
            return "Too small to show one by one.";
        if (box.kind === "agent")
            return agentSentence(overview, rowOf(overview, box.agents[0]));
        return { input: "New input, not read from the cache.", "cache write": "Tokens written to the cache.", output: "Tokens written by the model." }[box.kind] || "";
    }

    function boxDetails(data, state) {
        const { flame, overview, box: root } = data;
        const box = state.part && state.part !== "all" ? flameApi().findBox(root, state.part) : null;
        if (!box)
            return flameOverview(data, state);
        const parent = parentOf(root, box.key) || root;
        const isTime = state.measure !== "tokens";
        const ownerKey = box.key.slice(0, box.key.lastIndexOf("/"));
        const owner = ownerKey === "all" ? "all agents" : (flameApi().findBox(root, ownerKey) || {}).label;
        const isWorker = box.kind === "agent" || box.kind === "group";
        const members = new Set(box.agents);
        const counts = overview.agents.filter((a) => members.has(a.id));
        // A box with agents below it says its own numbers; only its share, like its width, holds theirs too.
        const isStarter = hasStarted(box);
        const shown = isStarter ? { ...box, value: box.own, about: counts.some((a) => a.time && a.time.about),
            missing: counts.some((a) => isTime ? !a.time || a.time.missing : !a.tokens) } : box;
        const value = isStarter && isTime && counts.length === 1 ? worked(counts[0])
            : isTime && isWorker && shown.value === 0 && !shown.missing ? "no work" : boxAmount(shown, state);
        const nums = [num(value, !isTime ? token(shown.value) : isWorker ? "worked" : "in total")];
        if (box.share !== null) {
            const of = isTime ? "of all work" : "of all tokens";
            nums.push(num(percent(box.share), isStarter ? `${of}, ${whoStarted(box)}` : of));
        }
        // A small box says calls only where they apply: not for tokens, and not for replies alone.
        if (box.kind === "small" ? isTime && box.calls !== null : isTime || holdsAgents(box))
            nums.push(numOf(short(box.calls), box.kind === "model" ? "reply" : "tool call"), failedNum(short(box.failed),
                box.kind === "model" ? [] : counts, box.kind === "tool" ? box.label : undefined), ...apiNums(box.apiErrors));

        let rows;
        let owners;
        if (box.kind === "model" || box.kind === "tool") {
            owners = new Set(box.steps.map((s) => s.agent));
            rows = box.steps.map((s) => infoRow(`${s.agent}/${s.n}`,
                owners.size > 1 ? `${nameOf(overview, s.agent)}, step ${s.n}` : `Step ${s.n}`, {
                    end: `${spent(s.own)}${s.failed ? ", failed" : ""}`, wrong: s.failed ? "failed" : "", bar: box.value ? s.own / box.value : null,
                    tone: s.failed ? "bad" : "plain", go: stateOf(state, { view: "steps", agent: s.agent, step: s.n }),
                }));
        }
        else {
            // Its own parts first, then the agents in it.
            const inner = box.children.filter(holdsAgents).map((b) => ({ box: b }));
            owners = new Set(box.children.flatMap((b) => b.agents));
            // The members of a group have no box of their own: each opens as an agent.
            if (box.kind === "group") {
                const stretches = new Map(flame.agents.map((a) => [a.id, a]));
                for (const id of box.agents) {
                    owners.add(id);
                    // Only its own stretches: totalsOf reads all it is given, once per member.
                    const one = flameApi().totalsOf({ ...flame, agents: stretches.has(id) ? [stretches.get(id)] : [] },
                        { agents: [rowOf(overview, id)] }, state.measure);
                    inner.splice(inner.length, 0, { box: one, o: { key: id, label: nameOf(overview, id), go: stateOf(state, { agent: id }) } });
                }
            }
            inner.sort((a, b) => (b.box.value ?? -1) - (a.box.value ?? -1));
            rows = [...bySize(box.children.filter((b) => !holdsAgents(b))).map((b) => ({ box: b })), ...inner]
                .map((r) => boxRow(r.box, state, root.value, r.o));
        }
        // Which of its counts leave an agent out.
        const isSome = holdsAgents(box) && (isTime ? box.calls !== null && (isPartly(counts.map(callsOf)) || isPartly(counts.map(failedOf)))
            : box.value !== null && box.missing);
        const d = details(box.label, boxSentence(overview, box, owner), {
            nums, rows, note: noted(sessionNotes(overview, !isTime), isSome ? SOME : ""),
            back: backTo(state, parent === root ? "Flame graph" : parent.label, { view: "flame", part: parent === root ? "" : parent.key }),
        });
        return paged(d, state, owners.size === 1 ? [...owners][0] : null);
    }

    const barWords = (bar) => bar.doing === "model" ? "thinking" : bar.doing === "both" ? "thinking and tools" : bar.tool || "several tools";
    // The work inside the bar: one joined over a wait spans more.
    const barTitle = (bar, name) => `${name}, ${amount({ ms: bar.own ?? bar.ms, about: bar.about })} of ${barWords(bar)}`;

    // The line below the graph while a bar is pointed at.
    function barLine(bar, name) {
        const calls = bar.calls ? `, ${many(bar.calls, "call")}` : "";
        const failed = bar.failed ? `, ${bar.failed} failed` : "";
        return `${barTitle(bar, name)}${calls}${failed}, from ${at(bar.start)} to ${at(bar.start + bar.ms)}`;
    }
    // The line below the graph while Play runs.
    function atWork(ms, ids, overview) {
        const who = ids.length > 2 ? `${ids.length} agents at work` : ids.map((id) => nameOf(overview, id)).join(", ");
        const { time, agents } = overview;
        const isUnsure = overview.hidden > 0 || time.unknown > 0 || time.missing || agents.some((a) => !a.time);
        return `${at(ms)}: ${who || (isUnsure ? "no agent seen at work" : "nobody at work")}`;
    }

    // Says whether a stretch touches one of these. They are joined once, so each question is a binary search.
    function touching(stretches) {
        const joined = [];
        for (const [from, to] of stretches.map((s) => [s.start, s.start + Math.max(s.ms, 1)]).sort((a, b) => a[0] - b[0])) {
            const last = joined[joined.length - 1];
            if (last && from < last[1])
                last[1] = Math.max(last[1], to);
            else
                joined.push([from, to]);
        }
        return ({ start, ms }) => {
            let low = 0, high = joined.length;
            while (low < high) {
                const middle = (low + high) >> 1;
                if (joined[middle][1] > start)
                    high = middle;
                else
                    low = middle + 1;
            }
            return low < joined.length && joined[low][0] < start + ms;
        };
    }

    function timelineDetails({ flame, overview, trace, line }, state) {
        const found = /^(.+)@(\d+)$/.exec(state.part);
        const bar = found && flameApi().barOf(line, found[1], Number(found[2]));
        if (!bar) {
            const { time } = overview;
            const clock = amount({ ms: time.clock, about: time.about, missing: time.missing });
            const waited = time.waitingForYou > 0 ? spent(time.waitingForYou) : null;
            const sentence = clock === UNKNOWN
                ? `How long the agents worked is unknown.${waited ? ` They waited ${waited} for you.` : ""}`
                : `Agents worked for ${clock}${waited ? ` and waited ${waited} for you` : ""}.`;
            // The gaps of the graph that no wait for you explains have their length here.
            const idle = line.waits.filter((w) => w.what === "nobody worked" || w.what === "no agent seen");
            const isUnseen = overview.hidden > 0 || idle.some((w) => w.what === "no agent seen");
            const gaps = idle.length ? `${isUnseen ? "No agent was seen at work" : "Nobody worked"} for ${spent(total(idle.map((w) => w.ms)))}.` : "";
            const unknown = time.unknown > 0 ? `${spent(time.unknown)} is unknown.` : "";
            return details("Timeline", noted(sentence, gaps, unknown), {});
        }
        const id = found[1];
        const segments = flame.agents.find((a) => a.id === id).segments;
        // By the bar's own stretches: a bar joined over a wait spans time when it did nothing.
        const isDuring = touching(bar.segments.map((i) => segments[i]));
        const atOnce = new Set(flame.agents.filter((a) => a.id !== id
            && (a.segments || []).some((s) => (s.doing === "model" || s.doing === "tool") && isDuring(s))).map((a) => a.id));
        const others = overview.agents.map((a) => a.id).filter((o) => atOnce.has(o));
        // "unknown" only for an unknown stretch during the bar. A hidden agent, or one without times, has no stretch
        // to point at: then only what was seen is said.
        const rest = flame.agents.filter((a) => a.id !== id && !atOnce.has(a.id));
        const isUnknown = rest.some((a) => (a.segments || []).some((u) => u.doing === "unknown" && isDuring(u)));
        const isUnseen = overview.hidden > 0 || overview.agents.some((a) => a.id !== id && !a.time) || rest.some((a) => !a.segments);
        const names = others.length > 3 ? `${others.length} other agents` : andList(others.map((o) => nameOf(overview, o)));
        const who = isUnknown ? (names ? `${names}. Others unknown` : UNKNOWN) : names || (isUnseen ? "no other agent seen" : "nobody else");
        const traced = new Map((trace && trace.agent === id && trace.steps || []).map((s) => [s.n, s]));
        const lengths = new Map();
        for (const s of segments) {
            const { n } = s;
            lengths.set(n, (lengths.get(n) || 0) + s.ms);
        }
        const rows = bar.steps.map((n) => {
            const step = traced.get(n);
            const ms = step ? step.ms : lengths.get(n) || 0;
            return infoRow(`${id}/${n}`, `Step ${n}`, {
                text: step ? didOf(step, overview, id) : "", end: ms === null ? "" : spent(ms),
                tone: step && (step.outcome === "failed" || step.type === "error") ? "bad" : "plain",
                go: stateOf(state, { view: "steps", agent: id, step: n }),
            });
        });
        const d = details(barTitle(bar, nameOf(overview, id)), `At the same time: ${who}.`, {
            rows, back: backTo(state, "Timeline", { view: "timeline" }),
        });
        return paged(d, state, id);
    }

    function stepsDetails({ flame, overview, trace }, state) {
        const id = state.agent || "main";
        const title = `Steps of ${nameOf(overview, id)}`;
        const back = backTo(state, nameOf(overview, id), { agent: id });
        const toggle = (n) => stateOf(state, { view: "steps", agent: state.agent, step: state.step === n ? 0 : n, only: state.only, at: state.at });
        const stepRow = (n, o) => infoRow(`${id}/${n}`, String(n), { go: toggle(n), ...o });
        // A step that waits shows no time: it was not this agent's work.
        const lengthWords = (tool, ms) => ms === null || WAITING.includes(tool) ? "" : spent(ms);
        if (!trace || trace.agent !== id) {
            // Not there yet: numbers and times only.
            const lengths = new Map();
            for (const s of (flame.agents.find((a) => a.id === id) || {}).segments || [])
                if (s.n !== null)
                    lengths.set(s.n, { tool: s.tool, ms: (lengths.has(s.n) ? lengths.get(s.n).ms : 0) + s.ms });
            const rows = [...lengths].sort((a, b) => a[0] - b[0]).map(([n, { tool, ms }]) => stepRow(n, { end: lengthWords(tool, ms) }));
            return details(title, "", { rows, back });
        }
        if (!trace.steps)
            return details(title, "Its steps are unknown.", { back });
        const failed = trace.steps.filter((s) => s.outcome === "failed").length;
        const api = trace.steps.filter((s) => s.type === "error").length;
        // A call whose result isn't known may have failed.
        const none = trace.steps.some((s) => s.outcome === "unknown") ? "none known to have failed" : "none failed";
        const rows = trace.steps.filter((s) => state.only !== "failed" || isFailed(s)).map((s) => stepRow(s.n, {
            text: didOf(s, overview, id), end: lengthWords(s.tool, s.ms), tone: isFailed(s) ? "bad" : "plain",
        }));
        return details(title, `${many(trace.steps.length, "step")}, ${failed ? `${failed} failed` : none}${api ? `, ${many(api, "API error")}` : ""}.`, { rows, back });
    }

    function detailsOf(data, state) {
        if (state.view === "flame")
            return boxDetails(data, state);
        if (state.view === "timeline")
            return timelineDetails(data, state);
        if (state.view === "steps")
            return stepsDetails(data, state);
        const row = state.agent ? rowOf(data.overview, state.agent) : null;
        if (!row) {
            const part = sharedPart(data.overview, state.part);
            if (!part)
                return sessionDetails(data, state);
            return (part === "files" ? sharedList : sharedFile)(data.overview, { ...state, agent: null, part });
        }
        return PARTS.some(([key]) => key === state.part) ? partDetails(data, state, row) : agentDetails(data, state, row);
    }

    // ---- the small sentences ----

    const status = (overview) => `${overview.session.running ? "running" : "not running"}, ${many(overview.agents.length, "agent")}`;
    // Behind the "i": it shows when this is not empty.
    const info = (overview) => overview.hidden > 0
        ? [...overview.notices, `${many(overview.hidden, "agent")} ${overview.hidden === 1 ? "is" : "are"} hidden by your settings.`]
        : [...overview.notices];
    const turn = (n) => `Turn ${n}`;

    // ---- what was open, after a rebuild ----

    const onClock = (side, start) => start === null || side.overview.startedAt === null ? null : Date.parse(side.overview.startedAt) + start;

    // The same thing among the fresh ones. An entry is [number, time on the clock, ...what else makes it itself].
    function match(old, fresh, number) {
        const mine = old.find((e) => e[0] === number);
        if (!mine)
            return null;
        const likeness = (e) => JSON.stringify(e.slice(1));
        const like = likeness(mine);
        const same = fresh.filter((e) => likeness(e) === like).map((e) => e[0]);
        if (mine[1] === null)
            return same.includes(number) ? number : null;
        const equals = old.filter((e) => likeness(e) === like).map((e) => e[0]);
        if (same.length !== equals.length && same.includes(number))
            return number;
        const found = same[equals.indexOf(number)];
        return found === undefined ? null : found;
    }

    function carry(state, old, fresh) {
        if (old.overview.revision === fresh.overview.revision)
            return { state, isGone: false };
        const agents = (side) => side.overview.agents.map((a) => [a.id, onClock(side, a.start), a.agentType]);
        const before = agents(old);
        const after = agents(fresh);
        const agent = (id) => id === "main" ? "main" : match(before, after, id);
        const next = { ...state };
        let isGone = false;
        const lost = (o) => { Object.assign(next, o); isGone = true; };
        const to = state.agent === null ? "main" : agent(state.agent);
        // A file page of the Agents view. File numbers are kept while a program runs.
        const files = state.view === "agents" && state.agent === null ? sharedPart(fresh.overview, state.part) : null;
        if (files !== null) {
            if (files !== state.part)
                lost({ part: files });
        }
        else if (to === null)
            lost({ agent: null, part: "", step: 0 });
        else {
            if (state.agent !== null)
                next.agent = to;
            const bar = state.view === "timeline" && /^(.+)@(\d+)$/.exec(state.part);
            if (bar) {
                const owner = agent(bar[1]);
                const segments = (side, id) => ((side.flame.agents.find((a) => a.id === id) || {}).segments || [])
                    .map((s, i) => [i, onClock(side, s.start), s.doing, s.tool]);
                const i = owner === null ? null : match(segments(old, bar[1]), segments(fresh, owner), Number(bar[2]));
                if (i === null)
                    lost({ part: "" });
                else
                    next.part = `${owner}@${i}`;
            }
            else {
                // Block paths and box keys hold agent ids.
                let isWhole = true;
                const part = state.part.replace(/agent-\d+/g, (id) => agent(id) || (isWhole = false, id));
                if (isWhole)
                    next.part = part;
                else
                    lost({ part: "" });
            }
            if (state.step) {
                // Both traces must be the ones of this agent.
                const steps = (side, id) => (side.trace && side.trace.agent === id && side.trace.steps || [])
                    .map((s) => [s.n, onClock(side, s.start), s.type, s.tool]);
                const n = match(steps(old, state.agent || "main"), steps(fresh, to), state.step);
                if (n === null)
                    lost({ step: 0 });
                else
                    next.step = n;
            }
        }
        if (isGone)
            next.at = 0;
        return { state: next, isGone };
    }

    const api = {
        spent, at, amount, short, many, percent, modelWords, didOf, meaning, bits, links, carry, partsOf, detailsOf,
        status, info, turn, barLine, atWork, GONE,
        SAYS, WAITING, isFailed, tip, lengthOf, cutName, nameParts, PAGE,
        sharedEdits, sharedPart, callsOf, failedOf, apiOf, unknownOf, counted, isPartly, SOME,
    };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphWords = api;
})();
