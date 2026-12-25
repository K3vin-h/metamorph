"use strict";
// Finds stored pieces of text in other text. Only hashes are kept, so the time does not depend on how much is
// stored, and a long value costs little memory. Two pieces with the same hash would only hide too much.

// Lengths of piece that `find` looks for, one pass each.
const MAX_LENGTH = 200;
const M1 = 0x01000193;
const M2 = 0x5bd1e995;
const POWER1 = new Int32Array(MAX_LENGTH + 1).fill(1);
const POWER2 = new Int32Array(MAX_LENGTH + 1).fill(1);
for (let i = 1; i <= MAX_LENGTH; i++) {
    POWER1[i] = Math.imul(POWER1[i - 1], M1);
    POWER2[i] = Math.imul(POWER2[i - 1], M2);
}
// What a hash stands for, so that a whole text and a piece of the same length stay apart.
const PIECE = 0;
const HEAD = 1000;
const WHOLE = 2000;
// A text is matched whole up to this length, by a head of 6, 12 or 24 that tells its possible lengths.
const MAX_WHOLE = 47;
const headOf = (length) => length < 12 ? 6 : length < 24 ? 12 : 24;

function codesOf(text) {
    const codes = new Uint16Array(text.length);
    for (let i = 0; i < text.length; i++)
        codes[i] = text.charCodeAt(i);
    return codes;
}

// Room for the hashes of short texts: a learn asks for hundreds of thousands, and new arrays cost more than the sums.
const ROOM = 4096;
const room = [new Int32Array(ROOM), new Int32Array(ROOM)];

// Hashes of every stretch of `codes`, each in constant time. In shared `room` they hold until the next call.
function hashes(codes, length, room) {
    const [a, b] = room && length < ROOM ? room : [new Int32Array(length + 1), new Int32Array(length + 1)];
    for (let i = 0; i < length; i++) {
        const c = Math.imul(codes[i] + 1, 0x9e3779b1) >>> 7;
        a[i + 1] = Math.imul(a[i], M1) + c;
        b[i + 1] = Math.imul(b[i], M2) + c;
    }
    return {
        a: (i, size) => (a[i + size] - Math.imul(a[i], POWER1[size])) | 0,
        b: (i, size, kind) => ((b[i + size] - Math.imul(b[i], POWER2[size])) ^ Math.imul(kind + size, 0x7feb352d)) || 1,
    };
}

// `limit`: how many pieces it takes before it throws.
function createIndex(limit) {
    let slots = 1 << 10;
    // [key, second key (0: free), value] for each slot, side by side: three arrays took three trips to memory
    let table = new Int32Array(slots * 3);
    let size = 0;
    const lengths = new Set();
    const heads = new Set();
    const exact = new Set();

    const slotOf = (a, b) => {
        let at = (Math.imul(a ^ (b >>> 13), 0x9e3779b1) >>> 4 & (slots - 1)) * 3;
        while (table[at + 1] !== 0 && (table[at] !== a || table[at + 1] !== b))
            at = at + 3 === table.length ? 0 : at + 3;
        return at;
    };
    const get = (a, b) => table[slotOf(a, b) + 2];

    function grow() {
        const old = table;
        slots *= 2;
        table = new Int32Array(slots * 3);
        for (let i = 0; i < old.length; i += 3) {
            if (old[i + 1] === 0)
                continue;
            const at = slotOf(old[i], old[i + 1]);
            table[at] = old[i];
            table[at + 1] = old[i + 1];
            table[at + 2] = old[i + 2];
        }
    }

    // True when it was not there yet.
    function put(a, b, bits) {
        let slot = slotOf(a, b);
        const isNew = table[slot + 1] === 0;
        if (isNew) {
            if ((size += 1) > limit)
                throw new Error("too much to remember");
            if (size * 4 > slots * 3) {
                grow();
                slot = slotOf(a, b);
            }
            table[slot] = a;
            table[slot + 1] = b;
        }
        table[slot + 2] |= bits;
        return isNew;
    }

    // Pieces of `length` at every `step`, and the last one, so that together they cover the text.
    function addPieces(codes, n, length, step, bits, wanted = () => true) {
        if (n < length)
            return;
        lengths.add(length);
        const last = n - length;
        let h;
        for (let i = 0; i <= last; i = i === last ? n : Math.min(i + step, last)) {
            if (!wanted(i))
                continue;
            h ??= hashes(codes, n, room);
            put(h.a(i, length), h.b(i, length, PIECE), bits);
        }
    }

    // A text of up to MAX_WHOLE characters, found only whole: the `n` codes from `from` on.
    function addWhole(codes, n, bits, from = 0) {
        const head = headOf(n);
        heads.add(head);
        // the sums of hashes(), of which only two are needed
        let a = 0;
        let b = 0;
        for (let i = 0; i < n; i++) {
            const c = Math.imul(codes[from + i] + 1, 0x9e3779b1) >>> 7;
            a = Math.imul(a, M1) + c | 0;
            b = Math.imul(b, M2) + c | 0;
            if (i + 1 === head)
                put(a, (b ^ Math.imul(HEAD + head, 0x7feb352d)) || 1, 1 << (n - head));
        }
        put(a, (b ^ Math.imul(WHOLE + n, 0x7feb352d)) || 1, bits);
    }

    // A text of any length up to MAX_LENGTH, found only whole. Each length costs a pass: for the odd case.
    function addExact(codes, n, bits) {
        exact.add(n);
        const h = hashes(codes, n);
        put(h.a(0, n), h.b(0, n, WHOLE), bits);
    }

    // hit(start, length, bits) for everything stored that stands in the text, by rising start.
    // It stops when hit returns true.
    function find(codes, n, hit) {
        if (size === 0)
            return;
        const h = hashes(codes, n);
        const pieces = [...lengths];
        const starts = [...heads];
        const wholes = [...exact];
        for (let i = 0; i < n; i++) {
            for (const length of pieces) {
                const bits = i + length <= n ? get(h.a(i, length), h.b(i, length, PIECE)) : 0;
                if (bits !== 0 && hit(i, length, bits))
                    return;
            }
            for (const head of starts) {
                let mask = i + head <= n ? get(h.a(i, head), h.b(i, head, HEAD)) : 0;
                for (let length = head; mask !== 0; length++, mask >>>= 1) {
                    const bits = (mask & 1) === 1 && i + length <= n ? get(h.a(i, length), h.b(i, length, WHOLE)) : 0;
                    if (bits !== 0 && hit(i, length, bits))
                        return;
                }
            }
            for (const length of wholes) {
                const bits = i + length <= n ? get(h.a(i, length), h.b(i, length, WHOLE)) : 0;
                if (bits !== 0 && hit(i, length, bits))
                    return;
            }
        }
    }

    // True the first time a text is given.
    function isNew(text) {
        const codes = codesOf(text);
        const n = codes.length;
        let a = n;
        let b = 0;
        for (let i = 0; i < n; i++) {
            a = Math.imul(a, M1) + codes[i] | 0;
            b = Math.imul(b ^ codes[i], M2) + 1 | 0;
        }
        return put(a, b || 1, 1);
    }

    return { addPieces, addWhole, addExact, find, isNew, size: () => size };
}

// ---------------------------------------------------------------- lines of withheld content

// Shorter lines are too common to tie a text to a file.
const MIN_LINE = 8;
const LINE_NUMBER = /^\s*\d{1,9}(?:\u2192|\t)/;
// Any LINE_PIECE + LINE_STEP - 1 = 47 characters in a row of a withheld line give it away.
const LINE_PIECE = 32;
const LINE_STEP = 16;
const MAX_LINE_PIECES = 6e6;

// Whether a text carries a line of withheld content, or a long piece of one. Copies arrive numbered, shortened
// or re-wrapped, so whole texts can't be compared. privacy.js and safeText.js use the same matcher.
// budget: the main trace also withholds a text that keeps beginning many withheld lines, once it has done so
// this many characters' worth; `least` is what each text may do after that.
function lineMatcher({ budget = Infinity, least = 0 } = {}) {
    const index = createIndex(MAX_LINE_PIECES);
    const seen = createIndex(MAX_LINE_PIECES);
    const crowds = new Map(); // first 8 characters -> the length of all lines that begin so
    const count = (line) => {
        if (budget === Infinity || !seen.isNew(line))
            return;
        for (let at = 0; at === 0 || at + MIN_LINE <= line.length; at += 100) {
            const start = line.slice(at, at + MIN_LINE);
            crowds.set(start, (crowds.get(start) ?? 0) + Math.min(line.length - at, 200) + 20);
        }
    };
    const isCrowded = (text) => {
        const allowed = Math.max(budget, least);
        let left = allowed;
        for (let i = 0; crowds.size > 0 && left >= 0 && i + MIN_LINE <= text.length; i++)
            left -= crowds.get(text.slice(i, i + MIN_LINE)) ?? 0;
        budget -= allowed - left;
        return left < 0;
    };
    const add = (line) => {
        count(line);
        const codes = codesOf(line);
        const n = codes.length;
        // "--------": a ruler counts at its own length only, or every table would be withheld
        if (n >= LINE_PIECE && new Set(line).size > 2)
            index.addPieces(codes, n, LINE_PIECE, LINE_STEP, 1);
        else if (n <= MAX_WHOLE)
            index.addWhole(codes, n, 1);
        else
            index.addExact(codes, Math.min(n, MAX_LENGTH), 1);
    };
    // How many lines of this text were long enough to remember.
    const addLines = (text) => {
        let added = 0;
        for (const raw of text.split("\n")) {
            const line = raw.replace(LINE_NUMBER, "").trim();
            if (line.length < MIN_LINE)
                continue;
            add(line);
            added += 1;
        }
        return added;
    };
    const quotes = (text) => {
        let hit = false;
        if (index.size() > 0)
            index.find(codesOf(text), text.length, () => (hit = true));
        return hit || isCrowded(text);
    };
    return { add, addLines, quotes };
}

module.exports = { MAX_WHOLE, MIN_LINE, LINE_NUMBER, createIndex, lineMatcher };
