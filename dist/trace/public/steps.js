"use strict";
// Steps: a plain list of one agent. The detail opens under the step you click.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, svg, press, motion } = page;
    const words = globalThis.metamorphWords;
    const WAITING = ["Agent", "Task", "AskUserQuestion", "ExitPlanMode"]; // their time is not this agent's
    const HIGH = 18;

    // These stay, so a rebuild doesn't close the list of agents while it is open.
    const filters = el("span", "filters"), who = el("select", ""), strip = el("div", "strip"), list = el("div", "");
    who.setAttribute("aria-label", SAYS.pick);
    who.dataset.key = "who";
    who.onchange = () => page.go({ view: "steps", agent: who.value, part: "", step: 0, only: "", at: 0 });
    const box = el("div", "", el("div", "tools", filters, el("span", "end", who)), strip, list);
    byId("stage").append(box);
    let offered = ""; // the agents in `who`

    function drawPicker({ overview }, state, hasFailed) {
        const names = JSON.stringify(overview.agents.map((a) => [a.id, a.name]));
        if (names !== offered) {
            offered = names;
            who.replaceChildren(...overview.agents.map((a) => {
                const option = el("option", "", a.name);
                option.value = a.id;
                return option;
            }));
        }
        who.value = state.agent || "main";
        const filter = (only, label) => {
            const node = press("pill", `only ${only}`, () => page.go({ only, step: 0, at: 0 }), label);
            node.setAttribute("aria-pressed", String(state.only === only));
            return node;
        };
        filters.replaceChildren(...(hasFailed ? [filter("", SAYS.all), filter("failed", SAYS.failed)] : []));
        filters.hidden = !hasFailed;
    }

    const isFailed = (s) => s.outcome === "failed" || s.type === "error";

    // The whole run as one line: a piece per step, as wide as it took. The list says the same in words.
    function drawStrip(steps, state) {
        const timed = steps.filter((s) => s.ms > 0 && !WAITING.includes(s.tool));
        const sum = timed.reduce((all, s) => all + s.ms, 0), width = byId("stage").clientWidth;
        let x = 0;
        strip.hidden = !timed.length;
        strip.replaceChildren(svg("svg", { width, height: HIGH, viewBox: `0 0 ${width} ${HIGH}`, "aria-hidden": "true" }, ...timed.map((s) => {
            const w = Math.max(1.5, s.ms / sum * width - 2), high = s.n === state.step ? 4 : 2;
            const color = isFailed(s) ? "fail" : s.type === "reply" ? "think" : "work";
            const piece = svg("g", { class: "piece" }, svg("rect", { class: "hold", x: x.toFixed(2), y: 0, width: w.toFixed(2), height: HIGH }),
                svg("rect", { class: `l ${color}`, x: x.toFixed(2), y: 9 - high / 2, width: w.toFixed(2), height: high }));
            piece.onclick = () => page.go({ step: s.n, only: "", at: 0 });
            x += s.ms / sum * width;
            return piece;
        })));
    }

    function openStep({ trace, overview }, n) {
        return el("div", "open-step", el("p", "", words.meaning(trace, n, overview).join(" ")), el("div", "bits",
            ...words.bits(trace, n).map((bit) => el("span", "", `${bit.label} `, el("b", "", bit.value))),
            ...words.links(trace, n, overview).map((link) => press("", `link ${link.label}`, () => page.go(link.go), link.label))));
    }

    function drawSteps(data, state, { isEntry, isQuiet }) {
        const { overview, trace } = data;
        const details = words.detailsOf(data, state), id = state.agent || "main";
        const back = details.back || { label: overview.agents.find((a) => a.id === id).name,
            go: { view: "agents", agent: id, part: "", step: 0, at: 0 } };
        page.drawInfo({ ...details, back }, { isWide: true, isQuiet });
        const steps = trace && trace.steps || [];
        drawPicker(data, state, steps.some(isFailed));
        drawStrip(steps, state);

        let turn = 0, opened = null, mine = null;
        const byNumber = new Map(steps.map((s) => [String(s.n), s]));
        list.replaceChildren(...details.rows.flatMap((row) => {
            const step = byNumber.get(row.label), isOpen = Boolean(step) && step.n === state.step, nodes = [];
            if (step && !state.only && step.turn !== turn)
                nodes.push(el("div", "turn", words.turn(turn = step.turn)));
            const node = press("s", `row ${row.key}`, () => page.go(row.go), el("span", "q", row.label),
                el("span", row.tone === "bad" ? "bad" : "", row.text), el("span", "n", row.end));
            node.setAttribute("aria-expanded", String(isOpen));
            nodes.push(node);
            if (isOpen)
                nodes.push(opened = openStep(data, step.n)), mine = node;
            return nodes;
        }));

        if (isQuiet)
            return;
        if (isEntry)
            scrollTo(0, 0);
        const { top, bottom } = mine ? mine.getBoundingClientRect() : {};
        if (mine && (bottom > innerHeight - 90 || top < 70))
            mine.scrollIntoView({ block: "center" });
        if (opened)
            page.say(opened.firstChild.textContent);
        if (isEntry) {
            motion.wipe(strip.firstChild);
            motion.rise([...list.children]);
        }
        else
            motion.move(opened, { opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }, 160);
    }

    function hideSteps(isHidden) {
        box.hidden = isHidden;
        if (!isHidden)
            return;
        strip.replaceChildren();
        list.replaceChildren();
        who.replaceChildren();
        offered = "";
    }

    Object.assign(page, { drawSteps, hideSteps });
})();
