"use strict";
// One agent of an overview as the seven blocks of the chip. Runs in Node and as a plain browser script.
(() => {
    const MAX_MARKS = 60;
    const SLOT = 100 / MAX_MARKS; // fixed, so a quiet agent looks sparse
    const TOKENS_PER_LINE = 10000;
    const SHORT = 80;
    const LONG = 300;
    const ID = 255; // an id cut shorter could make two agents one
    const UNKNOWN = "unknown";
    const NOTES = { excluded: "Hidden by you", denied: "Blocked by your permission rules" };
    // The table in docs/contracts.md.
    const BLOCKS = [
        ["goal", "GOAL", [0, 0, 63, 16]],
        ["context", "CONTEXT", [0, 19, 31, 46]],
        ["skills", "SKILLS", [66, 0, 34, 30]],
        ["tools", "TOOLS", [34, 19, 29, 46]],
        ["files", "FILES", [66, 33, 34, 32]],
        ["errors", "ERRORS", [0, 68, 39, 32]],
        ["result", "RESULT", [42, 68, 58, 32]],
    ];

    // Log text is never trusted: one line, nothing that cannot be seen or reorders text, no tall stacks
    // of marks, cut by code points. Joined emoji may come apart.
    function text(value, max = SHORT) {
        if (typeof value !== "string")
            return null;
        const clean = value.slice(0, max * 4).replace(/\s+/g, " ")
            .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
            .replace(/(\p{M}{2})\p{M}+/gu, "$1").trim();
        if (!/[^\p{M} ]/u.test(clean))
            return null;
        const points = Array.from(clean);
        return points.length > max ? points.slice(0, max - 1).join("") + "…" : clean;
    }
    // Only the exact "main" is main: one that merely reads the same has no ID of its own.
    const idOf = (value) => {
        const id = text(value, ID);
        return id === "main" && value !== "main" ? null : id;
    };

    // One rule for long numbers, here and on the page: 1,234 reads 1.2k, and there is never a "1000k".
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
    const counted = (n, word) => `${short(n)} ${word}${n === 1 ? "" : "s"}`;

    const count = (n) => Number.isSafeInteger(n) && n >= 0 ? n : null;
    const list = (value) => Array.isArray(value) ? value.filter((x) => x && typeof x === "object") : null;
    const total = (numbers) => numbers.includes(null) ? null : numbers.reduce((sum, n) => sum + n, 0);

    // Anything but "open" is closed.
    const accessOf = (a) => a.access === "open" || a.access === "excluded" ? a.access : "denied";

    function agentsOf(overview) {
        const byId = new Map();
        for (const a of list(overview?.agents) || []) {
            const id = idOf(a.id);
            if (id !== null && !byId.has(id))
                byId.set(id, { ...a, id, parentId: idOf(a.parentId) });
        }
        return [...byId.values()];
    }

    // Agents whose ID can't be read, or reads the same as another's (agentsOf keeps one of those).
    const leftOut = (overview) => (Array.isArray(overview?.agents) ? overview.agents.length : 0)
        - agentsOf(overview).length;

    function labelOf(a) {
        if (a.id === "main")
            return "main";
        const name = (accessOf(a) === "open" && (text(a.description) || text(a.type))) || text(a.id) || a.id;
        // A subagent may not pass for main.
        const reads = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
        return reads === "main" ? `${name} (${a.id})` : name;
    }

    // How many conflicts and contradicted claims name each agent, counted once per overview.
    const named = new WeakMap();
    function namedIn(overview) {
        let counts = named.get(overview);
        if (counts)
            return counts;
        counts = new Map();
        const cleaned = new Map();
        const clean = (id) => {
            if (!cleaned.has(id))
                cleaned.set(id, idOf(id));
            return cleaned.get(id);
        };
        const add = (id) => counts.set(id, (counts.get(id) || 0) + 1);
        for (const conflict of list(overview.conflicts) || [])
            if (Array.isArray(conflict.agents))
                new Set(conflict.agents.map(clean)).forEach(add);
        for (const claim of list(overview.claims) || [])
            if (claim.verdict === "contradicted")
                add(clean(claim.agentId));
        named.set(overview, counts);
        return counts;
    }

    // null: the errors are not known, so neither is the number.
    function warningsOf(overview, a) {
        if (accessOf(a) !== "open")
            return 0;
        const errors = list(a.errors);
        return errors && errors.length + (namedIn(overview).get(a.id) || 0);
    }

    const round = (n) => Math.round(n * 100) / 100;
    const mark = (x, y, w, h, tone) => ({ x: round(x), y: round(y), w: round(w), h, tone, broken: tone === "failed" });
    const across = (i, tone) => mark(i * SLOT, 20, 1, 60, tone);
    const down = (i, tone) => mark(4, i * SLOT, 92, 1, tone);

    // One mark for every `per` units; `tone` gets the first unit of the mark and the one after its last.
    function run(units, place, tone = () => "line", per = Math.max(1, Math.ceil(units / MAX_MARKS))) {
        const marks = [];
        for (let from = 0; from < units; from += per)
            marks.push(place(marks.length, tone(from, Math.min(units, from + per))));
        return { marks, perMark: per };
    }

    // The worst of the items a mark stands for wins.
    function worst(items, toneOf, place) {
        return run(items.length, place, (from, to) => {
            const tones = items.slice(from, to).map(toneOf);
            return ["failed", "bright"].find((t) => tones.includes(t)) || "line";
        });
    }

    // A column per tool, a tick per call from the bottom up, the failed and denied ones on top.
    function columns(tools) {
        const bad = (t) => (count(t.errors) || 0) + (count(t.denials) || 0);
        const byCalls = (a, b) => b.calls - a.calls;
        // Past 60 tools the failing ones are kept first; what is kept stands in order of calls.
        const used = tools.filter((t) => t.calls > 0).sort((a, b) => Boolean(bad(b)) - Boolean(bad(a)) || byCalls(a, b))
            .slice(0, MAX_MARKS).sort(byCalls);
        if (!used.length)
            return { marks: [], perMark: 1 };
        const fits = (per) => used.reduce((sum, t) => sum + Math.ceil(t.calls / per), 0) <= MAX_MARKS;
        let low = 1;
        let high = used[0].calls;
        while (low < high) {
            const middle = low + Math.floor((high - low) / 2); // the sum of the two may not be exact
            if (fits(middle))
                high = middle;
            else
                low = middle + 1;
        }
        const width = 100 / Math.max(6, used.length);
        const marks = used.flatMap((t, i) => {
            const ticks = Math.ceil(t.calls / low);
            const failed = Math.ceil(Math.min(t.calls, bad(t)) / low);
            return Array.from({ length: ticks }, (_, j) => mark((i + 0.15) * width, 100 - (j + 1) * SLOT, width * 0.7, 1,
                j >= ticks - failed ? "failed" : "line"));
        });
        return { marks, perMark: low };
    }

    // "Bash 14, Agent 9"
    const tally = (pairs) => pairs.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
        .map(([name, n]) => `${isolated(text(name) || UNKNOWN)} ${short(n)}`);
    // A name with right-to-left letters is isolated, so that it cannot move its number.
    const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
    const isolated = (name) => RTL.test(name) ? `\u2068${name}\u2069` : name;
    // Only whole parts are kept, so a cut never falls between the two marks of an isolate.
    function joined(parts) {
        let out = "";
        for (const part of parts) {
            const next = out ? `${out}, ${part}` : part;
            if (Array.from(next).length > LONG - 3)
                return `${out}, …`;
            out = next;
        }
        return out || "none";
    }

    const block = (number, sentence, drawn = { marks: [], perMark: 1 }) =>
        ({ number, sentence: text(sentence, LONG) || UNKNOWN, ...drawn });

    // Facts only (a real session): no text from the log, so what is left out is said to be not shown, never "none".
    const BUILD = {
        goal(a, overview) {
            const steps = count(a.steps);
            return block(steps, overview.factsOnly === true ? "not shown" : a.goal, run(steps || 0, across));
        },
        context(a) {
            const tokens = count(a.context?.totalTokens);
            const per = TOKENS_PER_LINE * Math.max(1, Math.ceil((tokens || 0) / TOKENS_PER_LINE / MAX_MARKS));
            // No scale for a number nobody knows.
            const drawn = tokens === null ? undefined : run(tokens, down, undefined, per);
            return block(tokens, tokens === null ? null : "tokens in the last request", drawn);
        },
        skills(a, overview) {
            const skills = Array.isArray(a.skills) ? a.skills : null;
            const names = skills && (overview.factsOnly === true ? `${short(skills.length)} used; names are not shown`
                : skills.map((s) => text(s) || UNKNOWN).join(", ") || "none");
            return block(skills && skills.length, names, run(skills?.length || 0, down));
        },
        tools(a) {
            const tools = list(a.tools);
            const calls = tools && total(tools.map((t) => count(t.calls)));
            if (calls === null)
                return block(null, null);
            const top = joined(tally(tools.map((t) => [t.name, t.calls])).slice(0, 3));
            // Set behind block(), which would clean the isolates away.
            return { ...block(calls, null, columns(tools)), sentence: top };
        },
        files(a) {
            const files = list(a.files);
            if (!files)
                return block(null, null);
            const edited = (f) => f.action === "edited";
            return block(files.length, `${short(files.filter(edited).length)} edited; the list may be incomplete`,
                worst(files, (f) => edited(f) ? "bright" : "line", down));
        },
        errors(a) {
            const errors = list(a.errors);
            if (!errors)
                return block(null, null);
            const perTool = (list(a.tools) || []).map((t) => [t.name, count(t.errors)]);
            const rest = errors.length - perTool.reduce((sum, [, n]) => sum + n, 0);
            const parts = tally(perTool);
            if (rest > 0)
                parts.push(`other ${short(rest)}`);
            return { ...block(errors.length, null, run(errors.length, down, () => "failed")), sentence: joined(parts) };
        },
        // main draws a line per subagent instead of one per check. A result nobody knows is never a pass,
        // and never a 0: the number is null when no check has one.
        result(a, overview) {
            const checks = list(a.checks);
            const known = (checks || []).filter((c) => typeof c.ok === "boolean");
            const parts = [];
            if (checks) {
                const all = counted(checks.length, "check");
                const unknown = checks.length - known.length;
                const line = !checks.length ? "no checks logged" : known.length ? `of ${all} passed` : `${all} logged`;
                parts.push(unknown ? `${line}, ${counted(unknown, "result")} unknown` : line);
            }
            const toneOf = (c) => c.ok === true ? "bright" : c.ok === false ? "failed" : "line";
            const drawn = a.id === "main" ? subagents(overview, parts) : worst(checks || [], toneOf, down);
            return block(known.length ? known.filter((c) => c.ok).length : null, parts.join("; "), drawn);
        },
    };

    // main's lines, one per subagent; adds what the sentence says about them. Only a finished, open
    // subagent without warnings gets a whole line that is not failed.
    function subagents(overview, parts) {
        const subs = agentsOf(overview).filter((s) => s.id !== "main");
        const warned = (s) => warningsOf(overview, s) > 0;
        const unsure = (s) => warningsOf(overview, s) === null;
        const open = (s) => accessOf(s) === "open";
        const many = (test) => subs.filter(test).length;
        // Facts only counts no conflicts or claims, so what is counted there are errors.
        const word = overview.factsOnly === true ? "errors" : "warnings";
        // One whose errors are unknown is in neither number; with facts only, nor is one that was not opened.
        const known = many((s) => !unsure(s) && (overview.factsOnly !== true || open(s)));
        if (known)
            parts.push(`${short(many(warned))} of ${counted(known, "subagent")} ${known === 1 ? "has" : "have"} ${word}`);
        const closed = many((s) => !open(s));
        const running = many((s) => open(s) && s.status === "running");
        const unknown = many(unsure);
        const rest = [closed && `${short(closed)} not opened`, running && `${short(running)} still running`,
            unknown && `${short(unknown)} with unknown ${word}`]
            .filter(Boolean).join(", ");
        if (rest)
            parts.push(rest);
        const { marks, perMark } = worst(subs, (s) => warned(s) ? "failed" : "line", down);
        const done = (s) => open(s) && s.status === "finished" && !unsure(s);
        return { perMark, marks: marks.map((m, i) =>
            m.broken || subs.slice(i * perMark, (i + 1) * perMark).every(done) ? m : { ...m, w: m.w / 2 }) };
    }

    // null: no such agent.
    function sceneOf(overview, agentId) {
        const a = agentsOf(overview).find((x) => x.id === agentId);
        if (!a)
            return null;
        const access = accessOf(a);
        const note = NOTES[access] || null;
        return {
            id: a.id, label: labelOf(a), status: (!note && text(a.status)) || UNKNOWN, access, note,
            warnings: warningsOf(overview, a), factsOnly: overview.factsOnly === true,
            blocks: BLOCKS.map(([id, name, at]) => {
                const { number, sentence, marks, perMark } = note ? block(null, note) : BUILD[id](a, overview);
                const state = note ? "closed" : number === null ? "unknown" : "known";
                return { id, name, at: [...at], state, number, value: number === null ? UNKNOWN : String(number),
                    sentence, marks, perMark };
            }),
        };
    }

    const api = { sceneOf, agentsOf, idOf, leftOut, accessOf, labelOf, warningsOf, text, short, NOTES };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphChip = Object.assign(globalThis.metamorphChip || {}, api);
})();
