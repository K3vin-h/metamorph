"use strict";
// Asks for the overview once and, when the server has one, puts the chip above the step list.
(() => {
    const page = globalThis.tracePage;
    const { byId, el, note, count, plural, clock, load, failure, drawTree, drawDie, drawCallout, stateWords } = page;
    const MINUTE = 60000;

    // Made only when there is something to show, so without an overview the page has the markup it always had.
    function mount(...children) {
        const root = el("section", "", ...children);
        root.id = "overview";
        root.setAttribute("aria-label", "Agents and chip");
        byId("improve").before(root);
    }

    // A box that scrolls must be reachable by keyboard, with a name.
    function scrolls(node, label) {
        node.setAttribute("tabindex", "0");
        node.setAttribute("role", "region");
        node.setAttribute("aria-label", label);
        return node;
    }

    function goalBar(overview, agents) {
        const chip = globalThis.metamorphChip;
        const goal = chip.text(overview.session?.goal, 300);
        const running = overview.session?.running;
        return el("div", "ov-goal", el("h2", "", "Goal"),
            el("p", "ov-goal-text", goal ? `"${goal}"` : "unknown"),
            el("p", "ov-goal-facts", running === true ? "running" : running === false ? "not running" : "status unknown",
                " · ", plural(agents, "agent")));
    }

    // Rows in the order of the tree.
    const flat = (nodes) => nodes.flatMap((n) => [...(n.kind === "agent" ? [n] : []), ...flat(n.children)]);

    function timeline(overview, nodes) {
        const chip = globalThis.metamorphChip;
        const spans = new Map();
        for (const span of Array.isArray(overview.timeline?.spans) ? overview.timeline.spans : []) {
            const id = chip.text(span?.agentId);
            const start = Date.parse(span?.start);
            if (id !== null && !Number.isNaN(start))
                spans.set(id, { start, end: Date.parse(span.end), from: span.start });
        }
        // While something runs there is no end, so the axis stops at the last time known.
        const times = [...spans.values()].flatMap((s) => [s.start, s.end])
            .concat(Date.parse(overview.timeline?.start), Date.parse(overview.timeline?.end))
            .filter((t) => !Number.isNaN(t));
        const first = times.reduce((a, b) => Math.min(a, b), Infinity);
        const length = times.reduce((a, b) => Math.max(a, b), -Infinity) - first;
        const percent = (ms) => `${length > 0 ? Math.round(ms / length * 1000) / 10 : 0}%`;

        const row = (node) => {
            const span = node.access === "open" && spans.get(node.id);
            const name = el("span", "ov-name", node.label);
            if (!span)
                return el("li", "ov-span", name, el("span", "ov-track"),
                    el("span", "ov-when", node.access === "open" ? "time not known" : stateWords(node)));
            const over = !Number.isNaN(span.end);
            const bar = el("span", over ? "ov-bar" : "ov-bar ov-open");
            bar.style.left = percent(span.start - first);
            bar.style.width = percent((over ? span.end : first + length) - span.start);
            const minutes = Math.round((span.end - span.start) / MINUTE);
            const took = over ? (minutes < 1 ? "under 1 min" : `${count(minutes)} min`)
                : node.status === "running" ? "still running" : "end not known";
            return el("li", "ov-span", name, el("span", "ov-track", bar),
                el("span", "ov-when", `${clock(span.from)}, ${took}`));
        };
        return el("div", "ov-timeline", el("h2", "", "Timeline"), note("Times are an estimate from the logs."),
            scrolls(el("ul", "ov-list", ...flat(nodes).map(row)), "Timeline rows"));
    }

    function draw(data) {
        const chip = globalThis.metamorphChip;
        // No such route (version 1), or a refused token: the page stays as it was.
        if (data instanceof Error) {
            if (data.status === 404 || data.status === 401)
                return;
            mount(failure("the overview", data));
            return;
        }
        if (data?.version !== 1 || !chip.agentsOf(data).some((a) => a.id === "main"))
            return;

        let scene;
        let die;
        let block = "goal";
        const callout = scrolls(el("div", "ov-callout"), "Selected block");
        const stage = el("div", "ov-stage");
        const live = el("p", "sr-only");
        live.setAttribute("role", "status");

        function pickBlock(id) {
            block = id;
            for (const [name, cell] of die.buttons)
                cell.setAttribute("aria-pressed", String(name === id));
            callout.replaceChildren(...drawCallout(data, scene, id));
            const { name, value, sentence } = scene.blocks.find((b) => b.id === id);
            live.textContent = `${scene.label}, ${name}: ${value}. ${sentence}`;
        }
        function pickAgent(id) {
            scene = chip.sceneOf(data, id);
            for (const [agent, own] of tree.buttons)
                own.setAttribute("aria-current", String(agent === id));
            die = drawDie(scene, pickBlock);
            stage.replaceChildren(die.die, scene.note ? el("p", "ov-closed", scene.note) : "",
                el("p", "ov-stage-name", scene.label));
            pickBlock(block);
        }

        const nodes = chip.treeOf(data);
        const tree = drawTree(nodes, pickAgent);
        const notices = (Array.isArray(data.notices) ? data.notices : []).map((n) => chip.text(n, 300)).filter(Boolean);
        mount(goalBar(data, chip.agentsOf(data).length), scrolls(el("ul", "ov-list ov-notices muted", ...notices.map((n) => el("li", "ov-notice", n))), "Notices"),
            el("div", "ov-grid",
                el("nav", "ov-agents", el("h2", "", "Agents"), tree.list),
                callout, stage),
            timeline(data, nodes), note("The steps below are the main agent's."), live);
        pickAgent("main");
        live.textContent = "";
        document.body.className = "ov-on";
    }

    page.overview = () => load("overview", "/api/overview", draw);
})();
