"use strict";
// The left half: Back, a large name, one sentence, a few numbers, then rows. Draws the Details of words.js.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, svg, press, say } = page;
    const words = globalThis.metamorphWords;
    const PAGE = 8; // rows shown at once; the list of all agents scrolls
    const LONG = 12, WORDY = 22; // letters that fit the narrow columns for names and for the words at the end

    // What went wrong is said in soft red, the time before it stays gray. `wrong` is how the line ends.
    function endOf(row) {
        const text = row.text ? `${row.end}, ${row.text}` : row.end;
        return row.wrong ? [text.slice(0, -row.wrong.length), el("span", "bad", row.wrong)] : [text];
    }

    // In a list with bars a long name is cut: in front of its number, which stays.
    function nameNode(label, isShare) {
        const [head, tail] = words.nameParts(label);
        const node = isShare && tail
            ? el("span", "c numbered", el("span", "stem", head), el("span", "digits", tail))
            : el("span", "c", label);
        node.title = label;
        return node;
    }

    function rowNode(row, isShare) {
        const name = nameNode(row.label, isShare);
        let kids;
        if (isShare) {
            const bar = row.bar === null ? el("span", "") : el("span", "bar", el("i", "fill"));
            if (bar.firstChild)
                bar.firstChild.style.width = `${row.bar && Math.max(1, row.bar * 100)}%`;
            kids = [name, bar, el("span", "e", ...endOf(row))];
        }
        else {
            // A part of an agent has one line of words: it stands in the middle.
            const isLine = !row.text && row.go;
            kids = [name, el("span", row.tone === "bad" ? "d bad" : "d", isLine ? row.end : row.text), el("span", "e", isLine ? "" : row.end)];
        }
        const className = isShare ? "r share" : "r";
        const node = row.go ? press(className, `row ${row.key}`, () => page.go(row.go), ...kids) : el("div", className, ...kids);
        node.dataset.ref = row.key;
        return node;
    }

    function rowsNode(rows) {
        if (!rows.length)
            return null;
        const isShare = rows.some((r) => r.bar !== null);
        const isLong = rows.some((r) => r.label.length > LONG), isWordy = rows.some((r) => r.end.length + r.text.length > WORDY);
        const kind = isShare ? ` bars${isLong ? " names" : ""}${isWordy ? " wordy" : ""}` : "";
        return el("div", `rows${kind}${rows.length > PAGE ? " long" : ""}`, ...rows.map((r) => rowNode(r, isShare)));
    }

    // The rows, then the ways to more of them, then one small note. "Next" and "Previous" keep the focus while paging.
    const listNodes = (d) => [rowsNode(d.rows),
        d.more.length ? el("div", "more", ...d.more.map((m) => press("note", m.key || m.label.split(" ")[0],() => page.go(m.go), m.label))) : null,
        d.note ? el("p", "note", d.note) : null];

    const backNode = (back) => back ? press("back", "back", () => page.go(back.go), `‹ ${back.label}`) : el("div", "back", SAYS.session);

    // The size of the context at each request. An unknown one leaves a gap.
    function growth(contexts) {
        const known = (contexts || []).filter((n) => n !== null);
        if (known.length < 2)
            return null;
        const W = 520, H = 96, top = Math.max(...known) || 1;
        let d = "", isOpen = false;
        contexts.forEach((n, i) => {
            if (n !== null)
                d += `${isOpen ? "L" : "M"}${(i / (contexts.length - 1) * W).toFixed(1)} ${(H - n / top * (H - 8)).toFixed(1)}`;
            isOpen = n !== null;
        });
        const from = words.short(known[0]), to = words.short(known[known.length - 1]);
        return el("div", "line", svg("svg", { viewBox: `0 0 ${W} ${H + 20}`, role: "img", "aria-label": SAYS.grew(from, to) },
            svg("defs", {}, svg("linearGradient", { id: "growth", gradientUnits: "userSpaceOnUse", x1: 0, x2: W },
                svg("stop", { "stop-color": "#ffa05c" }), svg("stop", { offset: 1, "stop-color": "#ff5f6d" }))),
            svg("path", { d, fill: "none", stroke: "url(#growth)", "stroke-width": 2.5 }),
            svg("path", { d: `M0 ${H}H${W}`, stroke: "#24262c" }),
            svg("g", { fill: "#9a9ca4", "font-size": 12 }, svg("text", { y: H + 16 }, SAYS.from(from)),
                svg("text", { x: W, y: H + 16, "text-anchor": "end" }, SAYS.to(to)))));
    }

    // "about 8 min, some time unknown": only the first part is large.
    function numNode({ value, label }) {
        const [first, ...rest] = value.split(", ");
        return el("div", "", el("b", "", first), el("span", "", [label, ...rest].join(", ")));
    }

    function drawInfo(d, { isWide = false, extra = null, isQuiet = false } = {}) {
        const info = byId("info"), scrolled = isQuiet ? info.querySelector(".rows")?.scrollTop : 0;
        info.replaceChildren(...[backNode(d.back), el("h1", "", d.title), el("p", "sub", d.sub),
            isWide ? null : el("div", "nums", ...d.nums.map(numNode)),
            extra, ...(isWide ? [] : listNodes(d))].filter(Boolean));
        if (scrolled)
            info.querySelector(".rows").scrollTop = scrolled;
        if (!isQuiet)
            say(`${d.title}. ${isWide ? d.sub : d.nums.map((n) => `${n.value} ${n.label}`).join(", ")}`);
    }

    Object.assign(page, { drawInfo, listNodes, backNode, growth });
})();
