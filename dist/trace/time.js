"use strict";
// Who had each moment of one agent's time: section 2 of the trace contract. Pure, and it knows no log format.

// The calls that wait, by tool label. All other calls are tools.
const WAITING = { Agent: "waiting for agents", Task: "waiting for agents", AskUserQuestion: "waiting for you",
    ExitPlanMode: "waiting for you" };
// A call without a result is not guessed across one of these.
const BOUNDARY = new Set(["prompt", "notice", "cut"]);

// A real log needs far less: this is the last net against a log made to be slow.
const MAX_WORK = 2e7;
// A notice comes whether or not the model is working. Past this long a silence before one, nothing shows that it was.
const MAX_SILENT_MS = 10 * 60 * 1000;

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

// The first index from 0 to length that isAfter holds for; it holds for every later one too.
function firstIndex(length, isAfter) {
    let low = 0;
    let high = length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (isAfter(middle))
            high = middle;
        else
            low = middle + 1;
    }
    return low;
}

// Where each call ends: { stop, end }, or { lostUntil } when its length is unknown. moments are in order.
function endings(moments, running, now) {
    // From each place: the next boundary and the next reply; and for each reply the next one of another request.
    const boundaries = new Array(moments.length + 1).fill(-1);
    const replies = new Array(moments.length + 1).fill(-1);
    const others = new Array(moments.length).fill(-1);
    for (let i = moments.length - 1; i >= 0; i--) {
        const { kind, request } = moments[i];
        boundaries[i] = BOUNDARY.has(kind) ? i : boundaries[i + 1];
        replies[i] = kind === "reply" ? i : replies[i + 1];
        if (kind === "reply") {
            const next = replies[i + 1];
            others[i] = next === -1 || moments[next].request !== request ? next : others[next];
        }
    }
    return (call) => {
        if (call.result)
            return { stop: Math.max(call.result.at, call.start), end: "known" };
        const after = firstIndex(moments.length, (i) => byPlace(moments[i].at - call.start, moments[i], call) > 0);
        const boundary = boundaries[after] === -1 ? null : boundaries[after];
        let reply = replies[after];
        if (reply !== -1 && moments[reply].request === call.request)
            reply = others[reply];
        if (reply !== -1) {
            return boundary === null || boundary > reply ? { stop: moments[reply].at, end: "guessed" }
                : { lostUntil: moments[boundary].at };
        }
        const last = moments[moments.length - 1].at;
        // A boundary ends the wait in a running session too.
        if (boundary !== null)
            return { lostUntil: moments[boundary].at };
        return running ? { stop: Math.max(now, last), end: "running" } : { lostUntil: last };
    };
}

// Is a call still open: no result, and nothing logged after it that ends it?
function hasOpenCall({ moments, calls }) {
    if (!moments.length)
        return false;
    const endOf = endings(inOrder(moments, calls), true, 0);
    return calls.some((c) => c.start !== null && !c.result && endOf(c).end === "running");
}

// A Fenwick tree over 0 to length - 1: add to one place, sum the places up to one, or find the place of the nth unit.
function tree(length) {
    const sums = new Array(length + 1).fill(0);
    let top = 1;
    while (top * 2 <= length)
        top *= 2;
    return {
        add(at, value) {
            for (let i = at + 1; i <= length; i += i & -i)
                sums[i] += value;
        },
        upTo(at) {
            let sum = 0;
            for (let i = at + 1; i > 0; i -= i & -i)
                sum += sums[i];
            return sum;
        },
        placeOf(nth) {
            let at = 0;
            let left = nth;
            for (let step = top; step > 0; step >>= 1) {
                if (at + step <= length && sums[at + step] < left) {
                    at += step;
                    left -= sums[at];
                }
            }
            return at;
        },
    };
}

// The open tools share time. An interval costs the same however many are open: each is given the difference between
// what every open tool has had when it closes and when it opened.
function sharing(length) {
    const open = tree(length); // 1 for each open tool, by its place in start order
    const extra = tree(length + 1); // the ms left over, as differences between neighbours
    let each = 0;
    const had = (at) => each + extra.upTo(at);
    return {
        count: 0,
        open(c) {
            this.count += 1;
            open.add(c.at, 1);
            c.own = -had(c.at);
        },
        close(c) {
            this.count -= 1;
            open.add(c.at, -1);
            c.own += had(c.at);
        },
        give(ms) {
            each += Math.floor(ms / this.count);
            const left = ms % this.count;
            if (left > 0) {
                extra.add(0, 1);
                extra.add(open.placeOf(left) + 1, -1);
            }
        },
        // What an open call gets of ms that is about to be given.
        shareOf(c, ms) {
            return Math.floor(ms / this.count) + (open.upTo(c.at) <= ms % this.count ? 1 : 0);
        },
    };
}

// What an interval without any call was. idle: no reply since the last one that finished, or since an interruption.
// isCut: main was interrupted and nothing has happened since. below: the log is not main's.
function answer({ state, finished, idle, isCut, isNoticed, below }, closing, isTail, ms) {
    // The stretch up to now of a running agent (isTail) ends with no row.
    const waits = below ? "waiting for agents" : "waiting for you";
    if (!isTail && isCut && (closing.kind === "prompt" || closing.kind === "notice"))
        return closing.kind === "prompt" ? "waiting for you" : "waiting for agents";
    // The summary of a compaction: the model did nothing for the reply before it.
    if (!isTail && idle && closing.kind === "other")
        return waits;
    if (state === "owed") {
        // Messages can be logged for an agent that has finished; until it replies, silence is not its work.
        if (!isTail && idle && closing.kind === "prompt")
            return "waiting for you";
        // A running agent's last stretch counts as ending with a notice when a notice was the last thing logged.
        if (idle && (isTail ? isNoticed : closing.kind === "notice") && ms > MAX_SILENT_MS)
            return "waiting for agents";
        return isTail || closing.kind === "reply" || closing.kind === "cut" || (closing.kind === "notice" && ms <= MAX_SILENT_MS)
            ? "model" : "unknown";
    }
    if (state !== "finished")
        return "unknown";
    if (closing.kind === "prompt")
        return "waiting for you";
    if (closing.kind === "notice")
        return "waiting for agents";
    // After a report any reply is its last words; else only one of the request that finished.
    return closing.kind === "reply" && (finished === null || closing.request === finished) ? "model" : "unknown";
}

// Joins an interval to the one before when they touch.
function join(list, next, isSame) {
    const last = list[list.length - 1];
    if (last && last.start + last.ms === next.start && isSame(last))
        last.ms += next.ms;
    else
        list.push(next);
}

// null when the work would pass maxWork: moments, calls, and the hidden tools open in each interval.
function sweep({ now, running, below = false, moments, calls }, maxWork = MAX_WORK) {
    let work = moments.length + calls.length;
    if (work > maxWork)
        return null;
    const rows = inOrder(moments, calls);
    const times = rows.map((m) => m.at).filter((at, i, all) => at !== all[i - 1]);
    const replies = rows.filter((m) => m.kind === "reply");
    // One for each call that gets a segment.
    const timed = new Map();
    const lost = [];
    let missing = false;
    const endOf = endings(rows, running, now);
    for (const call of calls) {
        const found = call.start === null || !rows.length ? null : endOf(call);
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

    pending.forEach((c, at) => {
        c.at = at;
        c.isTool = !WAITING[c.call.tool];
        c.isOpen = false;
    });
    const closing = [...pending].sort((a, b) => a.stop - b.stop);
    const tools = sharing(pending.length);
    const waiting = []; // the open waiting calls in start order, and some that have closed since
    let head = 0; // the first of them that may still be open
    let hidden = []; // the open tools that make no segment
    let openWaiting = 0;

    let state = "none";
    let finished = null;
    let idle = false;
    let isCut = false;
    let isNoticed = false; // the last prompt, notice, result or reply was a notice
    let lostUntil = -Infinity;
    let stop = times.length ? times[times.length - 1] : null;
    let row = 0;
    let begun = 0;
    let closed = 0;
    let gone = 0;
    let reply = 0;
    for (let i = 0; i < times.length; i++) {
        const from = times[i];
        for (; begun < pending.length && pending[begun].start <= from; begun++) {
            const c = pending[begun];
            if (c.stop <= from)
                continue;
            c.isOpen = true;
            if (c.isTool) {
                tools.open(c);
                if (c.call.hidden)
                    hidden.push(c);
            }
            else {
                openWaiting += 1;
                waiting.push(c);
            }
        }
        for (; closed < closing.length && closing[closed].stop <= from; closed++) {
            const c = closing[closed];
            if (!c.isOpen)
                continue;
            c.isOpen = false;
            if (c.isTool)
                tools.close(c);
            else
                openWaiting -= 1;
        }
        for (; gone < lost.length && lost[gone].start <= from; gone++)
            lostUntil = Math.max(lostUntil, lost[gone].until);
        for (; row < rows.length && rows[row].at === from; row++) {
            const { kind, request, finishes } = rows[row];
            if (kind !== "cut" && kind !== "other")
                isNoticed = kind === "notice";
            if (kind === "reply") {
                state = finishes && !tools.count && !openWaiting ? "finished" : "owed";
                finished = request;
                idle = state === "finished";
                isCut = false;
            }
            else if (kind === "result" && finishes && !tools.count && !openWaiting) {
                state = "finished";
                finished = null;
                idle = true;
                isCut = false;
            }
            else if (kind === "prompt" || kind === "notice" || kind === "result") {
                state = "owed";
                isCut = false;
            }
            else if (kind === "cut" && !below) {
                idle = true;
                isCut = true;
            }
        }

        const isTail = i === times.length - 1;
        if (isTail && !(running && now > from && (tools.count || openWaiting || (state === "owed" && !isCut))))
            break;
        const to = isTail ? now : times[i + 1];
        const ms = to - from;
        const end = isTail ? "running" : "known";
        stop = to;

        if (tools.count) {
            if (hidden.length) {
                hidden = hidden.filter((c) => c.isOpen);
                work += hidden.length;
                if (work > maxWork)
                    return null;
                for (const c of hidden)
                    stretch("waiting for agents", from, tools.shareOf(c, ms), null, end);
            }
            tools.give(ms);
            continue;
        }
        if (openWaiting) {
            while (!waiting[head].isOpen)
                head += 1;
            const c = waiting[head];
            c.own += ms;
            if (c.call.hidden)
                stretch("waiting for agents", from, ms, null, end);
            else if (WAITING[c.call.tool] === "waiting for you")
                waited(from, ms);
            continue;
        }
        const doing = lostUntil > from ? "unknown" : answer({ state, finished, idle, isCut, isNoticed, below }, rows[row], isTail, ms);
        while (reply < replies.length && replies[reply].at < to)
            reply++;
        stretch(doing, from, ms, doing === "model" && reply < replies.length ? replies[reply].n : null, end);
        if (doing === "waiting for you")
            waited(from, ms);
    }

    for (const c of pending) {
        if (c.isTool && c.isOpen)
            tools.close(c);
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

module.exports = { sweep, hasOpenCall };
