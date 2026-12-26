"use strict";
// Timeline: one quiet line per agent, in the order things happened, and Play.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, press, put, motion } = page;
    const flameApi = globalThis.metamorphFlame, words = globalThis.metamorphWords;
    const TOP = 40, LANE = 36, THICK = 2; // the lines are 2 px thick, one row per agent
    const APART = 4; // between lines of calls that overlap
    const REACH = 12; // the invisible area above and below a line
    const SMALLEST = 6, GAP = 48; // the shortest line, and a squeezed wait
    const NUMBER = / \d+$/; // at the end of a name
    const PLAY_MS = 9000, PLAY_STEPS = 20;
    const MARK_ROOM = 78, WAIT_ROOM = 96; // as wide as their words

    const listBox = el("div", "");
    byId("stage").append(listBox);
    let playing = null; // { begun, stop } while Play runs

    const isNarrow = (width) => width < 640;
    const nameWidth = (width, line) => isNarrow(width) ? 88 : line.rows.some((r) => r.name.length > 14) ? 190 : 130;
    const widthOf = () => byId("stage").clientWidth;

    // The Line for this width. The names stand to the left of it.
    function lineOf(flame, overview) {
        const width = widthOf();
        const make = (left) => flameApi.inOrder(flame, overview, { width: Math.max(60, width - left - 4), smallest: SMALLEST, gap: GAP });
        const line = make(130), left = nameWidth(width, line);
        return left === 130 ? line : make(left);
    }

    const swatch = (color, label) => el("span", "legend", el("i", `sw ${color}`), label);

    function drawTimeline(data, state, { isEntry, isQuiet }) {
        const { flame, overview, line } = data;
        const resume = isQuiet && playing ? playing.begun : null;
        playing?.stop();
        page.drawInfo(words.detailsOf(data, { ...state, part: "" }), { isWide: true, isQuiet });
        const open = /^(.+)@(\d+)$/.exec(state.part);
        const picked = open && flameApi.barOf(line, open[1], Number(open[2]));
        const details = picked && words.detailsOf(data, state);
        if (details)
            byId("info").firstChild.replaceWith(page.backNode(details.back));
        const width = widthOf(), left = width - 4 - line.width, floor = TOP + line.rows.length * LANE + 6;
        const nameOf = (id) => line.rows.find((r) => r.agent === id).name;

        // One entry per line, row by row and in order of time.
        const bars = line.rows.flatMap((row, i) => [...row.bars].sort((a, b) => a.start - b.start || a.lane - b.lane)
            .map((bar) => ({ bar, row, y: TOP + i * LANE + (LANE - THICK) / 2 + bar.lane * APART })));
        const isOpen = ({ bar }) => bar === picked;
        const nodes = bars.map((one) => {
            const { bar, row, y } = one, above = bar.lane ? 1 : REACH;
            const mark = put(el("i", bar.gray ? "think" : "work"), { top: above, width: Math.max(THICK, bar.w - 3) });
            const go = { view: "timeline", agent: row.agent, part: isOpen(one) ? "" : bar.key, step: 0, at: 0 };
            const node = press(`b${isOpen(one) ? " open" : picked ? " off" : ""}`, `bar ${bar.key}`, () => page.go(go), mark);
            node.setAttribute("aria-label", words.barLine(bar, row.name));
            node.setAttribute("aria-expanded", String(isOpen(one)));
            return put(node, { left: left + bar.x, top: y - above, width: bar.w, height: above + THICK + REACH });
        });

        const names = line.rows.map((row, i) => {
            const indent = Math.min(row.depth, 3) * (isNarrow(width) ? 8 : 14);
            const node = press("lane", `lane ${row.agent}`, () => page.go({ view: "agents", agent: row.agent, part: "", step: 0, at: 0 }),
                el("span", "c", row.name.replace(NUMBER, "")), (NUMBER.exec(row.name) || [""])[0]); // a cut name keeps its number
            node.setAttribute("aria-label", SAYS.open(row.name));
            node.title = row.name;
            return put(node, { left: indent, top: TOP + i * LANE, maxWidth: left - indent - 8 });
        });
        const isIdle = (id) => overview.agents.some((a) => a.id === id && a.time && !a.time.missing);
        const idle = line.rows.map((row, i) => row.state === "known" ? null
            : put(el("span", "small", isIdle(row.agent) ? SAYS.none : SAYS.unknown), { left, top: TOP + i * LANE + 9 }));
        const ups = line.marks.map((m) => put(el("i", "up"), { left: left + m.x, top: TOP - 4, height: floor - TOP + 4 }));
        let taken = 0; // up to here the words of a wait stand
        const waits = line.waits.flatMap((w) => {
            const middle = left + w.x + w.w / 2;
            const dots = put(el("i", "wait"), { left: middle, top: 22, height: floor - 22 });
            const from = Math.min(Math.max(0, middle - WAIT_ROOM / 2), width - WAIT_ROOM);
            if (from < taken)
                return [dots];
            taken = from + WAIT_ROOM;
            return [put(el("span", "small middle", w.what), { left: from, top: 1, width: WAIT_ROOM }), dots];
        });
        const dots = line.rows.flatMap((row, i) => row.fails.map((f) =>
            put(el("i", "dot"), { left: left + f.x - 4.5, top: TOP + i * LANE + LANE / 2 - 4.5 + f.lane * APART })));
        const head = put(el("i", "head"), { height: floor - 26 });
        head.hidden = true;
        const graph = put(el("div", "graph", ...ups, ...waits, ...names, ...idle, ...nodes, ...dots, head), { height: floor });
        graph.setAttribute("role", "group");
        graph.setAttribute("aria-label", SAYS.graph);

        const rest = picked ? "" : SAYS.point, told = el("p", "now", rest);
        const every = line.width / 4 < MARK_ROOM ? 2 : 1; // no room for all four words
        const axis = el("div", "axis", put(el("i", "floor"), { left }), ...line.marks.filter((m, i) => i % every === 0)
            .map((m) => put(el("span", "small", words.at(m.ms)), { left: left + m.x, top: 9 })));
        const foot = el("div", "foot", line.end ? axis : null, told);
        const play = press("play", "play", () => playing ? playing.stop() : replay(performance.now()), SAYS.play);
        const tools = el("div", "tools", swatch("think", SAYS.thinking), swatch("work", SAYS.using), swatch("fail", SAYS.wrong),
            el("span", "end", line.end ? play : null));
        const below = el("div", "detail", ...(details ? [el("h2", "", details.title), el("p", "sub", details.sub), ...page.listNodes(details)] : []));
        listBox.replaceChildren(tools, el("div", "", graph, foot), below);

        wire();
        if (isEntry) // In the order it happened.
            nodes.forEach((node, i) => motion.move(node, { opacity: 0, transform: "translateX(-8px)" }, { opacity: 1, transform: "none" }, 220,
                { delay: bars[i].bar.x / line.width * 420 }));
        else
            motion.move(below, { opacity: 0 }, { opacity: 1 }, 140);
        if (picked && !isQuiet) {
            below.scrollIntoView({ block: "nearest" });
            page.say(`${details.title}. ${details.sub}`);
        }
        if (resume !== null)
            replay(resume);

        // Pointing at a line changes the one line of words below the graph.
        function wire() {
            const start = Math.max(0, bars.findIndex(isOpen));
            const tell = (i) => {
                if (playing)
                    return;
                const { bar, row } = bars[i], text = words.barLine(bar, row.name);
                const title = words.detailsOf(data, { view: "timeline", agent: row.agent, part: bar.key, at: 0 }).title;
                told.replaceChildren(el("b", "", title), text.slice(title.length));
            };
            const hush = () => { if (!playing) told.textContent = rest; };
            nodes.forEach((node, i) => {
                node.tabIndex = i === start ? 0 : -1; // one stop for Tab; the arrow keys go on from there
                Object.assign(node, { onmouseenter: () => tell(i), onmouseleave: hush, onblur: hush,
                    onfocus: () => {
                        nodes.forEach((other) => { other.tabIndex = -1; });
                        node.tabIndex = 0;
                        if (motion.isByKey())
                            tell(i);
                    },
                    onkeydown: (event) => {
                        const to = next(i, event.key);
                        if (to === null)
                            return;
                        event.preventDefault();
                        nodes[to].focus();
                    } });
            });
        }
        // Left and right go along, up and down to the nearest line of the next agent.
        function next(i, key) {
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
            if (!step)
                return null;
            if (key === "ArrowRight" || key === "ArrowLeft")
                return (i + step + bars.length) % bars.length;
            let to = i;
            while (bars[to] && bars[to].row === bars[i].row)
                to += step;
            if (!bars[to])
                return i;
            const far = (n) => Math.abs(bars[n].bar.x - bars[i].bar.x), row = bars[to].row;
            let best = to;
            for (; bars[to] && bars[to].row === row; to += step)
                best = far(to) < far(best) ? to : best;
            return best;
        }

        // A line sweeps across; lines light up as they happened.
        function replay(begun) {
            let frame = 0;
            const lit = nodes.map(() => "");
            const whole = line.end > 600000 ? 60000 : 1000; // the time below goes on in calm steps
            const show = (part) => {
                const x = part * line.width, ms = flameApi.msOf(line, x);
                bars.forEach(({ bar }, i) => {
                    const o = x < bar.x ? ".12" : x < bar.x + bar.w ? "1" : ".5";
                    if (lit[i] !== o)
                        nodes[i].style.opacity = lit[i] = o;
                });
                head.style.transform = `translateX(${left + x}px)`;
                const text = words.atWork(Math.floor(ms / whole) * whole, flameApi.othersAt(flame, null, ms, 0), overview);
                if (told.textContent !== text)
                    told.textContent = text;
            };
            const tick = (at) => {
                const part = Math.max(0, (at - begun) / PLAY_MS);
                if (part >= 1)
                    return playing.stop();
                show(motion.less.matches ? Math.floor(part * PLAY_STEPS) / PLAY_STEPS : part); // steps instead of a sweep
                frame = requestAnimationFrame(tick);
            };
            playing = { begun, stop: () => {
                cancelAnimationFrame(frame);
                playing = null;
                head.hidden = true;
                nodes.forEach((node) => { node.style.opacity = ""; });
                play.textContent = SAYS.play;
                told.textContent = rest;
            } };
            head.hidden = false;
            play.textContent = SAYS.stop;
            tick(performance.now());
        }
    }

    function hideTimeline(isHidden) {
        listBox.hidden = isHidden;
        if (!isHidden)
            return;
        playing?.stop();
        listBox.replaceChildren();
    }

    Object.assign(page, { lineOf, drawTimeline, hideTimeline });
})();
