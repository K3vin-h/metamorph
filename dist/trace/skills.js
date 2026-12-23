"use strict";

// No real skill name is this long, and each ":" in a name costs a suffix of it.
const MAX_NAME = 200;
// Each suffix is stored, so a hostile list of colons would cost gigabytes.
const MAX_COLONS = 8;

const strings = (values) => values.filter((v) => typeof v === "string" && v);

// The exact listed name, else the only listed name that ends with it (a folder name), else the name itself.
function canonicalizer(listed) {
    const bySuffix = new Map();
    for (const full of listed) {
        if (full.length > MAX_NAME || full.split(":").length > MAX_COLONS + 1)
            continue;
        for (let at = full.indexOf(":"); at !== -1; at = full.indexOf(":", at + 1)) {
            const short = full.slice(at + 1);
            bySuffix.set(short, bySuffix.has(short) ? null : full);
        }
    }
    return (name) => listed.has(name) ? name : bySuffix.get(name) ?? name;
}

// listed: names from every skill list up to step n. failed: steps of calls that ended in an error or denial.
// parts: the visible context. complete: false with no request or with unknown entries.
function skillStates({ listed: all, steps, n, failed, parts, complete }) {
    const listed = new Set([...all].filter((name) => name.length <= MAX_NAME));
    const canonical = canonicalizer(listed);
    const names = (values) => new Set(strings(values).map(canonical));
    const upTo = steps.slice(0, n + 1);
    // A Skill call has a tool id; a slash command does not, and only knows the folder name.
    const called = names(upTo.filter((s) => s.toolUseId && !failed.has(s.n)).map((s) => s.skill));
    const commands = names(upTo.filter((s) => !s.toolUseId).map((s) => s.skill));
    const tagged = names(upTo.map((s) => s.skillTag));
    // name -> "logged" for a body, "inferred" for a re-attached text matched in the request.
    const visible = new Map();
    for (const part of parts) {
        if (typeof part.skill !== "string" || !part.skill)
            continue;
        const name = canonical(part.skill);
        if (visible.get(name) !== "logged")
            visible.set(name, part.label === "logged" ? "logged" : "inferred");
    }
    const current = names([steps[n].skillTag]);
    return [...new Set([...listed, ...called, ...commands, ...tagged, ...visible.keys()])].sort().map((name) => {
        const isListed = listed.has(name);
        // "inferred" visibility means an attachment named it, so the name itself is logged.
        const named = isListed || called.has(name) || tagged.has(name) || visible.get(name) === "inferred";
        const loaded = visible.has(name) ? "yes" : complete ? "no" : "unknown";
        return { name, nameLabel: named ? "logged" : "inferred", available: isListed ? "yes" : "unknown", loaded,
            loadedLabel: visible.get(name) ?? (loaded === "no" ? "logged" : "unknown"), used: tagged.has(name),
            current: current.has(name) };
    });
}

module.exports = { skillStates, canonicalizer };
