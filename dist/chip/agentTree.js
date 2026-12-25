"use strict";
// Who started whom, for the agent list. Runs in Node and as a plain browser script.
(() => {
    const GROUP_AT = 3;
    const MAX_DEPTH = 50; // main is 0; the page draws the list by recursion

    function treeOf(overview) {
        // Looked up at call time, so a page may load the two scripts in either order.
        const chip = typeof module === "object" ? require("./scene.js") : globalThis.metamorphChip;
        const agents = chip.agentsOf(overview);
        const ids = new Set(agents.map((a) => a.id));
        const under = new Map();
        for (const a of agents) {
            if (!under.has(a.parentId))
                under.set(a.parentId, []);
            under.get(a.parentId).push(a);
        }

        const seen = new Set();
        const entries = []; // every agent node with what hangs under it, parents before children
        const totals = new Map(); // node -> its warnings and those of everything under it
        // With nothing known to warn about, one unknown number makes the sum unknown.
        const sum = (numbers) => numbers.reduce((all, n) => all + (n || 0), 0) || (numbers.includes(null) ? null : 0);
        // Without recursion, so a long chain or circle of parents ends. Each pair is a node and the type it
        // groups by. Skips what is already placed.
        function place(list, depth) {
            const top = [];
            const stack = list.map((a) => [a, top, depth]).reverse();
            while (stack.length) {
                const [a, into, level] = stack.pop();
                if (seen.has(a.id))
                    continue;
                seen.add(a.id);
                const access = chip.accessOf(a);
                const entry = { under: [], node: {
                    kind: "agent", id: a.id, label: chip.labelOf(a),
                    status: (access === "open" && chip.text(a.status)) || "unknown", access,
                    warnings: chip.warningsOf(overview, a), children: [],
                } };
                entries.push(entry);
                into.push([a.access === "open" ? chip.text(a.type) : null, entry.node]);
                // At the limit, what is under this node stands beside it instead.
                const [list, next] = level < MAX_DEPTH ? [entry.under, level + 1] : [into, level];
                for (const child of [...under.get(a.id) || []].reverse())
                    stack.push([child, list, next]);
            }
            return top;
        }

        // A closed group hides all that is under its members, so it counts their warnings too.
        function group(label, children) {
            const warnings = sum(children.map((c) => totals.get(c)));
            const node = { kind: "group", label, count: children.length, warnings, children };
            totals.set(node, warnings);
            return node;
        }

        // Three or more open siblings of one type stand together, where the first of them was.
        function grouped(pairs) {
            const types = new Map();
            for (const [type, child] of pairs) {
                if (type === null)
                    continue;
                if (!types.has(type))
                    types.set(type, []);
                types.get(type).push(child);
            }
            return pairs.flatMap(([type, child]) => {
                const same = types.get(type);
                if (!same || same.length < GROUP_AT)
                    return [child];
                return same[0] === child ? [group(type, same)] : [];
            });
        }

        // Children come after their parents in `entries`, so from the end each has its own done first.
        function finish() {
            while (entries.length) {
                const { node, under: pairs } = entries.pop();
                node.children = grouped(pairs);
                totals.set(node, sum([node.warnings, ...node.children.map((c) => totals.get(c))]));
            }
        }

        const main = agents.find((a) => a.id === "main");
        const top = main ? place([main], 0).map(([, node]) => node) : [];
        // First the agents without a known parent, then what only a loop of parents still holds.
        const lost = [...place(agents.filter((a) => !ids.has(a.parentId)), 1), ...place(agents, 1)];
        finish();
        if (lost.length) {
            // count and warnings are of all of them, also those a type group holds.
            const unknown = group("Started by: unknown", lost.map(([, child]) => child));
            unknown.children = grouped(lost);
            top.push(unknown);
        }
        return top;
    }

    if (typeof module === "object")
        module.exports = { treeOf, MAX_DEPTH };
    else
        globalThis.metamorphChip = Object.assign(globalThis.metamorphChip || {}, { treeOf, MAX_DEPTH });
})();
