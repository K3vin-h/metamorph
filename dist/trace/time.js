"use strict";
// Who had each moment of one agent's time: section 2 of the trace contract. Pure, and it knows no log format.

// The calls that wait, by tool label. All other calls are tools.
const WAITING = { Agent: "waiting for agents", Task: "waiting for agents", AskUserQuestion: "waiting for you",
    ExitPlanMode: "waiting for you" };
// A call without a result is not guessed across one of these.
const BOUNDARY = new Set(["prompt", "notice", "cut"]);

const byPlace = (at, a, b) => at || a.order[0] - b.order[0] || a.order[1] - b.order[1];
const byTime = (a, b) => byPlace(a.at - b.at, a, b) || (a.isAfter || 0) - (b.isAfter || 0);

// A result earlier than its call counts at the call's start, right after the call.
function inOrder(moments, calls) {
    const early = new Map(calls.filter((c) => c.start !== null && c.result && c.result.at < c.start)
        .map((c) => [String(c.result.order), c]));
    return moments.map((m) => {
        const call = m.kind === "result" && early.get(String(m.order));
        return call ? { ...m, at: call.start, order: call.order, isAfter: 1 } : m;
    }).sort(byTime);
}

// Where a call ends: { stop, end }, or { lostUntil } when its length is unknown.
function endOf(call, moments, running, now) {
    if (call.result)
        return { stop: Math.max(call.result.at, call.start), end: "known" };
    let boundary = null;
    for (const m of moments) {
        if (byPlace(m.at - call.start, m, call) <= 0)
            continue;
        if (BOUNDARY.has(m.kind))
            boundary ??= m.at;
        else if (m.kind === "reply" && m.request !== call.request)
            return boundary === null ? { stop: m.at, end: "guessed" } : { lostUntil: boundary };
    }
    const last = moments[moments.length - 1].at;
    return running ? { stop: Math.max(now, last), end: "running" } : { lostUntil: boundary ?? last };
}

// What an interval without any call was.
function answer(state, finished, closing, isTail) {
    if (state === "owed")
        return isTail || closing.kind === "reply" || closing.kind === "notice" || closing.kind === "cut" ? "model" : "unknown";
    if (state !== "finished")
        return "unknown";
    if (closing.kind === "prompt")
        return "waiting for you";
    if (closing.kind === "notice")
        return "waiting for agents";
    return closing.kind === "reply" && closing.request === finished ? "model" : "unknown";
}

// Joins an interval to the one before when they touch.
function join(list, next, isSame) {
    const last = list[list.length - 1];
    if (last && last.start + last.ms === next.start && isSame(last))
        last.ms += next.ms;
    else
        list.push(next);
}

function sweep({ now, running, moments, calls }) {
    const rows = inOrder(moments, calls);
    const times = rows.map((m) => m.at).filter((at, i, all) => at !== all[i - 1]);
    const replies = rows.filter((m) => m.kind === "reply");
    // One for each call that gets a segment.
    const timed = new Map();
    const lost = [];
    let missing = false;
    for (const call of calls) {
        const found = call.start === null || !rows.length ? null : endOf(call, rows, running, now);
        if (found && found.end)
            timed.set(call, { ...found, start: call.start, order: call.order, call, own: 0 });
        else {
            missing = true;
            if (found)
                lost.push({ start: call.start, until: found.lostUntil });
        }
    }
    const pending = [...timed.values()].sort((a, b) => byPlace(a.start - b.start, a, b));
    lost.sort((a, b) => a.start - b.start);

    const stretches = [];
    const forYou = [];
    const stretch = (doing, start, ms, n, end) => join(stretches, { doing, tool: null, start, ms, own: 0, n, end },
        (last) => last.doing === doing && last.n === n && last.end === end);
    const waited = (start, ms) => join(forYou, { start, ms }, () => true);

    let state = "none";
    let finished = null;
    let open = [];
    let lostUntil = -Infinity;
    let stop = times.length ? times[times.length - 1] : null;
    let row = 0;
    let begun = 0;
    let gone = 0;
    let reply = 0;
    for (let i = 0; i < times.length; i++) {
        const from = times[i];
        open = open.filter((c) => c.stop > from);
        for (; begun < pending.length && pending[begun].start <= from; begun++)
            if (pending[begun].stop > from)
                open.push(pending[begun]);
        for (; gone < lost.length && lost[gone].start <= from; gone++)
            lostUntil = Math.max(lostUntil, lost[gone].until);
        for (; row < rows.length && rows[row].at === from; row++) {
            const { kind, request, finishes } = rows[row];
            if (kind === "reply") {
                state = finishes && !open.length ? "finished" : "owed";
                finished = request;
            }
            else if (kind === "prompt" || kind === "notice" || kind === "result") {
                state = "owed";
            }
        }

        const isTail = i === times.length - 1;
        if (isTail && !(running && now > from && (open.length || state === "owed")))
            break;
        const to = isTail ? now : times[i + 1];
        const ms = to - from;
        const end = isTail ? "running" : "known";
        stop = to;

        const tools = open.filter((c) => !WAITING[c.call.tool]);
        const takers = tools.length ? tools : open.slice(0, 1);
        if (takers.length) {
            const each = Math.floor(ms / takers.length);
            takers.forEach((c, at) => {
                const share = each + (at < ms % takers.length ? 1 : 0);
                c.own += share;
                if (c.call.hidden)
                    stretch("waiting for agents", from, share, null, end);
                else if (WAITING[c.call.tool] === "waiting for you")
                    waited(from, share);
            });
            continue;
        }
        const doing = lostUntil > from ? "unknown" : answer(state, finished, rows[row], isTail);
        while (reply < replies.length && replies[reply].at < to)
            reply++;
        stretch(doing, from, ms, doing === "model" && reply < replies.length ? replies[reply].n : null, end);
        if (doing === "waiting for you")
            waited(from, ms);
    }

    const made = new Map(pending.filter((c) => !c.call.hidden).map((c) => [c.call, { doing: WAITING[c.call.tool] || "tool",
        tool: c.call.tool, start: c.start, ms: c.stop - c.start, own: c.own, n: c.call.n, end: c.end }]));
    const segments = [...stretches.filter((s) => s.ms > 0).map((s) => ({ ...s, own: s.ms })), ...made.values()]
        .sort((a, b) => a.start - b.start || (a.n ?? Number.MAX_SAFE_INTEGER) - (b.n ?? Number.MAX_SAFE_INTEGER));
    const index = new Map(segments.map((s, i) => [s, i]));
    const callTimes = calls.map((call) => {
        const s = made.get(call);
        return s ? { n: call.n, ms: s.ms, own: s.own, end: s.end, segment: index.get(s) }
            : { n: call.n, ms: null, own: null, end: null, segment: null };
    });
    return { first: times.length ? times[0] : null, stop, segments, forYou: forYou.filter((w) => w.ms > 0), calls: callTimes,
        missing };
}

module.exports = { sweep };
