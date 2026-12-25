"use strict";
// The art of one rectangle of the chip as lines [x1, y1, x2, y2, width]. Runs in Node and as a plain browser script.
(() => {
    const SMALLEST = 9;
    // Each cap is at or above what fills the whole 400 x 400 chip, so only larger pixel pictures reach it.
    const fit = (size, each, cap = 16) => Math.min(cap, Math.max(1, Math.round(size / each)));
    const box = (x, y, w, h, t) => [[x, y, x + w, y, t], [x + w, y, x + w, y + h, t], [x + w, y + h, x, y + h, t], [x, y + h, x, y, t]];

    const KINDS = {
        // Tall nested rails with a comb below: the model.
        rails({ x, y, w, h }) {
            const out = [], count = fit(w, 50), each = w / count;
            for (let i = 0; i < count; i++) {
                const left = x + i * each;
                if (i)
                    out.push([left, y, left, y + h, 2]);
                for (let j = 0; j < 3; j++) {
                    const inset = each * (0.18 + j * 0.11), top = y + h * (0.12 + j * 0.09), end = y + h * 0.92;
                    if (each - 2 * inset > 2)
                        out.push([left + inset, end, left + inset, top, 1], [left + inset, top, left + each - inset, top, 1],
                            [left + each - inset, top, left + each - inset, end, 1]);
                }
                for (let j = 1; j < 9; j++)
                    out.push([left + each * j / 9, y + h * 0.94, left + each * j / 9, y + h, 0.8]);
            }
            return out;
        },
        // Small cells, each with an inner box and five bars: Bash and other tools.
        cells({ x, y, w, h }) {
            const out = [], columns = fit(w, 25), rows = fit(h, 38), cw = w / columns, ch = h / rows;
            for (let j = 0; j < rows; j++) {
                const top = y + j * ch;
                if (j)
                    out.push([x, top, x + w, top, 1.6]);
                for (let i = 0; i < columns; i++) {
                    const left = x + i * cw;
                    if (i)
                        out.push([left, top, left, top + ch, 1.2]);
                    out.push(...box(left + cw * 0.3, top + ch * 0.24, cw * 0.4, ch * 0.52, 0.8));
                    for (let n = 1; n < 6; n++) {
                        const at = top + ch * (0.24 + 0.087 * n);
                        out.push([left + cw * 0.3, at, left + cw * 0.7, at, 0.7]);
                    }
                }
            }
            return out;
        },
        // Stacked lines between two uprights: reading.
        lines({ x, y, w, h }) {
            const out = [], count = fit(h, 7, 64);
            for (let i = 1; i < count; i++) {
                const inset = i % 3 ? w * 0.12 : 0, at = y + h * i / count;
                out.push([x + inset, at, x + w - inset, at, i % 3 ? 0.8 : 1.4]);
            }
            out.push([x + w * 0.12, y, x + w * 0.12, y + h, 1], [x + w * 0.88, y, x + w * 0.88, y + h, 1]);
            return out;
        },
        // Nested frames with two stubs: editing.
        frames({ x, y, w, h }) {
            const out = [], side = Math.min(w, h);
            for (let j = 1; j < 6; j++) {
                const inset = side * 0.075 * j;
                out.push(...box(x + inset, y + inset, w - 2 * inset, h - 2 * inset, j % 2 ? 1.3 : 0.8));
            }
            out.push([x, y + h / 2, x + side * 0.37, y + h / 2, 1], [x + w - side * 0.37, y + h / 2, x + w, y + h / 2, 1]);
            return out;
        },
    };

    function linesOf(rect, kind) {
        const { x, y, w, h } = rect;
        if (w < SMALLEST || h < SMALLEST)
            return [];
        return [...KINDS[kind](rect), [x, y, x + w, y, 1.4], [x, y + h, x + w, y + h, 1.4]];
    }

    const api = { linesOf };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphPattern = api;
})();
