"use strict";
// The names of the user's own agents and skills, from file and folder names on disk. No file is opened.
const fs = require("fs");
const path = require("path");

// One part of a name; ":" only ever joins a plugin's name to an entry's.
const NAME = /^[a-z0-9-]+$/;
const MAX_NAME = 64;
const MAX_NAMES = 1000;
const KINDS = ["agents", "skills"];

// A folder's entries, sorted by name; none when it can't be read.
function entries(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
    }
    catch {
        return [];
    }
}

const isRealFolder = (dir) => {
    try {
        return fs.lstatSync(dir).isDirectory();
    }
    catch {
        return false;
    }
};

// The reading rules; a path they can't answer for is withheld.
const withholding = (limits) => (file) => {
    try {
        return limits.withholds(file);
    }
    catch {
        return true;
    }
};

// <config>/plugins/cache/<marketplace>/<plugin>/<version>: every folder down to there, no link followed.
// isWithheld is asked before a folder is listed.
function pluginFolders(configRoot, isWithheld = () => false) {
    const found = [];
    const walk = (dir, below) => {
        if (isWithheld(dir) || !isRealFolder(dir))
            return;
        found.push({ dir, below });
        if (below.length < 3) {
            for (const entry of entries(dir)) {
                if (entry.isDirectory())
                    walk(path.join(dir, entry.name), [...below, entry.name]);
            }
        }
    };
    const plugins = path.join(configRoot, "plugins");
    if (isRealFolder(plugins))
        walk(path.join(plugins, "cache"), []);
    return found;
}

function loadNames({ configRoot, projects, limits }) {
    const names = { agents: new Set(), skills: new Set() };
    // Only a plain yes: limits that don't say must not show what trace.names false hides.
    if (limits.names !== true)
        return names;
    const isWithheld = withholding(limits);
    // follow: links are fine in the owner's own config folder, and nowhere else.
    const list = (dir, kind, { follow = false, prefix = "" } = {}) => {
        if (isWithheld(dir) || (!follow && !isRealFolder(dir)))
            return;
        for (const entry of entries(dir)) {
            if (names.agents.size + names.skills.size >= MAX_NAMES)
                return;
            const isAgent = kind === "agents";
            if (isAgent && !entry.name.endsWith(".md"))
                continue;
            const own = isAgent ? entry.name.slice(0, -3) : entry.name;
            const name = prefix + own;
            const file = path.join(dir, entry.name);
            if (name.length > MAX_NAME || !NAME.test(own) || isWithheld(file))
                continue;
            let found = entry;
            if (follow && entry.isSymbolicLink()) {
                try {
                    found = fs.statSync(file);
                }
                catch {
                    continue;
                }
            }
            if (isAgent ? found.isFile() : found.isDirectory())
                names[kind].add(name);
        }
    };
    for (const kind of KINDS)
        list(path.join(configRoot, kind), kind, { follow: true });
    for (const project of projects) {
        const claude = path.join(project, ".claude");
        if (isRealFolder(claude)) {
            for (const kind of KINDS)
                list(path.join(claude, kind), kind);
        }
    }
    const versions = pluginFolders(configRoot, isWithheld).filter((f) => f.below.length === 3);
    for (const kind of KINDS) {
        for (const { dir, below } of versions.filter((v) => NAME.test(v.below[1])))
            list(path.join(dir, kind), kind, { prefix: `${below[1]}:` });
    }
    return names;
}

// Folders whose change can change the names. A missing one is listed too, so that making it is seen.
// With limits, the plugin cache is listed only as far as the rules allow, and not at all with names off.
function nameFolders({ configRoot, projects, limits }) {
    const own = KINDS.map((kind) => path.join(configRoot, kind));
    // A watcher does not follow a link, so the folder behind one is watched as well.
    const behind = own.flatMap((dir) => {
        try {
            return [fs.realpathSync(dir)];
        }
        catch {
            return [];
        }
    });
    return [...new Set([
        ...own,
        ...behind,
        ...projects.flatMap((project) => KINDS.map((kind) => path.join(project, ".claude", kind))),
        path.join(configRoot, "plugins", "cache"),
        ...(limits && limits.names !== true ? [] : pluginFolders(configRoot, limits && withholding(limits))).flatMap(({ dir, below }) => below.length === 3 ? [dir, ...KINDS.map((kind) => path.join(dir, kind))] : [dir]),
    ])];
}

// The entry of the set a logged name means: the same whole name, or the only one that ends in it after ":".
function match(set, logged) {
    if (typeof logged !== "string")
        return null;
    if (logged.includes(":"))
        return set.has(logged) ? logged : null;
    const found = [...set].filter((name) => name.slice(name.indexOf(":") + 1) === logged);
    return found.length === 1 ? found[0] : null;
}

// A slash command is logged by its skill's folder. In a plugin the plugin's name belongs to it.
function wholeSkill(folder) {
    const parts = String(folder).split("/").filter(Boolean);
    const [plugins, cache, , plugin, , skills, name] = parts.slice(-7);
    return plugins === "plugins" && cache === "cache" && skills === "skills" ? `${plugin}:${name}` : parts.at(-1) ?? "";
}

module.exports = { loadNames, nameFolders, match, wholeSkill };
