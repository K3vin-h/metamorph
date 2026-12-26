"use strict";
// Two sessions side by side: the same facts for both, never ranked. Runs in Node and as a plain browser script, after
// words.js. Never changes its input.
(() => {
    const words = globalThis.metamorphWords || require("./words.js");
    const { amount, short, many, percent, callsOf, failedOf, apiOf, unknownOf, counted, isPartly, SOME, SAYS } = words;
    const UNKNOWN = SAYS.unknown;
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const TYPE_ROWS = 8;
    const UNTYPED = "type not shown";
    const TOKENS = [["input", "new input"], ["cacheWrite", "written to cache"], ["output", "written by the model"],
        ["cacheRead", "read from cache"]];
    const TIMES = [["work", "of work", "work"], ["clock", "of clock time", "clock"],
        ["waiting", "waiting for you", "waitingForYou"], ["unknown", "unknown", "unknown"]];

    const total = (values) => values.reduce((a, b) => a + b, 0);
    const two = (n) => String(n).padStart(2, "0");
    const seen = (iso) => {
        const d = new Date(iso);
        return `first seen ${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
    };
    // The position leads, so two equal IDs and minutes stay apart.
    function headOf(overview, i) {
        const isUuid = overview && /^[0-9a-f]{8}-/i.test(overview.session.id);
        const id = isUuid ? overview.session.id.slice(0, 8) : `${i ? "second" : "first"} session`;
        const rest = overview ? [overview.startedAt && seen(overview.startedAt), overview.session.running && "running"] : [];
        return [i + 1, id, ...rest].filter(Boolean).join(", ");
    }

    // A time of 0 that is known is none, not "under 1 s".
    // `isTool`: work that isn't seen can only shorten a wait, so a wait is never "at least".
    const timeWords = (ms, about, missing, isTool) => ms === 0 && !missing ? "none" : amount({ ms, about, missing, isTool });
    const apiCount = (a) => a.errors ? apiOf(a) : null;
    const tokenCount = (key) => (a) => a.tokens ? a.tokens[key] : null;
    // What the counts are made of: one of these known for some agents and not for others is said in a note.
    const COUNTS = [callsOf, failedOf, apiCount, tokenCount("input")];
    const cell = (text, isBad = false) => ({ text, isBad });

    function failedCell({ agents }) {
        const calls = agents.map(callsOf);
        const failed = agents.map(failedOf);
        const count = total(failed.filter((n) => n !== null));
        const unknown = total(agents.map((a) => unknownOf(a) || 0));
        let text = counted(failed);
        // A share only when all calls and failures are known, and never "0%" over unknown outcomes.
        if (![...calls, ...failed].includes(null) && total(calls) && (count || !unknown))
            text += `, ${percent(count / total(calls))} of its calls`;
        else if (text !== UNKNOWN && !count && unknown)
            text += `, ${short(unknown)} unknown`;
        return cell(text, count > 0);
    }

    function apiCell({ agents }) {
        const api = agents.map(apiCount);
        return cell(counted(api), total(api.filter((n) => n !== null)) > 0);
    }

    const typeKey = (a) => a.id === "main" ? "main" : a.agentType || "";
    const workOf = (rows) => total(rows.map((a) => a.time ? a.time.work : 0));
    function typeCell(rows) {
        if (!rows.length)
            return cell("none");
        const missing = rows.some((a) => !a.time || a.time.missing);
        const about = rows.some((a) => a.time && a.time.about);
        const work = workOf(rows);
        const worked = work === 0 && !missing ? "no work" : amount({ ms: work, about, missing });
        return cell(`${short(rows.length)}, ${worked}`);
    }

    // main first, then the types with most work in both sessions together; ties by name, so sides don't decide the order.
    function typesOf(sides) {
        const work = new Map();
        for (const a of sides.flatMap((o) => o ? o.agents : []))
            work.set(typeKey(a), (work.get(typeKey(a)) || 0) + workOf([a]));
        const keys = [...work.keys()]
            .sort((a, b) => (b === "main") - (a === "main") || work.get(b) - work.get(a) || (a < b ? -1 : 1));
        const rows = keys.slice(0, TYPE_ROWS).map((key) => [`type:${key}`, key || UNTYPED,
            (o) => typeCell(o.agents.filter((a) => typeKey(a) === key))]);
        return { rows, more: keys.length - rows.length, isUntyped: work.has("") };
    }

    // [group, [[key, label, overview -> cell]]]
    function groupsOf(sides, types) {
        const hasUnknown = sides.some((o) => o && o.time.unknown > 0);
        return [
            ["Agents", [["agents", "agents", (o) => cell(short(o.agents.length))]]],
            ["Time", TIMES.filter(([key]) => key !== "unknown" || hasUnknown).map(([key, label, field]) =>
                [key, label, ({ time }) => cell(timeWords(time[field], time.about, time.missing, key === "waiting"))])],
            ["Tokens", TOKENS.map(([key, label]) =>
                [key, label, (o) => cell(counted(o.agents.map(tokenCount(key))))])],
            ["Errors", [["calls", "tool calls", (o) => cell(counted(o.agents.map(callsOf)))],
                ["failed", "failed calls", failedCell], ["api", "API errors", apiCell]]],
            ["Agents by type", types.rows],
        ].filter(([, rows]) => rows.length);
    }

    function notesOf(sides, types) {
        const notes = sides.flatMap((o, i) => !o ? [] : [
            o.hidden > 0 ? `Session ${i + 1}: Without ${many(o.hidden, "hidden agent")}.` : "",
            o.background > 0 ? `Session ${i + 1}: Background time isn't counted.` : "",
            COUNTS.some((of) => isPartly(o.agents.map(of))) ? `Session ${i + 1}: ${SOME}` : "",
        ]);
        const more = types.more ? `and ${types.more} more ${types.more === 1 ? "type" : "types"}` : "";
        const untyped = types.isUntyped ? "Agents whose type isn't shown may be of different types." : "";
        return [...notes, more, untyped].filter(Boolean);
    }

    // `a`, `b`: two overviews, or null for a session that isn't there: nothing is said of it.
    function compareOf(a, b) {
        const sides = [a, b];
        const heads = sides.map(headOf);
        const types = typesOf(sides);
        const groups = groupsOf(sides, types).map(([label, rows]) => ({
            label,
            rows: rows.map(([key, name, of]) => {
                const cells = sides.map((o) => o ? of(o) : cell(UNKNOWN));
                return { key, label: name, values: cells.map((c) => c.text), bad: cells.map((c) => c.isBad) };
            }),
        }));
        return { title: "Two sessions", sub: "The same facts for both, side by side.", heads, groups, notes: notesOf(sides, types) };
    }

    const api = { compareOf };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphSessions = api;
})();
