"use strict";
// Asks for the overview and, when the server has one, puts the chip above the step list.
(() => {
    const page = globalThis.tracePage;
    const { byId, el, note, count, plural, clock, load, settle, failure, drawTree, drawDie, drawCallout, cutNote, isAgentsUnread,
        stateWords } = page;
    const MINUTE = 60000;
    const MAX_GOAL = 300;
    const MAX_ROWS = 500; // of the timeline
    const MAX_NOTICES = 100;
    let root; // The section, once there is something to show.
    let said; // The failure it shows, so that a retry that fails the same way is not announced again.
    // What is picked, and what is drawn: with facts only the overview is asked again as the log grows.
    let picked = "main";
    let block = "goal";
    let drawn; // The overview on the page, as text.
    let buttons; // Its agent and block buttons, and what a redraw must leave as it was.

    // Made only when there is something to show, so without an overview the page has the markup it always had.
    function mount(...children) {
        if (!root) {
            root = el("section", "");
            root.id = "overview";
            root.setAttribute("aria-label", "Agents and chip");
            byId("improve").before(root);
        }
        root.replaceChildren(...children);
    }

    function unmount() {
        root?.remove();
        root = undefined;
        drawn = undefined;
        said = undefined;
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
        const goal = chip.text(overview.session?.goal, MAX_GOAL);
        // false means only that it is not known to be running.
        const running = overview.session?.running === true ? "running" : "status unknown";
        return el("div", "ov-goal", el("h2", "", "Goal"),
            el("p", "ov-goal-text", overview.factsOnly === true ? "not shown" : goal ? `"${goal}"` : "unknown"),
            el("p", "ov-goal-facts", running, " · ", plural(agents, "agent"), isAgentsUnread(overview) && " (incomplete)"),
            cutNote(overview.session?.goal, MAX_GOAL));
    }

    // The agents in the order of the tree. A loop, for the same reason as in tree.js.
    function flat(nodes) {
        const agents = [];
        const todo = [...nodes].reverse();
        while (todo.length) {
            const node = todo.pop();
            if (node.kind === "agent")
                agents.push(node);
            for (let i = node.children.length - 1; i >= 0; i--)
                todo.push(node.children[i]);
        }
        return agents;
    }

    function timeline(overview, nodes) {
        const chip = globalThis.metamorphChip;
        const spans = new Map();
        for (const span of Array.isArray(overview.timeline?.spans) ? overview.timeline.spans : []) {
            const id = chip.idOf(span?.agentId);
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
                return el("li", node.access === "open" ? "ov-span" : "ov-span ov-shut", name, el("span", "ov-track"),
                    el("span", "ov-when", node.access === "open" ? "time not known" : stateWords(node)));
            const over = !Number.isNaN(span.end);
            const bar = el("span", over ? "ov-bar" : "ov-bar ov-open");
            bar.style.left = percent(span.start - first);
            bar.style.width = percent((over ? span.end : first + length) - span.start);
            const minutes = Math.round((span.end - span.start) / MINUTE);
            const long = () => `${count(Math.floor(minutes / 60))} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
            const took = over ? (minutes < 1 ? "under 1 min" : minutes < 60 ? `${minutes} min` : long())
                : node.status === "running" ? "still running" : "end not known";
            return el("li", "ov-span", name, el("span", "ov-track", bar),
                el("span", "ov-when", `${clock(span.from)}, ${took}`));
        };
        const agents = flat(nodes);
        const rows = agents.slice(0, MAX_ROWS).map(row);
        // The rows scroll and a phone shows no scrollbar, so the note says how many there are.
        return el("div", "ov-timeline", el("h2", "", "Timeline"),
            note(`${plural(agents.length, "agent")}. Times are an estimate from the logs.`),
            scrolls(el("div", "ov-rows", el("ul", "ov-list", ...rows)), "Timeline rows"),
            agents.length > MAX_ROWS && note(`${count(agents.length - MAX_ROWS)} more not listed.`));
    }

    function draw(data) {
        const chip = globalThis.metamorphChip;
        // A refused token: the banner says so.
        if (data instanceof Error && data.status === 401)
            return;
        // Any other failure but "no such route" is asked again.
        settle("overview", data, page.overview);
        if (data instanceof Error && data.status !== 404) {
            if (said !== data.message) {
                said = data.message;
                drawn = undefined;
                mount(failure("the overview", data));
            }
            return;
        }
        // No such route (version 1), or no overview: the page stays as it was.
        if (data instanceof Error || data?.version !== 1 || !chip.agentsOf(data).some((a) => a.id === "main")) {
            unmount();
            return;
        }
        const facts = data.factsOnly === true;
        const asText = JSON.stringify(data);
        if (facts && asText === drawn)
            return;
        // Drawing again replaces every button, so the one in use is found again by what it stands for.
        const first = drawn === undefined;
        const held = root?.contains(document.activeElement) ? document.activeElement : null;
        const heldAgent = held && [...buttons?.tree ?? []].find(([, b]) => b === held)?.[0];
        const before = first ? undefined : buttons;
        const scrolled = before?.boxes.map((box) => box.scrollTop);
        const openIds = new Set(before?.groups.filter((g) => !g.members.hidden).flatMap((g) => g.ids));
        // The user closed a group around the picked agent: it stays closed.
        const wasShut = before?.groups.some((g) => g.members.hidden && g.members.contains(before.tree.get(picked)));

        let scene;
        let die;
        const callout = scrolls(el("div", "ov-callout"), "Selected block");
        const stage = el("div", "ov-stage");
        const live = el("p", "sr-only");
        live.setAttribute("role", "status");

        function pickBlock(id) {
            block = id;
            for (const [name, cell] of die.buttons)
                cell.setAttribute("aria-pressed", String(name === id));
            callout.replaceChildren(...drawCallout(data, scene, id));
            callout.scrollTop = 0;
            const { name, value, sentence } = scene.blocks.find((b) => b.id === id);
            live.textContent = `${scene.label}, ${name}: ${value}. ${sentence}`;
        }
        function pickAgent(id) {
            picked = id;
            scene = chip.sceneOf(data, id);
            for (const [agent, own] of tree.buttons)
                own.setAttribute("aria-current", String(agent === id));
            die = drawDie(scene, pickBlock);
            stage.replaceChildren(die.die, scene.note ? el("p", "ov-closed", scene.note) : "",
                el("p", "ov-stage-name", scene.label));
            buttons.die = die.buttons;
            pickBlock(block);
        }

        const nodes = chip.treeOf(data);
        const tree = drawTree(nodes, pickAgent, data.factsOnly === true ? "error" : "warning");
        // It scrolls: reachable by keyboard. It stays a nav, so no role.
        const agentsBox = el("nav", "ov-agents", el("h2", "", "Agents"), tree.list);
        agentsBox.setAttribute("tabindex", "0");
        agentsBox.setAttribute("aria-label", "Agents");
        const given = Array.isArray(data.notices) ? data.notices : [];
        const left = chip.leftOut(data);
        const notices = (left ? [`${plural(left, "agent")} left out: ${left === 1 ? "its ID reads" : "their IDs read"} ` +
            "the same as another agent's or can't be read."] : []).concat(given).map((n) => chip.text(n, 300)).filter(Boolean);
        const noticeBox = notices.length > 0 && scrolls(el("div", "ov-notices muted",
            el("ul", "ov-list", ...notices.slice(0, MAX_NOTICES).map((n) => el("li", "ov-notice", n))),
            notices.length > MAX_NOTICES && note(`${count(notices.length - MAX_NOTICES)} more not listed.`)), "Notices");
        buttons = { tree: tree.buttons, groups: tree.groups,
            boxes: [callout, agentsBox, noticeBox].filter(Boolean) };
        mount(...[goalBar(data, chip.agentsOf(data).length), noticeBox,
            el("div", "ov-grid",
                agentsBox,
                callout, stage),
            facts ? note("Timeline, conflicts and claims are not shown for facts only.") : timeline(data, nodes),
            note("The steps below are the main agent's."), live].filter(Boolean));
        pickAgent(tree.buttons.has(picked) ? picked : "main");
        if (before) {
            for (const g of tree.groups) {
                g.expand(g.ids.some((id) => openIds.has(id))
                    || !wasShut && g.members.contains(tree.buttons.get(picked)));
            }
            // Last: a box can be scrolled only once it is on the page and filled.
            buttons.boxes.forEach((box, i) => { box.scrollTop = scrolled[i] ?? 0; });
        }
        drawn = asText;
        said = undefined; // the next failure is new, even in the same words
        live.textContent = "";
        document.body.className = "ov-on";
        // The overview goes in above the step list; keys must not move a selection that is off the screen. A blur
        // is not enough: Tab would go on from the list, past the whole overview.
        if (held) {
            root.setAttribute("tabindex", "-1");
            const group = before?.groups.find((g) => g.toggle === held);
            const same = group && tree.groups.find((g) => g.ids.some((id) => group.ids.includes(id)));
            (die.buttons.get(held.dataset.block) ?? tree.buttons.get(heldAgent) ?? same?.toggle
                ?? buttons.boxes[before?.boxes.indexOf(held)] ?? root).focus({ preventScroll: true });
        }
        else if (first && document.activeElement === byId("steps")) {
            root.setAttribute("tabindex", "-1");
            root.focus({ preventScroll: true });
        }
    }

    // A fault while drawing would be the same next time, so it is shown and not asked again.
    const show = (data) => {
        try {
            draw(data);
        }
        catch (err) {
            said = undefined;
            drawn = undefined;
            mount(failure("the overview", err));
        }
    };

    page.overview = () => load("overview", "/api/overview", show);
})();
