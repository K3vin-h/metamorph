"use strict";
// Who started whom, for the agent list. Runs in Node and as a plain browser script.
(() => {
    const GROUP_AT = 3;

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
        function node(a) {
            seen.add(a.id);
            const access = chip.accessOf(a);
            return {
                kind: "agent", id: a.id, label: chip.labelOf(a),
                status: (access === "open" && chip.text(a.status)) || "unknown", access,
                warnings: chip.warningsOf(overview, a),
                children: grouped(nodes(under.get(a.id) || [])),
            };
        }
        // Skips what is already placed, so a broken parentId can't loop. Each node comes with the type it groups by.
        function nodes(list) {
            const out = [];
            for (const a of list)
                if (!seen.has(a.id))
                    out.push([a.access === "open" ? chip.text(a.type) : null, node(a)]);
            return out;
        }

        // A closed group hides all that is under its members, so it counts their warnings too.
        const sum = (list) => list.reduce((total, n) => total + n.warnings + (n.kind === "agent" ? sum(n.children) : 0), 0);
        const group = (label, children) => ({ kind: "group", label, count: children.length,
            warnings: sum(children), children });

        // Three or more open siblings of one type stand together, where the first of them was.
        function grouped(pairs) {
            const types = new Map();
            for (const [type, child] of pairs)
                if (type !== null)
                    types.set(type, [...(types.get(type) || []), child]);
            return pairs.flatMap(([type, child]) => {
                const same = types.get(type);
                if (!same || same.length < GROUP_AT)
                    return [child];
                return same[0] === child ? [group(type, same)] : [];
            });
        }

        const main = agents.find((a) => a.id === "main");
        if (main)
            seen.add("main");
        const top = main ? [node(main)] : [];
        // First the agents without a known parent, then what only a loop of parents still holds.
        const lost = [...nodes(agents.filter((a) => !ids.has(a.parentId))), ...nodes(agents)];
        if (lost.length) {
            // count and warnings are of all of them, also those a type group holds.
            const unknown = group("Started by: unknown", lost.map(([, child]) => child));
            unknown.children = grouped(lost);
            top.push(unknown);
        }
        return top;
    }

    if (typeof module === "object")
        module.exports = { treeOf };
    else
        globalThis.metamorphChip = Object.assign(globalThis.metamorphChip || {}, { treeOf });
})();
