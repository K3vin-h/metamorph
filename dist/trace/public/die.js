"use strict";
// The chip: a square die whose seven blocks are buttons, with the scene's marks drawn as SVG.
(() => {
    const page = globalThis.tracePage;
    const { el, button, short } = page;
    const SVG = "http://www.w3.org/2000/svg";

    function svg(tag, attrs) {
        const node = document.createElementNS(SVG, tag);
        for (const [name, value] of Object.entries(attrs))
            node.setAttribute(name, value);
        return node;
    }

    // A broken mark is two pieces with a gap across its longer side.
    function pieces({ x, y, w, h, tone, broken }) {
        const rect = (x, y, w, h) => svg("rect", { class: `ov-tone-${tone}`, x, y, width: w, height: h });
        if (!broken)
            return [rect(x, y, w, h)];
        return w >= h ? [rect(x, y, w * 0.38, h), rect(x + w * 0.62, y, w * 0.38, h)]
            : [rect(x, y, w, h * 0.38), rect(x, y + h * 0.62, w, h * 0.38)];
    }

    // scene: what sceneOf returns. Returns the die and its buttons by block id.
    function drawDie(scene, pick) {
        const buttons = new Map();
        const cells = scene.blocks.map((block) => {
            const art = svg("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" });
            art.append(...block.marks.flatMap(pieces));
            const value = block.number === null ? "unknown" : block.number.toLocaleString("en-US");
            // Short in the block, in full in the callout.
            const seen = block.number === null ? "unknown" : short(block.number);
            // The chip's three looks: known, unknown, closed.
            const cell = button(`ov-cell ov-block-${block.state}`, el("span", "ov-cell-head",
                el("span", "ov-cell-name", block.name), " ", el("span", "ov-cell-value", seen)), art);
            cell.dataset.block = block.id;
            const [left, top, width, height] = block.at;
            // Set through the object, which the page's policy allows; a style attribute it would not.
            Object.assign(cell.style, { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` });
            // The name starts with the words on the button, so that saying them finds it.
            const full = seen === value ? "" : ` (${value})`;
            cell.setAttribute("aria-label", `${block.name} ${seen}${full}. ${block.sentence}`);
            cell.addEventListener("click", () => pick(block.id));
            buttons.set(block.id, cell);
            return cell;
        });
        const face = el("div", "ov-face", el("div", "ov-inner", ...cells));
        const die = el("div", "ov-die", face);
        die.setAttribute("role", "group");
        die.setAttribute("aria-label", `Chip of ${scene.label}`);
        return { die, buttons };
    }

    Object.assign(page, { drawDie });
})();
