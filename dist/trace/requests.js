"use strict";
const { sha256 } = require("../security.js");

const MAX_USER_RUN = 8;
const MAX_GAPS = 1000;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// Blocks of a message, whatever shape its content has.
function blocksOf(content) {
    if (typeof content === "string")
        return [{ type: "text", text: content }];
    return Array.isArray(content) ? content.filter((b) => typeof b === "object" && b !== null) : [];
}

function sortKeys(value) {
    if (Array.isArray(value))
        return value.map(sortKeys);
    if (typeof value !== "object" || value === null)
        return value;
    // Null prototype: a "__proto__" key in a log stays plain data.
    const out = Object.create(null);
    for (const key of Object.keys(value).sort())
        out[key] = sortKeys(value[key]);
    return out;
}

const hashOf = (message) => sha256(JSON.stringify(sortKeys(message)));
const hashMessage = (role, content) => hashOf({ role, content });

function withoutCacheControl(block) {
    const { cache_control: _dropped, ...rest } = block;
    return rest;
}

const cleanBlocks = (row) => blocksOf(row.message.content).map(withoutCacheControl);

// One request: only what it kept and added. The full list is rebuilt from earlier requests when asked for.
class Request {
    constructor(fields) {
        Object.assign(this, fields);
    }
    // Walks back through the chain once, newest first, without recursion.
    // hashes: null marks a position the chain could not supply. missing: how many were lost, or null when that
    // number is unknown. omitted: lost positions that are not even listed as null, because of the cap.
    expand() {
        const chunks = [];
        let limit = this.length;
        let missing = 0;
        let omitted = 0;
        let unknown = false;
        for (let node = this; node && limit > 0; node = node.prev) {
            if (limit > node.keep) {
                chunks.push(node.tail.slice(0, limit - node.keep));
                limit = node.keep;
            }
            unknown ||= node.badKeep;
            const before = node.prev?.length ?? 0;
            if (limit > before) {
                missing += limit - before;
                const shown = Math.min(limit - before, node.granted);
                omitted += limit - before - shown;
                if (shown > 0)
                    chunks.push(Array(shown).fill(null));
                limit = before;
            }
        }
        return { hashes: chunks.reverse().flat(), missing: unknown ? null : missing, omitted };
    }
}

function requestLists(rows) {
    const previous = new Map();
    const out = [];
    let budget = MAX_GAPS;
    rows.forEach((row, index) => {
        if (row.type !== "api-request")
            return;
        const prev = previous.get(row.querySource) ?? null;
        const badKeep = !(Number.isSafeInteger(row.keep) && row.keep >= 0);
        const keep = badKeep ? 0 : row.keep;
        const added = Array.isArray(row.tail) ? row.tail.map((h) => typeof h === "string" ? h : null) : [null];
        const tail = badKeep ? [null].concat(added) : added;
        const granted = Math.min(budget, Math.max(0, keep - (prev?.length ?? 0)));
        budget -= granted;
        const request = new Request({ id: row.id, index, time: row.timestamp ?? null,
            shapeHash: typeof row.shapeHash === "string" ? row.shapeHash : null,
            prev, keep, tail, badKeep, granted, length: keep + tail.length });
        previous.set(row.querySource, request);
        // Nothing can link to a request without a string id, but later requests still build on it.
        if (typeof row.id === "string")
            out.push(request);
    });
    return out;
}

// Rows of one message.id are one message. A row without an id is a message of its own.
function assistantMessages(rows) {
    const groups = new Map();
    for (const row of rows) {
        if (row.type !== "assistant")
            continue;
        const key = typeof row.message.id === "string" && row.message.id ? row.message.id : row;
        let blocks = groups.get(key);
        if (!blocks)
            groups.set(key, blocks = []);
        for (const block of cleanBlocks(row))
            blocks.push(block);
    }
    return [...groups.values()];
}

// hash -> {role, blocks}. A hash match is the only proof accepted; see the spec's format contract.
function resolveEntries(rows, needed) {
    const found = new Map();
    const open = new Set(needed);
    const accept = (hash, role, blocks) => {
        if (open.delete(hash))
            found.set(hash, { role, blocks });
    };
    // Content too deep to hash stays an unknown entry.
    const attempt = (run) => {
        try {
            run();
        }
        catch (err) {
            if (!(err instanceof RangeError))
                throw err;
        }
    };
    const match = (role, blocks) => attempt(() => accept(hashMessage(role, blocks), role, blocks));
    // A stored blob counts only when it hashes to the hash it claims, as stored or with normalized content.
    // The whole message is hashed: system messages also carry an output_config.
    for (const row of rows) {
        if (row.type !== "api-request-blob" || !open.has(row.hash))
            continue;
        const { role, content } = row.message;
        attempt(() => {
            if ([row.message, { ...row.message, content: cleanBlocks(row) }].some((m) => hashOf(m) === row.hash))
                accept(row.hash, role, blocksOf(content));
        });
    }
    for (const blocks of assistantMessages(rows))
        match("assistant", blocks);
    const users = rows.filter((r) => r.type === "user").map(cleanBlocks);
    for (let size = 1; size <= MAX_USER_RUN && open.size > 0; size++) {
        for (let i = 0; i + size <= users.length; i++)
            match("user", users.slice(i, i + size).flat());
    }
    return found;
}

function buildRequests(rows) {
    const list = requestLists(rows);
    const needed = new Set();
    for (const request of list) {
        for (const hash of request.tail) {
            if (hash)
                needed.add(hash);
        }
    }
    const shapes = new Map(rows.filter((r) => r.type === "api-request-shape").map((r) => [r.shapeHash, r.shape]));
    return { list, byId: new Map(list.map((r) => [r.id, r])), entries: resolveEntries(rows, needed), shapes };
}

module.exports = { buildRequests, hashOf, hashMessage, blocksOf, isObject };
