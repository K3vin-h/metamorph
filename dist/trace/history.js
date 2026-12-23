"use strict";
const fs = require("fs");
const path = require("path");
const { isObject } = require("./requests.js");

const MAX_BYTES = 64 * 1024 * 1024;

// Not capture/incrementalCache.js: its reader renames a corrupt file, and trace only reads.
function readSaved(file) {
    let fd;
    try {
        if (!fs.lstatSync(file).isFile())
            return null;
        // The flags hold if the file is swapped after the check; Windows has neither.
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        return stat.isFile() && stat.size <= MAX_BYTES ? JSON.parse(fs.readFileSync(fd, "utf8")) : null;
    }
    catch {
        return null;
    }
    finally {
        if (fd !== undefined)
            fs.closeSync(fd);
    }
}

// Which saved sessions loaded each skill and called each tool; only these names are read. null: no usable file.
function loadHistory(dataRoot) {
    const saved = readSaved(path.join(dataRoot, "data", "profile.json"));
    if (!isObject(saved?.sessions))
        return null;
    const skills = new Map();
    const tools = new Map();
    const ids = new Set();
    const add = (map, name, id) => {
        if (typeof name !== "string" || !name)
            return;
        if (!map.has(name))
            map.set(name, new Set());
        map.get(name).add(id);
    };
    for (const [id, session] of Object.entries(saved.sessions)) {
        // A subagent transcript is not a session of its own, and may belong to the viewed one.
        if (id.startsWith("sub-") || !isObject(session))
            continue;
        ids.add(id);
        if (isObject(session.skillLoads))
            Object.keys(session.skillLoads).forEach((name) => add(skills, name, id));
        if (Array.isArray(session.toolCalls))
            session.toolCalls.forEach((call) => add(tools, call?.toolName, id));
    }
    return { skills, tools, ids, sessions: ids.size };
}

module.exports = { loadHistory };
