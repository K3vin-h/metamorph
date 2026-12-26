"use strict";
// Steps: a plain list of one agent. The detail opens under the step you click.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, svg, press, motion } = page;
    const words = globalThis.metamorphWords;
    const HIGH = 18;

    // These stay, so a rebuild doesn't close the list of agents while it is open.
    const filters = el("span", "filters"), who = el("select", ""), strip = el("div", "strip"), list = el("div", "");
    who.setAttribute("aria-label", SAYS.pick);
    who.dataset.key = "who";
    who.onchange = () => page.go({ view: "steps", agent: who.value, part: "", step: 0, only: "", at: 0 });
    const box = el("div", "", el("div", "tools", filters, el("span", "end", who)), strip, list);
    byId("stage").append(box);
    let offered = ""; // the agents in `who`
    let shown = null; // { trace, only, step, opened, rows, pieces }: the list on the screen, and what is open in it
    let awaited = 0; // a step that was opened before its row was there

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

    // The whole run as one line: a piece per step, as wide as it took. The list says the same in words.
    function drawStrip(steps) {
        const timed = steps.filter((s) => s.ms > 0 && !words.WAITING.includes(s.tool));
        const sum = timed.reduce((all, s) => all + s.ms, 0), width = byId("stage").clientWidth;
        let x = 0;
        const pieces = new Map();
        strip.hidden = !timed.length;
        strip.replaceChildren(svg("svg", { width, height: HIGH, viewBox: `0 0 ${width} ${HIGH}`, "aria-hidden": "true" }, ...timed.map((s) => {
            const w = Math.max(1.5, s.ms / sum * width - 2);
            const color = words.isFailed(s) ? "fail" : s.type === "reply" ? "think" : "work";
            const line = svg("rect", { class: `l ${color}`, x: x.toFixed(2), y: 8, width: w.toFixed(2), height: 2 });
            const piece = svg("g", { class: "piece" }, svg("rect", { class: "hold", x: x.toFixed(2), y: 0, width: w.toFixed(2), height: HIGH }), line);
            pieces.set(s.n, line);
            piece.onclick = () => page.go({ step: s.n, only: "", at: 0 });
            x += s.ms / sum * width;
            return piece;
        })));
        return pieces;
    }

    function openStep({ trace, overview }, n) {
        return el("div", "open-step", el("p", "", words.meaning(trace, n, overview).join(" ")), el("div", "bits",
            ...words.bits(trace, n).map((bit) => el("span", "", `${bit.label} `, el("b", "", bit.value))),
            ...words.links(trace, n, overview).map((link) => press("", `link ${link.label}`, () => page.go(link.go), link.label))));
    }

    // Everything but the open step.
    function drawList(data, state, isQuiet) {
        const { trace } = data, details = words.detailsOf(data, state), steps = trace && trace.steps || [];
        page.drawInfo(details, { isWide: true, isQuiet });
        drawPicker(data, state, steps.some(words.isFailed));
        shown = { trace, only: state.only, step: 0, opened: null, rows: new Map(), pieces: drawStrip(steps) };
        let turn = 0;
        const byNumber = new Map(steps.map((s) => [String(s.n), s]));
        list.replaceChildren(...details.rows.flatMap((row) => {
            const step = byNumber.get(row.label), n = Number(row.label), nodes = [];
            if (step && !state.only && step.turn !== turn)
                nodes.push(el("div", "turn", words.turn(turn = step.turn)));
            const node = press("s", `row ${row.key}`, () => page.go({ step: shown.step === n ? 0 : n }), el("span", "q", row.label),
                el("span", row.tone === "bad" ? "bad" : "", row.text), el("span", "n", row.end));
            node.setAttribute("aria-expanded", "false");
            shown.rows.set(n, node);
            nodes.push(node);
            return nodes;
        }));
    }

    // Closes the open step and opens another: only these two rows change.
    function openRow(data, step) {
        const mark = (n, isOpen) => {
            shown.rows.get(n)?.setAttribute("aria-expanded", String(isOpen));
            const line = shown.pieces.get(n);
            line?.setAttribute("y", isOpen ? 7 : 8);
            line?.setAttribute("height", isOpen ? 4 : 2);
        };
        mark(shown.step, false);
        shown.opened?.remove();
        const mine = data.trace && shown.rows.get(step) || null;
        Object.assign(shown, { step, opened: mine && openStep(data, step) });
        mark(step, true);
        mine?.after(shown.opened);
        return mine;
    }

    function reveal(node) {
        const { top, bottom } = node.getBoundingClientRect();
        if (bottom > innerHeight - 90 || top < 70)
            node.scrollIntoView({ block: "center" });
    }

    function drawSteps(data, state, { isEntry, isQuiet }) {
        if (isQuiet || !shown || !data.trace || shown.trace !== data.trace || shown.only !== state.only)
            drawList(data, state, isQuiet);
        const mine = openRow(data, state.step), { opened } = shown;
        const isLate = Boolean(mine) && awaited === state.step;
        awaited = mine ? 0 : isQuiet ? awaited : state.step;

        if (isQuiet) {
            if (isLate)
                reveal(mine);
            return;
        }
        if (isEntry)
            scrollTo(0, 0);
        if (mine)
            reveal(mine);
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
        filters.replaceChildren();
        offered = "";
        shown = null;
        awaited = 0;
    }

    Object.assign(page, { drawSteps, hideSteps });
})();
