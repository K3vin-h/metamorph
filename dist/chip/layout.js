"use strict";
// Where the blocks, their words and their art go, in whole numbers, for the SVG of the page and the picture
// and characters of the terminal. Runs in Node and as a plain browser script.
(() => {
    const WEB = { w: 400, h: 400, minW: 64, minH: 50, isText: false };
    const cellsSpace = (columns, rows) => ({ w: columns - 2, h: rows - 2, minW: 10, minH: 4, isText: true });
    const MAIN_LEAST = 0.3, MAIN_MOST = 0.6;
    const PART_LEAST = 8; // the lowest art of one part of a block; 1 in characters
    const ROOT_HIGH = 48, AGENTS_HIGH = 112; // flame rows of the web chip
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

    // The name at the top, or on its side, or nowhere. `top` is where the art may start below it.
    function heading(place, space, text, { size, x, y = x, below }) {
        if (space.isText) {
            const isFit = line(place, space, { text, x: place.x + 1, y: place.y, size: 1, tone: "name", isBold: true });
            return { top: isFit ? 1 : 0, isFlat: isFit, isSide: false };
        }
        if (line(place, space, { text, x: place.x + x, y: place.y + y, size, tone: "name", isBold: true }))
            return { top: below, isFlat: true, isSide: false };
        const long = wide(text, 12, true);
        if (place.w < 14 || long + 14 + 8 + 12 > place.h)
            return { top: 0, isFlat: false, isSide: false };
        place.words.push({ text, x: place.x + Math.floor((place.w - 12) / 2), y: place.y + 14, w: 12, h: long,
            size: 12, tone: "name", isBold: true, isSide: true });
        return { top: 14 + long + 8, isFlat: false, isSide: true };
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
            top = rect.y + (head.isSide ? Math.max(usual, head.top + strip) : usual);
        if (block.state !== "known") {
            const text = block.state === "none" ? "no work" : "unknown";
            if (isBig)
                line(place, space, { text, x: rect.x + pad, y: isText ? top : top - strip, size: 12 });
            return place;
        }
        if (isBig && isText)
            top += 1; // the row of the first words
        const least = isText ? 1 : PART_LEAST;
        const room = rect.y + rect.h - top;
        const fits = Math.floor((room + gap) / (least + gap));
        let parts = block.parts.filter((p) => p.value > 0);
        if (!parts.length || fits < 1)
            return place;
        if (parts.length > fits) {
            const joined = parts.slice(fits - 1);
            const value = total(joined.map((p) => p.value));
            parts = [...parts.slice(0, fits - 1), { label: `${joined.length} more`, art: "cells", value }];
        }
        const tall = spread(parts.map((p) => p.value), room - gap * (parts.length - 1), least);
        parts.forEach((part, i) => {
            if (isBig)
                line(place, space, { text: `${part.label} ${words().spent(part.value)}`, x: rect.x + pad, y: top - strip, size: 12 });
            addArt(place, top, part.art, top + tall[i]);
            top += tall[i] + gap;
        });
        return place;
    }

    // Rows of the blocks beside main: the number of rows whose blocks are closest to square.
    function rowsOf(blocks, area, space) {
        const columns = Math.floor(area.w / space.minW);
        const values = blocks.map((b) => b.value || 0);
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
            if (!best || worst < best.worst)
                best = { rects, worst };
        }
        return best.rects;
    }

    const most = (space) => Math.floor((space.w - Math.floor(MAIN_LEAST * space.w)) / space.minW) * Math.floor(space.h / space.minH);

    function chipOf(blocks, space) {
        const main = blocks.find((b) => b.key === "main");
        const others = blocks.filter((b) => b !== main);
        if (others.length > most(space))
            throw new RangeError(`${others.length} blocks beside main, ${most(space)} fit`);
        const whole = { x: 0, y: 0, w: space.w, h: space.h };
        if (blocks.length < 2)
            return blocks.map((b) => agentPlace(b, whole, space));
        let taken = 0;
        const places = [];
        if (main) {
            const sum = total(blocks.map((b) => b.value));
            const share = sum ? (main.value || 0) / sum : 1 / blocks.length;
            const room = space.w - Math.ceil(others.length / Math.floor(space.h / space.minH)) * space.minW;
            taken = Math.min(room, Math.floor(MAIN_MOST * space.w),
                Math.max(Math.floor(MAIN_LEAST * space.w), Math.floor(share * space.w)));
            places.push(agentPlace(main, { ...whole, w: taken }, space));
        }
        const rects = rowsOf(others, { ...whole, x: taken, w: space.w - taken }, space);
        return [...places, ...others.map((b, i) => agentPlace(b, rects[i], space))];
    }

    // One agent's six parts, two beside each other.
    function partsChip(parts, space) {
        const widths = spread([1, 1], space.w, 1), heights = spread([1, 1, 1], space.h, 1);
        return parts.map((part, i) => {
            const column = i % 2, row = Math.floor(i / 2);
            const place = placeOf(part.key, { x: column ? widths[0] : 0, y: total(heights.slice(0, row)), w: widths[column], h: heights[row] });
            const head = heading(place, space, part.name, { size: 17, x: 14, below: 60 });
            let top = head.top;
            if (head.isFlat) {
                const isText = space.isText;
                line(place, space, { text: part.value, x: place.x + (isText ? 1 : 14), y: place.y + (isText ? 1 : 35), size: 12,
                    tone: part.isBad ? "bad" : "value" });
                if (isText)
                    top = 2;
            }
            if (!part.isEmpty)
                addArt(place, place.y + top, part.kind);
            return place;
        });
    }

    function valueText(box, isTokens) {
        if (box.state === "none")
            return "no work";
        if (box.state === "unknown")
            return "unknown";
        return isTokens ? words().short(box.value) : words().amount({ ms: box.value, about: box.about, missing: box.missing });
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
        const value = valueText(box, isTokens);
        line(root, space, { text: box.label, x: 12, y: 19, size: 14, tone: "name", isBold: true });
        line(root, space, { text: value, x: 12 + wide(box.label, 14, true) + 8, y: 20, size: 12, pad: 12 });
        const places = [root];
        const walk = (parent, x, y, level) => {
            for (const child of drawn(parent)) {
                const place = placeOf(child.key, { x, y, w: child.w, h: drawn(child).length ? heights[level] : space.h - y });
                const pad = child.w > 60 ? 14 : 6;
                const head = heading(place, space, child.label, { size: 13, x: pad, below: 56 });
                const isKnown = child.state === "known";
                if (head.isFlat)
                    line(place, space, { text: valueText(child, isTokens), x: x + pad, y: y + pad + 17, size: 12 });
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
