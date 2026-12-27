"use strict";
// Where Claude Code's settings files are, and how to read one. What the rules mean is in rules.js.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isObject } = require("./requests.js");
const { MAX_PATH, linkReader } = require("./rules.js");

const MAX_FILE = 5e6;
const MAX_LINK_FILE = 8192; // .git files and git's config
const MAX_HOPS = 5;
const WORKTREE = /^(.+)\/\.claude\/worktrees\/[^/]+(?:\/(.*))?$/;

// A relative value can't be trusted to mean the same folder here, so it falls back like an unset one.
const configRoot = (env = process.env, home = os.homedir()) =>
    path.isAbsolute(env.CLAUDE_CONFIG_DIR ?? "") ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, ".claude");

function isFolder(dir) {
    try {
        return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
    }
    catch {
        return false;
    }
}

// True as well for something that is there and can't be looked at.
function exists(file) {
    try {
        return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    }
    catch (err) {
        return err.code !== "ENOTDIR";
    }
}

// Nothing is there, and no link on the way leads nowhere: what is behind such a link is lost, not absent.
function isAbsent(file) {
    let at = file;
    while (!exists(at) && at !== path.dirname(at))
        at = path.dirname(at);
    return at !== file && fs.existsSync(at);
}

// Opened without waiting: a named pipe would block forever.
function readText(file, max = MAX_FILE, flags = 0) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | flags);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > max)
            throw new Error("not a file metamorph can use");
        return fs.readFileSync(fd, "utf8");
    }
    finally {
        fs.closeSync(fd);
    }
}

// undefined: no such file. null: there is one and it can't be used, or it is lost.
function readJson(file) {
    try {
        const value = JSON.parse(readText(file).replace(/^\ufeff/, ""));
        return isObject(value) ? value : null;
    }
    catch {
        return isAbsent(file) ? undefined : null;
    }
}

const isTextList = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
// Another user's home can't be found from here.
const isFolderText = (v) => typeof v === "string" && !/^~[^/]/.test(v);

// What metamorph needs from one settings file; undefined and null as in readJson.
function readSettings(file) {
    const settings = readJson(file);
    if (!settings)
        return settings;
    // Only a missing key means "no rules": null is a file we can't use.
    const { permissions = {} } = settings;
    if (!isObject(permissions))
        return null;
    const { deny = [], ask = [], additionalDirectories: directories = [] } = permissions;
    if (![deny, ask, directories].every(isTextList) || !directories.every(isFolderText))
        return null;
    const guard = settings.pluginConfigs?.["cc-plugin-sec-default@builtin"]?.options;
    return {
        rules: [...deny.map((rule) => ({ behavior: "deny", rule })), ...ask.map((rule) => ({ behavior: "ask", rule }))],
        directories,
        blocksMods: settings.disableAllHooks === true || settings.allowManagedHooksOnly === true || guard?.allowManagedModsOnly === true,
        hasHelper: settings.policyHelper !== undefined,
    };
}

// The files that can be named are returned even when the folder of parts can't be listed.
function managedFiles(dir, root) {
    const partsDir = path.join(dir, "managed-settings.d");
    let parts = [];
    let isBroken = false;
    try {
        parts = fs.readdirSync(partsDir).filter((f) => f.endsWith(".json") && !f.startsWith("."));
    }
    catch {
        isBroken = !isAbsent(partsDir);
    }
    return { isBroken, files: [path.join(dir, "managed-settings.json"),
        ...parts.sort().map((f) => path.join(partsDir, f)), path.join(root, "remote-settings.json")] };
}

// ---------------------------------------------------------------- the folders of a session

// A project can hold these files, and no rule is asked about them, so none may be a link to a file elsewhere.
const readGit = (file, max) => readText(file, max, fs.constants.O_NOFOLLOW ?? 0);

// core.worktree and core.bare from a git folder's own config.
function gitCore(gitDir) {
    const core = {};
    for (const name of ["config", "config.worktree"]) {
        if (!exists(path.join(gitDir, name)))
            continue;
        let section = "";
        for (const line of readGit(path.join(gitDir, name)).split("\n").map((l) => l.trim())) {
            if (line.startsWith("["))
                section = line.toLowerCase();
            const at = line.indexOf("=");
            if (section === "[core]" && at !== -1)
                core[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
        }
    }
    return core;
}

// A path in a git file. ".." starts from where a link leads, as for git; the names after it stay as written.
function gitPath(dir, given) {
    const file = path.isAbsolute(given) ? given : `${dir}/${given}`;
    const up = /^.*\/\.\.(?=\/|$)/.exec(file)?.[0] ?? "";
    return path.resolve(linkReader()(up) + file.slice(up.length));
}

// The main checkout of the worktree at top. undefined: there is none to look for. null: there is one and it can't be found.
function mainCheckout(top) {
    const git = path.join(top, ".git");
    if (isFolder(git))
        return undefined;
    try {
        const text = readGit(git, MAX_LINK_FILE).trim();
        if (!text.startsWith("gitdir:"))
            return null;
        const gitDir = gitPath(top, text.slice("gitdir:".length).trim());
        const common = /^(.+)\/worktrees\/[^/]+$/.exec(gitDir)?.[1];
        // A submodule, or a repo that keeps its git folder elsewhere, is its own main checkout.
        if (!common || (isFolder(gitDir) && !exists(path.join(gitDir, "commondir"))))
            return undefined;
        let main = path.dirname(common);
        if (path.basename(common) !== ".git") {
            // A .git file can name any folder: only a git folder's config is read, never ~/.aws/config.
            if (!exists(path.join(common, "HEAD")))
                return null;
            const core = gitCore(common);
            if (core.worktree === undefined)
                return /^(?:true|yes|on|1)$/i.test(core.bare) ? undefined : null;
            main = gitPath(common, core.worktree.replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1"));
        }
        return isFolder(main) ? main : null;
    }
    catch {
        return null;
    }
}

// As for git: a .git folder is a repo's only with a HEAD, so an empty one is a stray. A .git that is no folder
// always counts, and mainCheckout judges it. null: HEAD can't be looked at, so it may be one.
function isRepoTop(dir) {
    const git = path.join(dir, ".git");
    if (!isFolder(git))
        return exists(git);
    try {
        return fs.lstatSync(path.join(git, "HEAD"), { throwIfNoEntry: false }) !== undefined;
    }
    catch {
        return null;
    }
}

// The settings folders for one folder a session ran in: the folder and its parents up to the repo root, and the same
// ones in the main checkout of a worktree. isGone: the folder is gone, and no main checkout has a copy of it.
// noMain: it is a worktree whose main checkout can't be found.
function settingsDirs(folder, hops = 0) {
    if (folder.length > MAX_PATH || hops > MAX_HOPS)
        return { dirs: [], isGone: true, noMain: true };
    let start = folder;
    while (!isFolder(start) && start !== path.dirname(start))
        start = path.dirname(start);
    const dirs = [start];
    while (isRepoTop(dirs.at(-1)) === false && dirs.at(-1) !== path.dirname(dirs.at(-1)))
        dirs.push(path.dirname(dirs.at(-1)));
    const top = dirs.at(-1);
    const found = isRepoTop(top);
    const isRepo = found !== false;
    // What can't be told may hide rules elsewhere, like a main checkout that can't be found
    const main = found === null ? null : found ? mainCheckout(top) : undefined;
    const named = WORKTREE.exec(folder);
    const copies = [...new Set([
        ...(main ? [path.join(main, path.relative(top, folder))] : []),
        ...(named ? [path.join(named[1], named[2] ?? "")] : []),
    ])].map((copy) => settingsDirs(copy, hops + 1));
    const own = isRepo ? dirs : start === folder ? [start] : [];
    return {
        dirs: [...new Set([...own, ...copies.flatMap((c) => c.dirs)])],
        isGone: start !== folder && copies.every((c) => c.isGone),
        noMain: main === null || copies.some((c) => c.noMain),
    };
}

module.exports = { configRoot, isAbsent, isFolderText, managedFiles, readJson, readSettings, settingsDirs };
