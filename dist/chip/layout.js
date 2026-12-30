"use strict";
// Where the blocks, their words and their art go, in whole numbers, for the SVG of the page and the picture
// and characters of the terminal. Runs in Node and as a plain browser script.
(() => {
    const WEB = { w: 400, h: 400, minW: 64, minH: 50, isText: false };
    const cellsSpace = (columns, rows) => ({ w: columns - 2, h: rows - 2, minW: 10, minH: 4, isText: true });
    const MAIN_LEAST = 0.3, MAIN_MOST = 0.6;
    const PART_LEAST = 9; // the lowest art of one part of a block, as pattern.js draws nothing lower; 1 in characters
    const ROOT_HIGH = 48, AGENTS_HIGH = 112; // flame rows of the web chip
    const FEW = 8; // so many blocks may stand beside main wherever their smallest sizes fit
    const NEAR = 1.5; // a block that lacks up to a third of its fair area is near enough
    const NARROW = new Set("ilj.,:- ");
    const BROAD = new Set("mwMW×");

    // Looked up when called, so the page may load the files in any order.
    const words = () => globalThis.metamorphWords || require("./words.js");

    const total = (list) => list.reduce((sum, n) => sum + (n || 0), 0);

    function wide(text, size, isBold) {
        let sum = 0; // in hundredths, so the rounding up is exact
        for (const c of text)
            sum += BROAD.has(c) ? 95 : NARROW.has(c) ? 35 : 62;
        return Math.ceil(size * sum * (isBold ? 105 : 100) / 10000);
    }

    // Shares a whole total: each at least `min`, the rest in proportion.
    function spread(values, sum, min) {
        if (min * values.length > sum)
            throw new RangeError(`${values.length} parts of at least ${min} don't fit in ${sum}`);
        if (!values.length)
            return [];
        const given = values.map((v) => v || 0);
        const all = given.some((v) => v > 0) ? given : given.map(() => 1);
        const out = all.map(() => null);
        let left = sum, rest = total(all), isDone = false;
        while (!isDone) {
            isDone = true;
            const room = left, shares = rest;
            all.forEach((v, i) => {
                if (out[i] === null && v * room < min * shares) {
                    out[i] = min;
                    left -= min;
                    rest -= v;
                    isDone = false;
                }
            });
        }
        const open = [];
        let spare = left;
        all.forEach((v, i) => {
            if (out[i] !== null)
                return;
            out[i] = Math.floor(v * left / rest);
            spare -= out[i];
            open.push({ i, over: v * left % rest });
        });
        open.sort((a, b) => b.over - a.over || a.i - b.i);
        for (let k = 0; k < spare; k++)
            out[open[k].i]++;
        return out;
    }

    const placeOf = (key, { x, y, w, h }) => ({ key, x, y, w, h, art: [], words: [] });

    function addArt(place, top, kind, bottom = place.y + place.h) {
        if (bottom > top)
            place.art.push({ x: place.x, y: top, w: place.w, h: bottom - top, kind });
    }

    // Adds one line of words if all of it fits. `pad` is kept free left and right.
    function line(place, space, { text, x, y, size, tone = "value", isBold = false, pad = x - place.x }) {
        const w = space.isText ? text.length : wide(text, size, isBold);
        const h = space.isText ? 1 : isBold ? size : 14; // names are as high as their size, other words 14
        if (x - place.x + w + pad > place.w || y + h > place.y + place.h)
            return false;
        place.words.push({ text, x, y, w, h, size: space.isText ? 1 : size, tone, isBold, isSide: false });
        return true;
    }

    // The name upright, in a box `thick` wide that starts `from` below the top.
    function upright(place, text, { size, thick, from, spare }) {
        const long = wide(text, size, true);
        if (place.w < thick + 2 || from + long + spare > place.h)
            return null;
        place.words.push({ text, x: place.x + Math.floor((place.w - thick) / 2), y: place.y + from, w: thick, h: long,
            size, tone: "name", isBold: true, isSide: true });
        return { top: from + long + Math.min(spare, 8), isFlat: false, isSide: true };
    }

    // A long name on several rows, broken at spaces and after hyphens.
    function wrapped(place, space, text, size, most) {
        const [x, y, step] = space.isText ? [1, 0, 1] : [4, 6, size + 2];
        const wider = (row) => space.isText ? row.length : wide(row, size, true);
        const rows = [];
        for (const piece of text.split(/(?<=-)| /)) {
            const last = rows[rows.length - 1];
            const joined = last && `${last}${last.endsWith("-") ? "" : " "}${piece}`;
            if (last && wider(joined) <= place.w - 2 * x)
                rows[rows.length - 1] = joined;
            else
                rows.push(piece);
        }
        const before = place.words.length;
        if (rows.length <= most && rows.every((row, i) => line(place, space, { text: row, x: place.x + x, y: place.y + y + i * step, size, tone: "name", isBold: true })))
            return { top: space.isText ? rows.length : y + (rows.length - 1) * step + size + 4, isFlat: false, isSide: false };
        place.words.length = before;
        return null;
    }

    // What a group or the rest holds: "×24", or "+12" for "12 small". A number alone would read as the name of an agent.
    function counted(place, space, text) {
        const small = /^(\d+) small$/.exec(text);
        const [mark] = small ? [`+${small[1]}`] : /×\d+$/.exec(text) || [];
        if (!mark)
            return null;
        const dx = space.isText ? 1 : Math.max(1, Math.floor((place.w - wide(mark, 10, true)) / 2));
        const isFit = line(place, space, { text: mark, x: place.x + dx, y: place.y + (space.isText ? 0 : 4), size: space.isText ? 1 : 10,
            tone: "name", isBold: true });
        return isFit ? { top: space.isText ? 1 : 18, isFlat: false, isSide: false } : null;
    }

    // The name at the top, else on its side, else shorter. `top` is where the art may start below it.
    function heading(place, space, text, { size, x, y = x, below }) {
        const isText = space.isText;
        const first = isText ? { x: place.x + 1, y: place.y, size: 1 } : { x: place.x + x, y: place.y + y, size };
        if (line(place, space, { ...first, text, tone: "name", isBold: true }))
            return { top: isText ? 1 : below, isFlat: true, isSide: false };
        const found = isText ? wrapped(place, space, text, 1, Infinity) || counted(place, space, text)
            : upright(place, text, { size: 12, thick: 12, from: 14, spare: 20 }) || wrapped(place, space, text, 12, 2)
                || wrapped(place, space, text, 10, 2) || upright(place, text, { size: 10, thick: 10, from: 4, spare: 4 })
                || wrapped(place, space, text, 10, 3) || counted(place, space, text);
        return found || { top: 0, isFlat: false, isSide: false };
    }

    // One block of `chipOf`: the name, then what it did, stacked.
    function agentPlace(block, rect, space) {
        const place = placeOf(block.key, rect);
        const isText = space.isText;
        const isBig = isText ? rect.w >= 20 && rect.h >= 8 : rect.w > 120 && rect.h > 120;
        const usual = isBig && rect.h > 200 ? 66 : 57;
        const head = heading(place, space, block.label, isBig ? { size: 20, x: 16, below: usual } : { size: 12, x: 9, below: 28 });
        const strip = isText ? 1 : 20; // one line of words above its art, in a big block
        const gap = !isBig ? 0 : isText ? 1 : rect.h > 200 ? 27 : 24;
        const pad = isText ? 1 : 16;
        let top = rect.y + head.top;
        if (isBig && !isText)
            top = rect.y + (head.isFlat ? usual : Math.max(usual, head.top + strip)); // below a tall name
        if (block.state !== "known") {
            const text = block.state === "none" && !block.missing ? "no work" : "unknown";
            if (isBig)
                line(place, space, { text, x: rect.x + pad, y: isText ? top : top - strip, size: 12 });
            return place;
        }
        if (isBig && isText)
            top += 1; // the row of the first words
        const least = isText ? 1 : PART_LEAST;
        const room = rect.y + rect.h - top;
        const fits = Math.floor((room + gap) / (least + gap));
        // A part that does not say for itself is as guessed as its block.
        let parts = block.parts.filter((p) => p.value > 0).map((p) => ({ ...p, about: p.about ?? block.about }));
        if (!parts.length || fits < 1)
            return place;
        if (parts.length > fits) {
            const joined = parts.slice(fits - 1);
            const value = total(joined.map((p) => p.value));
            const missing = joined.some((p) => p.missing);
            const about = joined.some((p) => p.about);
            parts = [...parts.slice(0, fits - 1), { label: `${joined.length} more`, art: "cells", value, missing, about }];
        }
        const tall = spread(parts.map((p) => p.value), room - gap * (parts.length - 1), least);
        parts.forEach((part, i) => {
            if (isBig) {
                const at = { x: rect.x + pad, y: top - strip, size: 12 };
                const near = words().amount({ ms: part.value, about: part.about });
                // A lost call: said in words, else marked with "+", before the time goes.
                const times = part.missing ? [words().amount({ ms: part.value, about: part.about, missing: true, isTool: true }), `${near}+`,
                        `${words().spent(part.value)}+`]
                    : [near];
                [...times.map((time) => `${part.label} ${time}`), part.label].some((text) => line(place, space, { ...at, text }));
            }
            addArt(place, top, part.art, top + tall[i]);
            top += tall[i] + gap;
        });
        return place;
    }

    // Rows of the blocks beside main, in the order given: the number of rows whose blocks are closest to square. Over
    // `FEW` one that leaves no block far under its fair area comes first; `NEAR`, so that the rows of a running session
    // don't change with every second of work.
    function rowsOf(blocks, area, space) {
        const columns = Math.floor(area.w / space.minW);
        const values = blocks.map((b) => b.value || 0);
        const fair = blocks.length > FEW ? spread(values, area.w * area.h, space.minW * space.minH) : null;
        let best = null;
        const most = Math.min(blocks.length, Math.floor(area.h / space.minH));
        for (let count = Math.ceil(blocks.length / columns); count <= most; count++) {
            const rows = [];
            let at = 0, left = total(values);
            for (let row = 0; row < count; row++) {
                const later = count - row - 1;
                let end = at + Math.max(1, blocks.length - at - columns * later);
                let sum = total(values.slice(at, end));
                const even = left / (later + 1);
                while (end - at < columns && blocks.length - end > later && Math.abs(sum + values[end] - even) < Math.abs(sum - even))
                    sum += values[end++];
                rows.push({ from: at, to: end, sum });
                at = end;
                left -= sum;
            }
            const heights = spread(rows.map((r) => r.sum), area.h, space.minH);
            const rects = [];
            let y = area.y;
            rows.forEach(({ from, to }, i) => {
                let x = area.x;
                for (const w of spread(values.slice(from, to), area.w, space.minW)) {
                    rects.push({ x, y, w, h: heights[i] });
                    x += w;
                }
                y += heights[i];
            });
            const worst = rects.reduce((n, r) => Math.max(n, r.w / r.h, r.h / r.w), 0);
            const under = fair ? rects.reduce((n, r, i) => Math.max(n, fair[i] / (r.w * r.h)), NEAR) : 0;
            if (!best || (under - best.under || worst - best.worst) < 0)
                best = { rects, under, worst };
        }
        return best.rects;
    }

    // The smallest blocks that fit beside main at its narrowest. Only half of that many may stand there, so that there
    // is room left to share by work time; `FEW` may wherever they fit.
    const slots = (space) => Math.floor((space.w - Math.floor(MAIN_LEAST * space.w)) / space.minW) * Math.floor(space.h / space.minH);
    const most = (space) => Math.min(slots(space), Math.max(FEW, Math.floor(slots(space) / 2)));

    function chipOf(blocks, space) {
        const main = blocks.find((b) => b.key === "main");
        const others = blocks.filter((b) => b !== main);
        if (others.length > most(space)) {
            // A pane with no room beside main shows main, or nothing.
            if (most(space) < 1)
                return main && space.w > 0 && space.h > 0 ? [agentPlace(main, { x: 0, y: 0, w: space.w, h: space.h }, space)] : [];
            throw new RangeError(`${others.length} blocks beside main, ${most(space)} fit`);
        }
        const whole = { x: 0, y: 0, w: space.w, h: space.h };
        if (blocks.length < 2)
            return blocks.map((b) => agentPlace(b, whole, space));
        let taken = 0;
        const places = [];
        if (main) {
            const sum = total(blocks.map((b) => b.value));
            const share = sum ? (main.value || 0) / sum : 1 / blocks.length;
            // Over `FEW`, main leaves the others twice their smallest sizes, so that work time shows among them.
            const need = others.length > FEW ? Math.min(2 * others.length, slots(space)) : others.length;
            const room = space.w - Math.ceil(need / Math.floor(space.h / space.minH)) * space.minW;
            taken = Math.min(room, Math.floor(MAIN_MOST * space.w),
                Math.max(Math.floor(MAIN_LEAST * space.w), Math.floor(share * space.w)));
            places.push(agentPlace(main, { ...whole, w: taken }, space));
        }
        // Many are placed by their work: in the order of the list, a long one would share a row with short ones.
        const inRows = others.length > FEW ? [...others].sort((a, b) => (b.value || 0) - (a.value || 0)) : others;
        const rects = rowsOf(inRows, { ...whole, x: taken, w: space.w - taken }, space);
        return [...places, ...inRows.map((b, i) => agentPlace(b, rects[i], space))];
    }

    // One agent's six parts, two beside each other.
    function partsChip(parts, space) {
        if (space.w < 2 || space.h < 3)
            return []; // no room for two columns of three
        const widths = spread([1, 1], space.w, 1), heights = spread([1, 1, 1], space.h, 1);
        return parts.map((part, i) => {
            const column = i % 2, row = Math.floor(i / 2);
            const place = placeOf(part.key, { x: column ? widths[0] : 0, y: total(heights.slice(0, row)), w: widths[column], h: heights[row] });
            const head = heading(place, space, part.name, { size: 17, x: 14, below: 60 });
            let top = head.top;
            if (head.isFlat) {
                const isText = space.isText;
                const at = { x: place.x + (isText ? 1 : 14), y: place.y + (isText ? 1 : 35), size: 12, tone: part.isBad ? "bad" : "value" };
                const isSaid = line(place, space, { ...at, text: part.value }) || Boolean(part.short) && line(place, space, { ...at, text: part.short });
                if (!isSaid && part.isBad)
                    place.words[0].tone = "bad"; // a failure is never just left out
                if (isText)
                    top = 2;
            }
            if (!part.isEmpty)
                addArt(place, place.y + top, part.kind);
            return place;
        });
    }

    // [the words, the short form or nothing]
    function valueTexts(box, isTokens) {
        if (box.state === "none")
            return [box.missing && !isTokens ? "unknown" : "no work"];
        if (box.state === "unknown")
            return ["unknown"];
        if (isTokens)
            return [words().short(box.value)];
        const { value: ms, about, missing } = box;
        const long = words().amount({ ms, about, missing, isTool: box.kind === "tool" });
        // What can go is "some time unknown", where "about" or "at least" still says it is not exact.
        const brief = missing && about ? words().amount({ ms, about })
            : missing && box.kind === "tool" ? words().amount({ ms, missing }) : null;
        return [long, brief];
    }

    const drawn = (box) => (box.kind === "small" ? [] : box.children.filter((c) => c.w !== undefined));
    const depthOf = (box) => drawn(box).reduce((n, c) => Math.max(n, 1 + depthOf(c)), 0);

    // The flame graph of the web chip: the root across the top, then one row per level.
    function flameOf(box, space) {
        const levels = depthOf(box);
        const room = space.h - ROOT_HIGH;
        const heights = levels === 2 ? [AGENTS_HIGH, room - AGENTS_HIGH] : spread(Array(levels).fill(1), room, 1);
        const isTokens = !box.tools.length; // only a time measure lists tools
        const root = placeOf(box.key, { x: 0, y: 0, w: box.w, h: levels ? ROOT_HIGH : space.h });
        const say = (place, of, at) => valueTexts(of, isTokens).some((text) => text && line(place, space, { ...at, text }));
        line(root, space, { text: box.label, x: 12, y: 19, size: 14, tone: "name", isBold: true });
        say(root, box, { x: 12 + wide(box.label, 14, true) + 8, y: 20, size: 12, pad: 12 });
        const places = [root];
        const walk = (parent, x, y, level) => {
            for (const child of drawn(parent)) {
                const place = placeOf(child.key, { x, y, w: child.w, h: drawn(child).length ? heights[level] : space.h - y });
                const pad = child.w > 60 ? 14 : 6;
                const head = child.kind === "small" ? { top: 0 } // pointing or clicking says its count
                    : heading(place, space, child.label, { size: 13, x: pad, below: 56 });
                const isKnown = child.state === "known";
                if (head.isFlat)
                    say(place, child, { x: x + pad, y: y + pad + 17, size: 12 });
                if (isKnown && child.art)
                    addArt(place, y + head.top, child.art);
                places.push(place);
                walk(child, x, y + place.h, level + 1);
                x += child.w;
            }
        };
        walk(box, 0, root.h, 0);
        return places;
    }

    const api = { WEB, cellsSpace, most, chipOf, partsChip, flameOf, wide, spread };
    if (typeof module === "object")
        module.exports = api;
    else
        globalThis.metamorphLayout = api;
})();
