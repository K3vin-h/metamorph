"use strict";
const fs = require("fs");
const { TraceError } = require("./findSession.js");
const { isObject } = require("./requests.js");

const MAX_FILE = 200 * 1024 * 1024;
const MAX_LINE = 50 * 1024 * 1024;
const CHUNK = 1024 * 1024;
// Far above any real row, far below what overflows a recursive walk.
const MAX_DEPTH = 500;

// Row types seen in Claude Code 2.1.330 to 2.1.357. Others are counted, not guessed at.
const KNOWN_TYPES = new Set(["agent-name", "ai-title", "api-request", "api-request-blob", "api-request-route",
    "api-request-shape", "assistant", "atis-latch", "attachment", "call-started", "cost-state", "custom-title",
    "data-flow-incomplete", "data-flow-records", "derived-from", "file-history-delta", "file-history-snapshot",
    "last-prompt", "mode", "permission-mode", "pr-link", "queue-operation", "relocated", "session-owner",
    "system", "tools-used", "user", "worktree-state"]);


function isUsable(row) {
    if (!isObject(row) || typeof row.type !== "string")
        return false;
    if (row.type === "user" || row.type === "assistant")
        return isObject(row.message);
    if (row.type === "attachment")
        return isObject(row.attachment);
    if (row.type === "api-request-blob")
        return typeof row.hash === "string" && isObject(row.message);
    return true;
}

// It calls itself at most MAX_DEPTH times, however deep the value is.
function isTooDeep(value, depth = 1) {
    if (depth > MAX_DEPTH)
        return true;
    // A parsed list has no other keys than its places, and going through them as keys is slow.
    if (Array.isArray(value)) {
        for (const inner of value) {
            if (typeof inner === "object" && inner !== null && isTooDeep(inner, depth + 1))
                return true;
        }
        return false;
    }
    for (const key in value) {
        const inner = value[key];
        if (typeof inner === "object" && inner !== null && isTooDeep(inner, depth + 1))
            return true;
    }
    return false;
}

// Lines of an open file, split on the newline byte only, within both size limits.
async function* linesOf(handle) {
    const buffer = Buffer.alloc(CHUNK);
    let pieces = [];
    let length = 0;
    let total = 0;
    const take = (piece) => {
        length += piece.length;
        if (length > MAX_LINE)
            throw new TraceError("The session file has a line over 50 MB");
        pieces.push(piece);
    };
    const line = () => {
        // Most lines are one piece. It is turned into text here, before the buffer is used again.
        const text = (pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)).toString("utf8");
        pieces = [];
        length = 0;
        return text;
    };
    for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, CHUNK, null);
        if (bytesRead === 0)
            break;
        // The file can grow while it is being read.
        total += bytesRead;
        if (total > MAX_FILE)
            throw new TraceError("The session file is over 200 MB");
        const chunk = buffer.subarray(0, bytesRead);
        let from = 0;
        for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
            take(chunk.subarray(from, end));
            yield line();
            from = end + 1;
        }
        // Copied: the buffer is reused by the next read.
        take(Buffer.from(chunk.subarray(from)));
    }
    yield line();
}

// One handle for the check and the read, so the file can't be swapped in between.
async function openSession(file) {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    let handle;
    try {
        handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    }
    catch (err) {
        throw new TraceError(`Can't open the session file (${err.code})`);
    }
    try {
        const stat = await handle.stat();
        if (!stat.isFile())
            throw new TraceError("The session is not a regular file");
        if (stat.size > MAX_FILE)
            throw new TraceError("The session file is over 200 MB");
    }
    catch (err) {
        await handle.close();
        throw err;
    }
    return handle;
}

async function readSession(file) {
    const rows = [];
    const stats = { skipped: 0, unknownTypes: Object.create(null) };
    const handle = await openSession(file);
    try {
        for await (const line of linesOf(handle)) {
            if (!line.trim())
                continue;
            let row = null;
            try {
                row = JSON.parse(line);
            }
            catch {
                // Damaged or half-written line: counted below.
            }
            if (!isUsable(row) || isTooDeep(row))
                stats.skipped += 1;
            else if (!KNOWN_TYPES.has(row.type))
                stats.unknownTypes[row.type] = (stats.unknownTypes[row.type] ?? 0) + 1;
            else
                rows.push(row);
        }
    }
    finally {
        await handle.close();
    }
    return { rows, stats };
}

module.exports = { readSession, openSession, linesOf, isUsable, isTooDeep, KNOWN_TYPES };
