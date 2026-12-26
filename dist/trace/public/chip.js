"use strict";
// The right half of Agents and Flame graph: blocks with art, words in empty strips, and how one drawing follows
// from another.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, svg, press, put, motion } = page;
    const flameApi = globalThis.metamorphFlame, words = globalThis.metamorphWords;
    const layout = globalThis.metamorphLayout, { linesOf } = globalThis.metamorphPattern;
    const { WEB } = layout, MOST = layout.most(WEB);
    const INK = { name: "#fff", value: "#9a9ca4", bad: "#ff8a7a" };
    const ZOOM_MS = 280;
    const FIRST_MS = 420, FIRST_ALL_MS = 1000; // the first load: each block, and all of them

    let count = 0; // drawings so far, for ids that never meet
    const GRADIENTS = (u) => {
        const ramp = (id, attrs, ...stops) => svg("linearGradient", { id: `${id}${u}`, ...attrs },
            ...stops.map(([offset, color]) => svg("stop", { offset, "stop-color": color })));
        return [ramp("a", {}, [0, "#ff9a76"], [0.45, "#ffc48a"], [0.75, "#5fb0ff"], [1, "#1ea7ff"]),
            ramp("b", {}, [0, "#ff2d72"], [0.45, "#b01fb0"], [1, "#4a35e0"]),
            ramp("c", { x2: 0, y2: 1 }, [0.15, "#000"], [0.95, "#fff"]),
            svg("mask", { id: `d${u}` }, svg("rect", { width: "100%", height: "100%", fill: `url(#c${u})` }))];
    };
    // Color comes from the position only: orange, blue, violet and pink in the four corners.
    const paint = (u) => [svg("rect", { width: "100%", height: "100%", fill: `url(#a${u})` }),
        svg("rect", { width: "100%", height: "100%", fill: `url(#b${u})`, mask: `url(#d${u})` })];

    const layers = el("div", "layers");
    const tip = el("span", ""), measures = el("span", "end"), under = el("div", "under", tip, measures);
    const tree = el("div", "sr"); // who started whom, for screen readers
    const die = el("div", "die", svg("svg", { viewBox: "0 0 428 428", "aria-hidden": "true" },
        svg("defs", {}, ...GRADIENTS("f"), svg("mask", { id: "ring" },
            svg("rect", { x: 7, y: 7, width: 414, height: 414, fill: "none", stroke: "#fff", "stroke-width": 13 }))),
        svg("g", { mask: "url(#ring)" }, ...paint("f"))), layers);
    byId("stage").append(die, under, tree);

    // ---- what is drawn ----

    // The blocks of the whole session, or of the shared block that the path of keys opens. null: the path leads nowhere.
    function blocksAt({ flame, overview }, path) {
        let only = null;
        for (const key of path ? path.split("/") : []) {
            const found = flameApi.agentsOf(flame, overview, { most: MOST, only }).find((b) => b.key === key);
            if (!found || found.agents.length < 2)
                return null;
            only = found.agents;
        }
        return flameApi.agentsOf(flame, overview, { most: MOST, only });
    }

    // { places, depth, members }: each place also knows its tip, the state it opens and the rows it stands for.
    function agentsDrawing(data, state) {
        const row = data.overview.agents.find((a) => a.id === state.agent);
        if (row) {
            const parts = words.partsOf(row);
            return { depth: Infinity, members: [row.id], places: layout.partsChip(parts, WEB).map((place, i) => ({ ...place,
                tip: words.tip(parts[i].name, parts[i].value), rows: [place.key], go: { ...state, part: place.key, at: 0 } })) };
        }
        // A part that is no path of blocks, such as a file page, leaves the chip of all agents.
        const open = blocksAt(data, state.part) ? state.part : "";
        const blocks = blocksAt(data, open);
        const byKey = new Map(blocks.map((b) => [b.key, b]));
        const path = open ? `${open}/` : "";
        return { depth: path.split("/").length, members: blocks.flatMap((b) => b.agents), places: layout.chipOf(blocks, WEB).map((place) => {
            const b = byKey.get(place.key), isOne = b.agents.length === 1;
            return { ...place, tip: words.tip(b.label, words.lengthOf(b)), rows: b.agents, start: b.start,
                go: { ...state, agent: isOne ? b.agents[0] : null, part: isOne ? "" : path + b.key, at: 0 } };
        }) };
    }
    function flameDrawing({ box: root }, state) {
        const isTokens = state.measure === "tokens";
        return { depth: 0, members: [], places: layout.flameOf(root, WEB).map((place) => {
            const box = flameApi.findBox(root, place.key), owner = flameApi.findBox(root, place.key.slice(0, Math.max(0, place.key.lastIndexOf("/"))));
            const name = owner && owner !== root ? SAYS.inside(box.label, owner.label) : box.label;
            return { ...place, tip: words.tip(name, words.lengthOf(box, isTokens)),
                rows: box.kind === "small" ? [box.key, ...box.children.map((c) => c.key)] : [box.key],
                go: { ...state, part: box.kind === "all" ? "" : box.key, at: 0 } };
        }) };
    }
    // The places a row stands for. "Bash, all agents" stands for every box named Bash.
    function placesOf(places, key) {
        const own = places.filter((p) => p.rows.includes(key));
        return own.length || !key.startsWith("all/") ? own : places.filter((p) => p.key.endsWith(key.slice(3)));
    }

    // ---- one drawing ----

    const boxPath = ({ x, y, w, h }) => `M${x} ${y}h${w}v${h}h${-w}z`;
    // One path for each thickness: a chip of 33 blocks has thousands of lines.
    function artOf(place) {
        const paths = new Map([[1.8, boxPath(place)]]);
        for (const [x1, y1, x2, y2, width] of place.art.flatMap((a) => linesOf(a, a.kind)))
            paths.set(width, `${paths.get(width) || ""}M${+x1.toFixed(2)} ${+y1.toFixed(2)}L${+x2.toFixed(2)} ${+y2.toFixed(2)}`);
        return [...paths].map(([width, d]) => svg("path", { d, "stroke-width": width }));
    }
    function wordNode(w) {
        const at = w.isSide ? { transform: `translate(${w.x + 0.8 * w.size} ${w.y + w.h}) rotate(-90)` } : { x: w.x, y: w.y + (w.h - w.size) / 2 + 0.8 * w.size };
        return svg("text", { ...at, "font-size": w.size, fill: INK[w.tone], ...(w.isBold && { "font-weight": 600 }) }, w.text);
    }

    function layerOf({ places }, chosen) {
        const u = ++count, isOff = (p) => chosen.length > 0 && !chosen.includes(p);
        const blocks = places.map((p) => svg("g", { opacity: !chosen.length ? 0.8 : isOff(p) ? 0.4 : 0.98 }, ...artOf(p)));
        const names = svg("g", {}, ...places.map((p) => svg("g", { opacity: isOff(p) ? 0.76 : 1 }, ...p.words.map(wordNode))));
        const picks = svg("g", { fill: "none", stroke: "#fff", "stroke-width": 3 },
            ...chosen.map((p) => svg("rect", { x: p.x + 1.5, y: p.y + 1.5, width: p.w - 3, height: p.h - 3 })));
        const art = svg("svg", { viewBox: `0 0 ${WEB.w} ${WEB.h}`, "aria-hidden": "true" },
            svg("defs", {}, ...GRADIENTS(u), svg("mask", { id: `m${u}`, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: WEB.w, height: WEB.h },
                svg("g", { fill: "none", stroke: "#fff" }, ...blocks))),
            svg("g", { mask: `url(#m${u})` }, ...paint(u)), names, picks);
        const hits = places.map((p) => {
            const node = press("hit", `block ${p.key}`, () => page.go(p.go));
            node.setAttribute("aria-label", p.tip);
            if (chosen.includes(p))
                node.setAttribute("aria-current", "true");
            return put(node, { left: (p.x + 0.75) / WEB.w * 100, top: (p.y + 0.75) / WEB.h * 100,
                width: (p.w - 1.5) / WEB.w * 100, height: (p.h - 1.5) / WEB.h * 100 }, "%");
        });
        return { node: el("div", "layer", art, ...hits), art, blocks, names, picks, hits, places };
    }

    // ---- from one drawing to the next ----

    let shown = null; // { layer, drawing, view } on the chip now
    const small = (b) => `translate(${b.x / 4}%,${b.y / 4}%) scale(${b.w / 400},${b.h / 400})`;
    const large = (b) => `scale(${400 / b.w},${400 / b.h}) translate(${-b.x / 4}%,${-b.y / 4}%)`;

    // On its way out it can't be clicked and holds no focus.
    function leave(node, transform, duration, easing) {
        node.inert = true;
        const going = motion.move(node, { opacity: 1, transform: "none" }, { opacity: 0, transform }, duration, { easing, fill: "both" });
        if (going)
            going.onfinish = () => node.remove();
        else
            node.remove();
    }

    // The blocks light up in the order the agents started.
    function lightUp({ blocks, names, places }) {
        const order = blocks.map((node, i) => ({ node, start: places[i].start ?? Infinity })).sort((a, b) => a.start - b.start || 0);
        const apart = Math.min(70, (FIRST_ALL_MS - FIRST_MS) / Math.max(1, order.length - 1));
        order.forEach(({ node }, i) => motion.move(node, { opacity: 0 }, { opacity: node.getAttribute("opacity") }, FIRST_MS, { delay: i * apart }));
        motion.move(names, { opacity: 0 }, { opacity: 1 }, 300, { delay: FIRST_MS });
    }

    // Shows how the new drawing follows from the old one. True: the rows on the left are new too.
    function follow(old, fresh, isFirst) {
        const { layer, drawing } = fresh;
        if (!old) {
            if (isFirst)
                lightUp(layer);
            else
                motion.move(layer.node, { opacity: 0 }, { opacity: 1 }, 200);
            return true;
        }
        if (old.view !== fresh.view) {
            motion.move(layer.node, { opacity: 0 }, { opacity: 1 }, 200);
            leave(old.layer.node, "none", 200);
            return true;
        }
        const isInto = drawing.depth > old.drawing.depth, isOutOf = drawing.depth < old.drawing.depth;
        const isSame = !isInto && !isOutOf && drawing.members.join() === old.drawing.members.join();
        const [outer, inner] = isInto ? [old.drawing, drawing] : [drawing, old.drawing];
        const block = (isInto || isOutOf) && outer.places.find((p) => inner.members.every((id) => p.rows.includes(id)));
        if (!block) {
            old.layer.node.remove();
            if (isSame)
                motion.move(layer.picks, { opacity: 0 }, { opacity: 1 }, 140);
            return !isSame;
        }
        old.layer.names.setAttribute("visibility", "hidden"); // Stretched letters look broken.
        const grow = { easing: motion.IN_OUT };
        motion.zooms(ZOOM_MS);
        motion.move(layer.node, { opacity: 0, transform: (isInto ? small : large)(block) }, { opacity: 1, transform: "none" }, ZOOM_MS, grow);
        leave(old.layer.node, (isInto ? large : small)(block), ZOOM_MS, motion.IN_OUT);
        return true;
    }

    // Rows and blocks are the same choices: pointing at one lights up the other.
    function pair({ hits, places }, rest) {
        const rows = [...byId("info").querySelectorAll("[data-ref]")];
        const mates = places.map(() => []);
        const point = (i, isOn) => {
            mates[i].forEach((row) => row.classList.toggle("on", isOn));
            tip.textContent = isOn ? places[i].tip : rest;
        };
        for (const row of rows) {
            const own = placesOf(places, row.dataset.ref).map((p) => places.indexOf(p));
            own.forEach((i) => mates[i].push(row));
            const light = (isOn) => () => own.forEach((i) => hits[i].classList.toggle("on", isOn));
            Object.assign(row, { onmouseenter: light(true), onmouseleave: light(false), onblur: light(false),
                onfocus: () => motion.isByKey() && light(true)() });
        }
        tip.textContent = rest;
        hits.forEach((node, i) => Object.assign(node, {
            onmouseenter: () => point(i, true), onmouseleave: () => point(i, false), onblur: () => point(i, false),
            onfocus: () => motion.isByKey() && point(i, true),
            onkeydown: (event) => {
                const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
                if (!step)
                    return;
                event.preventDefault();
                hits[(i + step + hits.length) % hits.length].focus();
            },
        }));
    }

    // The agents as a nested list with their parents, for screen readers.
    function drawTree({ overview }, rows) {
        const ends = new Map(rows.map((r) => [r.key, r.end]));
        const isKnown = (id) => overview.agents.some((a) => a.id === id);
        const under = (parent) => {
            const list = overview.agents.filter((a) => (isKnown(a.parentId) ? a.parentId : null) === parent);
            return list.length ? el("ul", "", ...list.map((a) => el("li", "", words.tip(a.name, ends.get(a.id)), under(a.id)))) : null;
        };
        const top = under(null);
        top.setAttribute("aria-label", SAYS.tree);
        tree.replaceChildren(top);
    }

    function drawMeasures(state) {
        const pill = (measure, label) => {
            const node = press("pill", `measure ${measure}`, () => state.measure === measure || page.go({ measure }), label);
            node.setAttribute("aria-pressed", String(state.measure === measure));
            return node;
        };
        measures.replaceChildren(...(state.view === "flame" ? [pill("time", SAYS.time), pill("tokens", SAYS.tokens)] : []));
    }

    function drawChip(data, state, { isFirst, isQuiet }) {
        const details = words.detailsOf(data, state), isFlame = state.view === "flame";
        const row = !isFlame && state.part === "Context" && data.overview.agents.find((a) => a.id === state.agent);
        page.drawInfo(details, { extra: row ? page.growth(row.contexts) : null, isQuiet });
        const drawing = isFlame ? flameDrawing(data, state) : agentsDrawing(data, state);
        const isPicked = state.part && (isFlame || state.agent !== null);
        const layer = layerOf(drawing, isPicked ? placesOf(drawing.places, state.part) : []);
        const old = shown;
        // A new click wins at once: no drawing but the last one stays, and what moved it stops.
        for (const node of [...layers.children]) {
            if (node !== old?.layer.node)
                node.remove();
        }
        old?.layer.node.getAnimations({ subtree: true }).forEach((a) => a.cancel());
        layers.append(layer.node);
        shown = { layer, drawing, view: state.view };
        const info = byId("info");
        if (follow(old, shown, isFirst))
            motion.enter(info);
        else
            motion.move(info.querySelector(".rows"), { opacity: 0 }, { opacity: 1 }, 140);
        pair(layer, isFlame || state.agent !== null ? SAYS.openBlock : SAYS.openAgent);
        drawMeasures(state);
        if (!isFlame && !state.agent && !state.part)
            drawTree(data, details.rows);
        else
            tree.replaceChildren();
    }

    // A running session got a new step: that agent's block brightens once.
    function brighten(grown) {
        if (!shown || shown.view !== "agents")
            return;
        const { art, places } = shown.layer;
        for (const p of places.filter((place) => place.rows.some((id) => grown.includes(id)))) {
            const glow = svg("rect", { x: p.x, y: p.y, width: p.w, height: p.h, fill: "#fff", opacity: 0 });
            art.append(glow);
            motion.move(glow, { opacity: 0.22 }, { opacity: 0 }, 600);
        }
    }

    function hideChip(isHidden) {
        die.hidden = under.hidden = tree.hidden = isHidden;
        if (!isHidden)
            return;
        layers.replaceChildren();
        tree.replaceChildren();
        measures.replaceChildren();
        tip.textContent = "";
        shown = null;
    }

    Object.assign(page, { MOST, blocksAt, drawChip, brighten, hideChip });
})();
