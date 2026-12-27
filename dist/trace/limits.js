"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { atomicWrite } = require("../atomicWrite.js");
const { SESSION_ID, excludeProblem } = require("./excludeConfig.js");
const { TraceError } = require("./findSession.js");
const { isObject } = require("./requests.js");
const { isDeniedPath, loadPrivacy, readConfig } = require("./privacySettings.js");
const { compileList, foldedNames, linkReader, linksIn, newBudget, parseRule, placesOf, readPath, startsWith, withReal } = require("./rules.js");
const { configRoot, isAbsent, isFolderText, managedFiles, readJson, readSettings, settingsDirs } = require("./limitSources.js");

const MANAGED_DIR = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
const PROFILE = "com.anthropic.claudecode.plist";
const MAX_FOLDERS = 500; // that rules can start from, and sources they can come from
const MAX_PAIRS = 50000; // of such a folder and a different rule about files that starts in every folder
const MAX_SETTINGS_BYTES = 1e7; // of all settings files together
const MAX_RULE_TEXT = 200000; // characters, in all rules about files together
const MAX_WALK = 1e8; // characters read while following the folders and rules, under a second
// A WSL session can inherit the policy of the Windows host (wslInheritsWindowsSettings).
// shortcut: a policy only in the Windows registry, or a drive not mounted at /mnt/c, is not seen
const WINDOWS_DIR = "/mnt/c/Program Files/ClaudeCode";
const WINDOWS_FILES = ["managed-settings.json", "managed-settings.d"];

// These close the logs too: a rule that can't be read may be about them.
const CLOSES_LOGS = ["user", "project", "local", "rule", "many", "managed", "profile", "config", "saved"];
const NOTICE = {
    user: "Your user settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    project: "This project's settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    local: "This project's local settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    rule: "A Read rule could not be understood, so logs are hidden and your agent and skill names are not shown. Fix the rule in your settings file: Read(path), with a plain gitignore pattern.",
    many: "Your settings hold more extra folders and rules than metamorph can follow, so logs are hidden and your agent and skill names are not shown. Remove some of them to see them.",
    managed: "Your organization's settings could not be read, so logs are hidden and your agent and skill names are not shown. Ask your administrator to fix the managed settings file.",
    profile: "Your organization sets rules in a way metamorph can't read, so logs are hidden and your agent and skill names are not shown. Sessions that run with metamorph installed save their rules and can be shown.",
    live: "The rules of this session are missing or damaged, so your agent and skill names are not shown.",
    folder: "The folder this session ran in is gone, and its rules with it, so your agent and skill names are not shown.",
    unknown: "The folder this session ran in first is not known, so its rules may be missing and your agent and skill names are not shown.",
    main: "This session ran in a git worktree whose main checkout can't be found, so its rules may be missing and your agent and skill names are not shown.",
    config: "CLAUDE_CONFIG_DIR is not a full path, so your settings can't be found and logs and your agent and skill names are not shown. Set it to a full path.",
    logs: "A Read rule covers Claude Code's logs, so they are not opened.",
    names: "Your agent and skill names are not shown, because this session's rules can't all be read.",
    past: "Only the rules in settings files are known for this session, not ones set on the command line.",
    evidence: "Hooks or mods are turned off, or metamorph can't tell, so the pane and run records stay off.",
};

const isFullPath = (v) => typeof v === "string" && path.isAbsolute(v);

// ---------------------------------------------------------------- the live rules of a session

const isLive = (live) => isObject(live) && Array.isArray(live.rules)
    && live.rules.every((r) => isObject(r) && ["allow", "deny", "ask"].includes(r.behavior)
        && typeof r.rule === "string" && typeof r.source === "string")
    && (live.directories === undefined || (Array.isArray(live.directories)
        && live.directories.every((d) => isObject(d) && isFolderText(d.path))));

const isSessionId = (id) => typeof id === "string" && SESSION_ID.test(id);
const liveFile = (dataRoot, sessionId) => path.join(dataRoot, "data", "limits", `${sessionId.toLowerCase()}.json`);

// Deny and ask rules about files only: a Bash rule can hold a password, and nothing here needs it.
// Replaces the last list, so a rule the user takes back is taken back here too.
function saveLiveRules(dataRoot, sessionId, live) {
    if (!isSessionId(sessionId) || !isLive(live))
        throw new TraceError("The rules of this session could not be saved");
    const file = liveFile(dataRoot, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    atomicWrite(file, JSON.stringify({
        rules: live.rules.filter((r) => r.behavior !== "allow" && parseRule(r.rule) !== null)
            .map(({ behavior, rule, source }) => ({ behavior, rule, source })),
        directories: (live.directories ?? []).map((d) => ({ path: d.path })),
    }), { mode: 0o600 });
}

// ---------------------------------------------------------------- exclusions

// A list we can't use stops the trace: ignoring it would show what the user hid.
function readExclude(dataRoot, pluginRoot) {
    const read = (root) => {
        const file = path.join(root, "config.jsonc");
        const config = readConfig(file);
        if (config === null && !isAbsent(file))
            throw new TraceError(`Can't find privacy config ${file}: a link on the way leads nowhere`);
        return config;
    };
    const found = read(dataRoot) ?? read(pluginRoot);
    const trace = found?.config?.trace;
    const problem = excludeProblem(trace);
    if (problem)
        throw new TraceError(`trace.exclude in ${found.file} can't be used: ${problem[0]} must be ${problem[1]}`);
    const { agents = [], projects = [], sessions = [] } = trace?.exclude ?? {};
    const [a, p, s] = [agents, projects, sessions].map((list) => list.map((v) => v.trim()));
    return { agents: a, projects: p, sessions: s, names: trace?.names !== false };
}

const fold = (name) => name.trim().normalize("NFC").toLowerCase();

function exclusions({ agents, projects, sessions, names: isNamed }, { expand, home }) {
    const names = new Set(agents.map(fold));
    // A logged name without its plugin may be the excluded plugin's agent.
    const shorts = new Set([...names].filter((n) => n.includes(":")).map((n) => n.slice(n.lastIndexOf(":") + 1)));
    const roots = withReal(projects.map(expand)).map(foldedNames);
    const homes = withReal([home]);
    const isHidden = (folder) => {
        try {
            return placesOf(folder).some((place) => {
                const { dirs, isGone, noMain } = settingsDirs(place);
                // A gone folder could be a worktree of any project, unless the repo it was in is still there. A home
                // folder that is a repo itself holds other projects, so it doesn't count as one.
                const isLost = isGone && (dirs.length === 0 || dirs.some((d) => homes.includes(d)));
                return noMain || isLost || withReal([place, ...dirs]).map(foldedNames).some((f) => roots.some((root) => startsWith(f, root)));
            });
        }
        catch {
            return true;
        }
    };
    return {
        // trace.names: may the user's own agent and skill names be read from the disk?
        names: isNamed,
        // An unknown type counts as excluded while the user excludes any agent.
        excludesAgent({ id, type }) {
            if (id === "main" || names.size === 0)
                return false;
            if (typeof type !== "string" || type.trim() === "")
                return true;
            return shorts.has(fold(type))
                || [type, type.split(":").pop(), String(id), `agent-${id}`].some((name) => names.has(fold(name)));
        },
        // An unknown ID or folder counts as excluded while the user excludes any. A worktree belongs to its main checkout.
        excludesSession({ id, folder }) {
            return (sessions.length > 0 && (typeof id !== "string" || id === ""
                || sessions.some((s) => id.toLowerCase().startsWith(s.toLowerCase()))))
                || (roots.length > 0 && (!isFullPath(folder) || isHidden(folder)));
        },
    };
}

// ---------------------------------------------------------------- may this path be shown

// Answers are remembered, so make new Limits to look again.
function remember(answer) {
    const cache = new Map();
    return (file) => {
        if (!cache.has(file))
            cache.set(file, answer(file));
        return cache.get(file);
    };
}

// A function that gives every place a path in a log can mean, or null when it can't be checked.
// inside: the folders a relative path can start from. links: what linksIn returned.
function pathReader({ inside, links, expand, realOf }) {
    const look = (given) => {
        const file = expand(given);
        const starts = path.isAbsolute(file) ? [file] : inside.map((dir) => `${dir}/${file}`);
        const places = [...new Set(starts.flatMap((f) => placesOf(f, realOf)))];
        const throughLinks = places.flatMap((place) => {
            const names = foldedNames(place);
            return links.filter(([, target]) => startsWith(names, target))
                .map(([link, target]) => [link, ...place.split("/").filter(Boolean).slice(target.length)].join("/"));
        });
        return [...places, ...throughLinks];
    };
    return remember((file) => {
        if (typeof file !== "string" || file === "" || file.includes("\0") || /^~[^/]/.test(file))
            return null; // the last one is another user's home
        try {
            return look(file);
        }
        catch {
            return null;
        }
    });
}

// lists: what compileList returned. Fails closed: a path that can't be checked is covered.
const checker = (lists, readPlaces) => remember((file) => {
    const places = readPlaces(file);
    if (places === null || places.length === 0 || lists.some((l) => l.unclear))
        return true;
    const budget = newBudget();
    try {
        return places.some((f) => {
            const read = readPath(f, budget);
            return lists.some((l) => l.matches(read));
        });
    }
    catch {
        return true;
    }
});

// ---------------------------------------------------------------- everything together

// folders: where the session ran, main's first folder first. live: the rules Claude Code gives a mod.
// Throws when transcript reading is off or metamorph's own config is broken: then nothing is opened at all.
// editsOnly is for a write: it reads no transcript, so only Claude Code's rules count, not metamorph's own settings.
function loadLimits({ dataRoot, pluginRoot, folders, sessionId, live, isCurrent = false, env = process.env,
    home = os.homedir(), root, managedDir = MANAGED_DIR, profileDirs, windowsDir = WINDOWS_DIR, editsOnly = false }) {
    const why = new Set();
    if (root === undefined && env.CLAUDE_CONFIG_DIR && !path.isAbsolute(env.CLAUDE_CONFIG_DIR))
        why.add("config");
    const userRoot = root ?? configRoot(env, home);
    const expand = (file) => file === "~" || file.startsWith("~/") ? home + file.slice(1) : file;
    const privacy = editsOnly ? { denyGlobs: [], claudeRoot: userRoot } : loadPrivacy(dataRoot, pluginRoot, userRoot);
    const exclude = editsOnly ? {} : exclusions(readExclude(dataRoot, pluginRoot), { expand, home });

    const saved = isSessionId(sessionId) ? readJson(liveFile(dataRoot, sessionId)) : undefined;
    const known = [live, saved].filter(isLive);
    if ([live, saved].some((given) => given !== undefined && !isLive(given)) || (isCurrent && !isLive(live)))
        why.add("live");
    // Rules that are there and can't be read may be about the logs.
    if (saved !== undefined && !isLive(saved))
        why.add("saved");

    // Claude Code reads settings in the session's first folder only, so only that one must still be there.
    const byFolder = folders.filter(isFullPath).map((f) => withReal([f]));
    const places = [...new Set(byFolder.flat())];
    const found = byFolder.map((same) => same.map((place) => settingsDirs(place)));
    if (!isFullPath(folders[0]))
        why.add("unknown");
    else if (found[0].every((f) => f.isGone))
        why.add("folder");
    if (found.flat().some((f) => f.noMain))
        why.add("main");
    const projects = [...new Set(found.flat().flatMap((f) => f.dirs))];

    // One entry per source: its rules about files, and the folders "/x" starts from (null when they are not known).
    const sources = [];
    const fileRules = (rules) => rules.map((r) => ({ given: r, ...parseRule(r.rule) })).filter((r) => r.reads || r.edits);
    const added = known.flatMap((l) => l.directories ?? []).map((d) => d.path);
    let evidence = true;
    let bytes = 0;
    const addFile = (file, slash, kind) => {
        try {
            bytes += fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
        }
        catch (err) {
            if (err.code !== "ENOTDIR") // Node 18 throws it when .claude is a file; newer ones say "no entry".
                throw err;
        }
        if (bytes > MAX_SETTINGS_BYTES) {
            why.add("many");
            evidence = false;
            return;
        }
        const settings = readSettings(file);
        if (settings === undefined)
            return;
        if (settings === null) {
            why.add(kind);
            evidence = false;
            return;
        }
        sources.push({ rules: fileRules(settings.rules), slash: slash && [...new Set(slash)] });
        added.push(...settings.directories);
        evidence &&= !settings.blocksMods;
        if (kind === "managed" && settings.hasHelper && known.length === 0)
            why.add("profile");
    };
    const managed = managedFiles(managedDir, userRoot);
    if (managed.isBroken) {
        why.add("managed");
        evidence = false;
    }
    managed.files.forEach((file) => addFile(file, null, "managed"));
    addFile(path.join(userRoot, "settings.json"), [userRoot], "user");
    for (const dir of projects) {
        addFile(path.join(dir, ".claude", "settings.json"), [...places, dir], "project");
        addFile(path.join(dir, ".claude", "settings.local.json"), [...places, dir], "local");
    }
    for (const { rules } of known) {
        const bySource = new Map();
        for (const rule of fileRules(rules)) {
            const { source } = rule.given;
            bySource.set(source, bySource.get(source) ?? []).get(source).push(rule);
        }
        for (const [source, own] of bySource) {
            const slash = source === "user" ? [userRoot]
                : ["project", "local", "cli", "command", "session"].includes(source) ? [...new Set([...places, ...projects])] : null;
            sources.push({ rules: own, slash });
        }
    }
    const profiles = profileDirs ?? (process.platform === "darwin"
        ? ["/Library/Managed Preferences", path.join("/Library/Managed Preferences", os.userInfo().username)] : []);
    const unread = [...profiles.map((dir) => path.join(dir, PROFILE)), ...WINDOWS_FILES.map((name) => path.join(windowsDir, name))];
    if (known.length === 0 && unread.some((file) => !isAbsent(file)))
        why.add("profile");

    // A relative extra folder starts at the session's folder.
    const inside = [...new Set([...places, ...projects,
        ...added.map(expand).flatMap((d) => path.isAbsolute(d) ? [d] : places.map((p) => `${p}/${d}`))])];
    // Every rule is followed from every folder, so thousands of both would take minutes.
    const allRules = sources.flatMap((s) => s.rules);
    // The same rule from the file, the live list and the saved one counts once; "/x", "//x" and "~/x" start in one place.
    const different = [...new Map(allRules.map((r) => [r.given.rule, r])).values()];
    const pairs = different.reduce((sum, r) => sum + (r.pattern && !/^[!~/]/.test(r.pattern) ? inside.length : 1), 0);
    if (inside.length > MAX_FOLDERS || sources.length > MAX_FOLDERS || pairs > MAX_PAIRS
        || different.reduce((sum, r) => sum + r.given.rule.length, 0) > MAX_RULE_TEXT) {
        why.add("many");
        inside.length = 0;
        sources.length = 0;
    }
    const walking = { left: MAX_WALK };
    const realOf = linkReader(walking);
    // An exception only reaches the rules of its own source and list.
    const compile = (behaviors, isWanted) => sources.flatMap(({ rules, slash }) => behaviors.flatMap((behavior) => {
        const list = rules.filter((r) => r.given.behavior === behavior && isWanted(r));
        return list.length > 0 ? [compileList(list, { slash, folders: inside, home, realOf })] : [];
    }));
    const read = compile(["deny", "ask"], (r) => r.reads);
    if (read.some((list) => list.unclear))
        why.add("rule");
    // A rule that is unclear closes everything, so links no longer matter.
    const links = why.has("rule") ? [] : linksIn(inside, allRules.map((r) => r.pattern).filter(Boolean), realOf);
    const editLists = compile(["deny", "ask"], (r) => r.edits);
    // A rule or folder that was not followed to the end may be about anything.
    if (walking.left < 0)
        why.add("many");
    // No budget from here: one path at a time, each at most MAX_PATH long.
    const readPlaces = pathReader({ inside, links, expand, realOf: linkReader() });
    const isReadCovered = checker(read, readPlaces);
    // An edit Claude Code would ask about is not one metamorph may make by itself.
    const isEditCovered = checker(editLists, readPlaces);

    const contents = why.size === 0;
    const isClosed = CLOSES_LOGS.some((key) => why.has(key));
    const mayOpenLog = (file) => !isClosed && !isReadCovered(file);
    const withholds = (file) => !contents || isReadCovered(file) || [file, ...readPlaces(file)].some((f) => isDeniedPath(f, privacy));
    const keys = [...why];
    if (!isClosed && !mayOpenLog(path.join(userRoot, "projects", "-metamorph-any", "metamorph-any.jsonl")))
        keys.push("logs");
    if (!contents && exclude.names)
        keys.push("names");
    if (contents && known.length === 0)
        keys.push("past");
    if (!evidence)
        keys.push("evidence");
    // Unusable saved rules have no notice: the logs are closed, and the refusal says it.
    return { contents, evidence, notices: keys.filter((key) => key !== "saved").map((key) => NOTICE[key]), privacy, withholds, mayOpenLog,
        isSavedUnusable: why.has("saved"),
        // No rule about reading, and none that could not be read. An unknown folder is left to the caller.
        noReadRules: read.length === 0 && [...why].every((key) => key === "unknown"),
        // An edit reads no transcript, so metamorph's own secret-file names say nothing about it
        mayEdit: (file) => !(editsOnly ? !contents || isReadCovered(file) : withholds(file)) && !isEditCovered(file), ...exclude };
}

module.exports = { configRoot, loadLimits, saveLiveRules, NOTICE };
