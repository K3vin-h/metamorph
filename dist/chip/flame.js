"use strict";
// Where the time and tokens went: the chip's blocks, the flame boxes and the timeline. Runs in Node and as a
// plain browser script. Never changes its input.
(() => {
    const WAIT_MS = 60000;
    const LANES = 4;
    const MAX_DEPTH = 3; // deeper agents stand beside their ancestor of this depth
    const LINES_ART = ["Read", "Grep", "Glob", "LS", "LSP", "NotebookRead", "WebFetch", "WebSearch", "ToolSearch",
        "ListMcpResourcesTool", "ReadMcpResourceTool"];
    const FRAMES_ART = ["Edit", "MultiEdit", "Write", "NotebookEdit"];
    const WAITS = ["Agent", "Task", "AskUserQuestion", "ExitPlanMode"]; // no work of their own, so no box
    const TOKEN_PARTS = [["input", "input", "lines"], ["cache write", "cacheWrite", "frames"], ["output", "output", "cells"]];

    const spread = (...args) => (globalThis.metamorphLayout || require("./layout.js")).spread(...args);
    const artOf = (label) => label === "model" ? "rails" : LINES_ART.includes(label) ? "lines"
        : FRAMES_ART.includes(label) ? "frames" : "cells";
    const isWork = (s) => s.doing === "model" || s.doing === "tool";
    const labelOf = (s) => s.doing === "model" ? "model" : s.tool;
    const total = (values) => values.reduce((a, b) => a + b, 0);
    // null only when nothing is known
    const known = (values) => {
        const list = values.filter((v) => v !== null && v !== undefined);
        return list.length ? total(list) : null;
    };
    const stateOf = (value) => value === null ? "unknown" : value === 0 ? "none" : "known";
    const baseOf = (name) => name.replace(/ \d+$/, "");
    const numberOf = (id) => id === "main" ? 0 : Number(id.slice(id.indexOf("-") + 1));
    const groupKey = (members) => `group:${members.reduce((a, b) => numberOf(b.id) < numberOf(a.id) ? b : a).id}`;
    // An API error has no tool: it is no failed call.
    const callsFailed = (errors) => errors.filter((e) => e.tool !== null).length;
    const bySize = (a, b) => (b.value || 0) - (a.value || 0) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
    // Inside a block and a flame box "model" always comes first, as in the sketch.
    const modelFirst = (a, b) => (b.label === "model") - (a.label === "model") || bySize(a, b);

    // One entry per shown agent, in row order.
    function membersOf(flame, overview) {
        const segments = new Map(flame.agents.map((a) => [a.id, a.segments]));
        return overview.agents.map((row, index) => {
            const own = segments.get(row.id) || null;
            const work = row.time && own ? total(own.filter(isWork).map((s) => s.own)) : null;
            return {
                id: row.id, row, index, segments: own, work,
                missing: work === null || Boolean(row.time.missing),
                about: work !== null && Boolean(row.time.about),
                calls: row.tools ? total(row.tools.map((t) => t.calls)) : null,
                failed: row.errors ? callsFailed(row.errors) : null,
                apiErrors: row.errors ? row.errors.length - callsFailed(row.errors) : 0,
            };
        });
    }

    // "model" and each tool of these members, added together.
    function workByLabel(members) {
        const found = new Map();
        const partOf = (label) => {
            if (!found.has(label))
                found.set(label, { label, value: 0, about: false, missing: false, agents: new Set(), steps: new Map() });
            return found.get(label);
        };
        for (const m of members) {
            // A tool with a lost call is not complete.
            for (const t of m.row.tools || []) {
                if (t.missing && !WAITS.includes(t.tool)) {
                    partOf(t.tool).missing = true;
                    partOf(t.tool).agents.add(m);
                }
            }
            if (m.work === null)
                continue;
            for (const s of m.segments.filter(isWork)) {
                const part = partOf(labelOf(s));
                part.value += s.own;
                part.about = part.about || s.end !== "known";
                part.agents.add(m);
                if (s.n === null)
                    continue;
                const id = `${m.index} ${s.n}`;
                const step = part.steps.get(id) || { agent: m.id, index: m.index, n: s.n, own: 0, failed: false };
                step.own += s.own;
                step.failed = step.failed || s.failed;
                part.steps.set(id, step);
            }
        }
        // null: only lost calls, so nothing of it is known
        return [...found.values()].filter((p) => p.value > 0 || p.missing)
            .map((p) => ({ ...p, value: p.value || null })).sort(modelFirst);
    }

    // ---- the chip ----

    function blockOf(key, label, members) {
        const value = known(members.map((m) => m.work));
        const starts = members.map((m) => m.row.start).filter((x) => x !== null);
        return {
            key, label, agents: members.map((m) => m.id), value, share: null, state: stateOf(value),
            about: members.some((m) => m.about), missing: members.some((m) => m.missing),
            failed: known(members.map((m) => m.failed)),
            running: members.some((m) => m.row.status === "running"),
            start: starts.length ? Math.min(...starts) : null,
            parts: workByLabel(members).filter((p) => p.value !== null).map((p) => ({
                key: p.label, label: p.label, art: artOf(p.label), value: p.value, share: p.value / value, about: Boolean(p.about), missing: p.missing,
            })),
        };
    }

    function agentsOf(flame, overview, { most = Infinity, only = null } = {}) {
        const wanted = only && new Set(only);
        const shown = membersOf(flame, overview).filter((m) => !wanted || wanted.has(m.id));
        const main = shown.find((m) => m.id === "main");
        const others = shown.filter((m) => m !== main);
        let units = others.map((m) => [m]);
        if (units.length > most) {
            const bases = new Map();
            for (const m of others) {
                const base = baseOf(m.row.name);
                if (!bases.has(base))
                    bases.set(base, []);
                bases.get(base).push(m);
            }
            const repeats = [...bases.values()]
                .filter((list) => list.length >= 3 && !(only && list.length === others.length))
                .sort((a, b) => b.length - a.length || Math.min(...a.map((m) => numberOf(m.id))) - Math.min(...b.map((m) => numberOf(m.id))));
            for (const list of repeats) {
                if (units.length <= most)
                    break;
                const gone = new Set(list);
                units = units.filter((u) => u.length > 1 || !gone.has(u[0]));
                units.push(list);
            }
            units.sort((a, b) => a[0].index - b[0].index);
        }
        const toBlock = (u) => u.length === 1 ? blockOf(u[0].id, u[0].row.name, u)
            : blockOf(groupKey(u), `${baseOf(u[0].row.name)} ×${u.length}`, u);
        let blocks = units.map(toBlock);
        if (units.length > most && most < 1)
            blocks = []; // nothing fits beside main
        else if (units.length > most) {
            const keep = new Set(blocks.map((b, i) => i).sort((a, b) => (blocks[b].value || 0) - (blocks[a].value || 0) || a - b)
                .slice(0, Math.max(0, most - 1)));
            const rest = units.filter((u, i) => !keep.has(i)).flat().sort((a, b) => a.index - b.index);
            blocks = [...blocks.filter((b, i) => keep.has(i)), blockOf("small", `${rest.length} small`, rest)];
        }
        if (main)
            blocks.unshift(blockOf("main", main.row.name, [main]));
        const sum = total(blocks.map((b) => b.value || 0));
        for (const b of blocks)
            b.share = b.value && sum ? b.value / sum : null;
        return blocks;
    }

    // ---- the flame ----

    function box(key, kind, label, fields) {
        return {
            key, label, kind, value: null, own: null, share: null, state: "unknown", about: false, missing: false,
            calls: null, failed: null, apiErrors: 0, agents: [], steps: [], art: "cells", children: [], tools: [], ...fields,
        };
    }
    // A box that holds others: its value is theirs, else what it has of its own.
    function filled(key, kind, label, fields, children) {
        const own = fields.own === undefined ? null : fields.own;
        const value = children.some((c) => c.value !== null) ? known(children.map((c) => c.value)) : own;
        return box(key, kind, label, {
            ...fields, value, own, state: stateOf(value), children,
            about: Boolean(fields.about) || children.some((c) => c.about),
            missing: Boolean(fields.missing) || children.some((c) => c.missing),
        });
    }
    const leaf = (key, kind, label, fields) => box(key, kind, label, { ...fields, own: fields.value, state: stateOf(fields.value) });

    function timeParts(key, members) {
        return workByLabel(members).map((p) => {
            const tool = p.label === "model" ? null
                : [...p.agents].flatMap((m) => (m.row.tools || []).filter((t) => t.tool === p.label));
            return leaf(`${key}/${p.label}`, tool ? "tool" : "model", p.label, {
                value: p.value, about: p.about, missing: p.missing, art: artOf(p.label), agents: [...p.agents].map((m) => m.id),
                calls: known(tool ? tool.map((t) => t.calls) : [...p.agents].map((m) => m.row.requests)),
                failed: tool ? known(tool.map((t) => t.failed)) : 0,
                steps: [...p.steps.values()].sort((a, b) => b.own - a.own || a.index - b.index || a.n - b.n)
                    .map(({ agent, n, own, failed }) => ({ agent, n, own, failed })),
            });
        });
    }
    function tokenParts(key, members) {
        return TOKEN_PARTS.map(([label, field, art]) => leaf(`${key}/${label}`, label, label, {
            value: total(members.map((m) => m.row.tokens ? m.row.tokens[field] : 0)), art,
            agents: members.filter((m) => m.row.tokens && m.row.tokens[field] > 0).map((m) => m.id),
        })).filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
    }

    // Who stands under whom: agents of depth 1 and unknown parents under the root.
    function treeOf(members) {
        const byId = new Map(members.map((m) => [m.id, m]));
        const under = new Map();
        for (const m of members) {
            const chain = [];
            for (let at = byId.get(m.row.parentId); at && at.id !== "main" && at !== m && !chain.includes(at); at = byId.get(at.row.parentId))
                chain.unshift(at);
            const parent = chain.length ? chain[Math.min(chain.length, MAX_DEPTH - 1) - 1] : null;
            const id = parent ? parent.id : null;
            if (!under.has(id))
                under.set(id, []);
            under.get(id).push(m);
        }
        return under;
    }

    function agentBoxes(siblings, under, measure) {
        const bases = new Map();
        for (const m of siblings) {
            const base = m.id === "main" ? null : baseOf(m.row.name);
            if (!bases.has(base))
                bases.set(base, []);
            bases.get(base).push(m);
        }
        const units = [];
        for (const m of siblings) {
            const same = m.id === "main" ? [] : bases.get(baseOf(m.row.name));
            if (same.length < 3)
                units.push([m]);
            else if (same[0] === m)
                units.push(same);
        }
        const isTime = measure === "time";
        return units.map((members) => {
            const isGroup = members.length > 1;
            const key = isGroup ? groupKey(members) : members[0].id;
            const own = known(members.map((m) => isTime ? m.work : m.row.tokens
                ? total(TOKEN_PARTS.map(([, field]) => m.row.tokens[field])) : null));
            // Unknown own time: no parts. A known 0 can still hold a tool with only lost calls.
            const parts = isTime ? own === null ? [] : timeParts(key, members) : own > 0 ? tokenParts(key, members) : [];
            const inner = members.flatMap((m) => under.get(m.id) || []).sort((a, b) => a.index - b.index);
            return filled(key, isGroup ? "group" : "agent",
                isGroup ? `${baseOf(members[0].row.name)} ×${members.length}` : members[0].row.name, {
                    own, agents: members.map((m) => m.id),
                    about: isTime && members.some((m) => m.about),
                    missing: members.some((m) => isTime ? m.missing : !m.row.tokens),
                    calls: known(members.map((m) => m.calls)), failed: known(members.map((m) => m.failed)),
                    apiErrors: total(members.map((m) => m.apiErrors)),
                }, [...parts, ...agentBoxes(inner, under, measure)]);
        });
    }

    // Boxes too narrow to select become one "N small" box, so nothing disappears.
    function merge(parent, narrow) {
        let kept = [...parent.children];
        const merged = [];
        let small = null;
        const worth = (b) => b.value || 0;
        const pack = () => {
            const callers = merged.filter((b) => b.kind !== "model"); // its "calls" are replies
            small = filled(`${parent.key}/small`, "small", `${merged.length} small`, {
                agents: [...new Set(merged.flatMap((b) => b.agents))],
                calls: known(callers.map((b) => b.calls)), failed: known(callers.map((b) => b.failed)),
                apiErrors: total(merged.map((b) => b.apiErrors)),
            }, [...merged]);
            small.own = small.value;
        };
        const take = (boxes) => {
            merged.push(...boxes);
            const gone = new Set(boxes);
            kept = kept.filter((b) => !gone.has(b));
            pack();
        };
        // Under a parent worth nothing, all are equal.
        const thin = kept.filter((b) => (parent.value ? worth(b) / parent.value : 1 / kept.length) * parent.w < narrow);
        if (thin.length >= 2)
            take(thin);
        while (kept.length + (small ? 1 : 0) > Math.max(1, Math.floor(parent.w / narrow))) {
            const smallest = kept.map((b, i) => i).sort((a, b) => worth(kept[a]) - worth(kept[b]) || b - a);
            take((small ? smallest.slice(0, 1) : smallest.slice(0, 2)).sort((a, b) => a - b).map((i) => kept[i]));
        }
        const children = small ? [...kept, small] : kept;
        const widths = spread(children.map(worth), parent.w, narrow);
        parent.children = children;
        children.forEach((b, i) => { b.w = widths[i]; });
        for (const b of kept)
            if (b.children.length)
                merge(b, narrow);
    }

    function share(box, root) {
        box.share = box.value && root ? box.value / root : null;
        for (const b of box.children)
            share(b, root);
    }

    function totalsOf(flame, overview, measure, { width = 0, narrow = 12 } = {}) {
        const members = membersOf(flame, overview);
        const under = treeOf(members);
        const root = filled("all", "all", "All agents", {
            agents: members.map((m) => m.id),
            calls: known(members.map((m) => m.calls)), failed: known(members.map((m) => m.failed)),
            apiErrors: total(members.map((m) => m.apiErrors)),
        }, agentBoxes(under.get(null) || [], under, measure));
        root.own = root.value;
        root.tools = measure === "time" ? timeParts("all", members).sort(bySize) : []; // rows on the left, not drawn
        if (width) {
            root.w = width;
            if (root.children.length)
                merge(root, narrow);
        }
        share(root, root.value); // after merging: the "small" boxes have a share too
        for (const b of root.tools)
            share(b, root.value);
        return root;
    }

    function findBox(box, key) {
        if (box.key === key)
            return box;
        for (const b of [...box.children, ...box.tools]) {
            const found = findBox(b, key);
            if (found)
                return found;
        }
        return null;
    }

    // ---- the timeline ----

    // The union of the stretches when one of these agents worked, in order.
    function atWork(agents) {
        const stretches = agents.flatMap((a) => (a.segments || []).filter((s) => isWork(s) && s.ms > 0))
            .sort((a, b) => a.start - b.start);
        const out = [];
        for (const s of stretches) {
            const last = out[out.length - 1];
            if (last && s.start <= last[1])
                last[1] = Math.max(last[1], s.start + s.ms);
            else
                out.push([s.start, s.start + s.ms]);
        }
        return out;
    }
    const overlap = (stretches, from, to) => total(stretches.map(([a, b]) => Math.max(0, Math.min(b, to) - Math.max(a, from))));

    // A wait is only called idle when no shown agent has unknown time in it. One without any known times may have
    // worked in any of them: then only what was seen is said.
    function waitsOf(flame, end, isUnseen) {
        const unknown = flame.agents.flatMap((a) => (a.segments || []).filter((s) => s.doing === "unknown"));
        const you = (flame.waitingForYou || []).map((w) => [w.start, w.start + w.ms]);
        const waits = [];
        let from = 0;
        for (const [a, b] of [...atWork(flame.agents), [end, end]]) {
            const to = Math.min(a, end);
            if (to - from > WAIT_MS) {
                const isUnknown = unknown.some((s) => s.start < to && s.start + s.ms > from);
                const what = overlap(you, from, to) * 2 > to - from ? "waiting for you" : isUnknown ? "unknown" : isUnseen ? "no agent seen" : "nobody worked";
                waits.push({ start: from, ms: to - from, what });
            }
            from = Math.max(from, b);
        }
        return waits;
    }

    // The stretch of the line, outside every wait or one wait itself, that holds this time or place.
    function stretchOf(line, value, isPlace) {
        let ms = 0;
        let x = 0;
        for (const w of line.waits) {
            if (value < (isPlace ? w.x : w.start))
                return { ms, msTo: w.start, x, xTo: w.x };
            ms = w.start + w.ms;
            x = w.x + w.w;
            if (value < (isPlace ? x : ms))
                return { ms: w.start, msTo: ms, x: w.x, xTo: x };
        }
        return { ms, msTo: line.end, x, xTo: line.width };
    }
    function xOf(line, ms) {
        if (!line.end)
            return 0;
        const at = Math.max(0, Math.min(ms, line.end));
        const s = stretchOf(line, at, false);
        return s.msTo > s.ms ? s.x + (at - s.ms) / (s.msTo - s.ms) * (s.xTo - s.x) : s.x;
    }
    function msOf(line, x) {
        if (!line.end)
            return 0;
        const at = Math.max(0, Math.min(x, line.width));
        const s = stretchOf(line, at, true);
        return s.xTo > s.x ? s.ms + (at - s.x) / (s.xTo - s.x) * (s.msTo - s.ms) : s.ms;
    }

    function rowOf(line, member, smallest) {
        const state = stateOf(member.work);
        const out = {
            agent: member.id, name: member.row.name, depth: member.row.depth === null ? 1 : member.row.depth,
            state, bars: [], fails: [],
        };
        if (state !== "known")
            return out;
        const free = new Array(LANES).fill(0);
        const lanes = free.map(() => []);
        const drawn = member.segments.map((s, i) => ({ s, i })).filter(({ s }) => isWork(s))
            .sort((a, b) => a.s.start - b.s.start || a.i - b.i);
        for (const { s, i } of drawn) {
            const end = s.start + s.ms;
            let lane = 0;
            if (s.doing === "tool") {
                lane = free.findIndex((until) => until <= s.start);
                if (lane < 0)
                    lane = LANES - 1;
            }
            free[lane] = Math.max(free[lane], end);
            const x = Math.min(xOf(line, s.start), line.width - smallest);
            const right = xOf(line, end);
            let bar = lanes[lane][lanes[lane].length - 1];
            const joins = bar && (x < bar.x + bar.w
                || (s.start <= bar.start + bar.ms && s.doing === bar.doing && s.tool === bar.tool));
            if (!joins) {
                bar = {
                    key: "", lane, x, w: Math.max(smallest, right - x), start: s.start, ms: s.ms, doing: s.doing,
                    tool: s.tool, own: 0, till: s.start, calls: 0, failed: 0, segments: [], steps: [], about: false, gray: false,
                    modelMs: 0, allMs: 0, seen: new Set(),
                };
                lanes[lane].push(bar);
            }
            else {
                bar.w = Math.max(bar.w, smallest, right - bar.x);
                bar.ms = Math.max(bar.ms, end - bar.start);
                if (bar.doing !== s.doing)
                    bar.doing = "both";
                if (bar.tool !== s.tool && s.doing === "tool")
                    bar.tool = bar.calls ? null : s.tool;
            }
            // The work inside: a bar joined over a wait spans more than that. Segments come by start.
            bar.own += Math.max(0, end - Math.max(s.start, bar.till));
            bar.till = Math.max(bar.till, end);
            bar.segments.push(i);
            bar.modelMs += s.doing === "model" ? s.ms : 0;
            bar.allMs += s.ms;
            bar.calls += s.doing === "tool" ? 1 : 0;
            bar.about = bar.about || s.end !== "known";
            const { n } = s;
            if (n !== null && !bar.seen.has(n)) {
                bar.seen.add(n);
                bar.steps.push(n);
            }
            if (s.failed) {
                bar.failed++;
                out.fails.push({ x: xOf(line, s.start + s.ms / 2), n: s.n, lane });
            }
        }
        out.bars = lanes.flat().map(({ modelMs, allMs, till, seen, ...bar }) => ({
            ...bar, key: `${member.id}@${Math.min(...bar.segments)}`, gray: allMs ? modelMs * 2 > allMs : bar.doing === "model",
        }));
        return out;
    }

    // Round times for the axis, in seconds.
    const TICKS = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 21600, 43200, 86400]
        .map((s) => s * 1000).reverse();

    // Four marks: 0 and three round times. Evenly spaced in time where no wait is squeezed in between, else each
    // near its quarter of the line. A mark never stands in a wait.
    function marksOf(line) {
        const far = 0.9 * line.width; // room for the last mark's words
        const apart = line.width / 10;
        const waitAt = (ms) => line.waits.find((w) => ms > w.start && ms < w.start + w.ms);
        const markAt = (ms) => ({ x: xOf(line, ms), ms });
        const isAfter = (m, last) => !waitAt(m.ms) && m.ms > last.ms && m.ms < line.end && m.x - last.x >= apart && m.x <= far;
        for (const tick of TICKS) {
            const even = [0, 1, 2, 3].map((i) => markAt(i * tick));
            if (even[3].x >= line.width / 2 && even.every((m, i) => !i || isAfter(m, even[i - 1])))
                return even;
        }
        const marks = [markAt(0)];
        for (let i = 1; i < 4; i++) {
            const want = i * line.width / 4;
            const last = marks[i - 1];
            const near = msOf(line, want);
            let found = null;
            for (let k = 0; k < TICKS.length && !found; k++) {
                const round = Math.round(near / TICKS[k]) * TICKS[k];
                found = [round, round - TICKS[k], round + TICKS[k]].map(markAt)
                    .find((m) => isAfter(m, last) && Math.abs(m.x - want) <= apart);
            }
            if (!found) {
                // Too short a line for round times, or only a wait here.
                const wait = waitAt(near);
                found = markAt(Math.max(last.ms, wait ? wait.start + wait.ms : near));
            }
            marks[i] = found;
        }
        return marks;
    }

    function inOrder(flame, overview, { width, smallest, gap }) {
        const end = flame.agents.reduce((max, a) => (a.segments || []).reduce((m, s) => Math.max(m, s.start + s.ms), max), 0);
        const members = membersOf(flame, overview);
        const waits = waitsOf(flame, end, members.some((m) => m.work === null));
        const rest = end - total(waits.map((w) => w.ms));
        const each = waits.length ? rest ? Math.min(gap, width / 2 / waits.length) : width / waits.length : 0;
        const scale = rest ? (width - each * waits.length) / rest : 0;
        let before = 0; // ms of the waits so far
        waits.forEach((w, i) => {
            w.x = (w.start - before) * scale + i * each;
            w.w = each;
            before += w.ms;
        });
        const line = { width, end, rows: [], waits, marks: [] };
        line.rows = members.map((m) => rowOf(line, m, smallest));
        if (end)
            line.marks = marksOf(line);
        return line;
    }

    function barOf(line, agentId, segment) {
        const row = line.rows.find((r) => r.agent === agentId);
        return row && row.bars.find((b) => b.segments.includes(segment)) || null;
    }

    function othersAt(flame, agentId, start, ms) {
        const to = start + Math.max(ms, 1);
        return flame.agents.filter((a) => a.id !== agentId
            && (a.segments || []).some((s) => isWork(s) && s.start < to && s.start + s.ms > start)).map((a) => a.id);
    }

    const api = { agentsOf, totalsOf, inOrder, othersAt, findBox, xOf, msOf, barOf };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphFlame = api;
})();
