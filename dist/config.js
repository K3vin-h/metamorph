"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULTS = void 0;
exports.loadConfig = loadConfig;
exports.writeConfig = writeConfig;
exports.warnLeftOut = warnLeftOut;
exports.configBeforeSave = configBeforeSave;
exports.setConfigValue = setConfigValue;
exports.assertValidPayload = assertValidPayload;
exports.keepExclusions = keepExclusions;
exports.readConfigForUpdate = readConfigForUpdate;
exports.mergeWithDefaults = mergeWithDefaults;
exports.stripJsoncComments = stripJsoncComments;
const { isDeepStrictEqual } = require("util");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const atomicWrite_js_1 = require("./atomicWrite.js");
const hookErrors_js_1 = require("./hookErrors.js");
const { EXCLUDES, excludeList, excludeProblem } = require("./trace/excludeConfig.js");
const { clean } = require("./runtime.js");
const DEFAULTS = {
    mode: "suggest",
    warmupSessions: 5,
    maxSuggestionsPerRun: 3,
    flagThreshold: 40,
    read: {
        scope: "both",
        transcripts: "redacted",
        mistakeTracking: true,
        denyGlobs: ["projects/**/secrets*", "**/*.env*", "**/.env", "**/credentials*"],
        trackCursor: true,
        trackCodex: true,
    },
    write: {
        targets: { agents: true, skills: true, claudeMd: false },
        allow: ["agents/*", "skills/*/SKILL.md"],
        deny: [],
    },
    style: { deriveGuide: true, preserveSkeleton: true },
    trackers: ["agentFreq", "toolMix", "langs", "deadWeight", "timeOfDay", "acceptReject", "modelUse"],
    improve: {
        skipNeverInvoked: true,
        minScore: 30,
        minInvocations: 1,
    },
    trace: { exclude: { agents: [], projects: [], sessions: [] }, names: true },
};
exports.DEFAULTS = DEFAULTS;
function stripJsoncComments(text) {
    // Remove // line comments and /* block comments */ while preserving string contents
    let result = "";
    let i = 0;
    let inString = false;
    while (i < text.length) {
        if (inString) {
            if (text[i] === "\\" && i + 1 < text.length) {
                result += text[i] + text[i + 1];
                i += 2;
                continue;
            }
            if (text[i] === '"')
                inString = false;
            result += text[i++];
            continue;
        }
        if (text[i] === '"') {
            inString = true;
            result += text[i++];
            continue;
        }
        if (text[i] === "/" && text[i + 1] === "/") {
            while (i < text.length && text[i] !== "\n")
                i++;
            continue;
        }
        if (text[i] === "/" && text[i + 1] === "*") {
            i += 2;
            while (i < text.length && !(text[i] === "*" && text[i + 1] === "/"))
                i++;
            i += 2;
            continue;
        }
        result += text[i++];
    }
    return result;
}
// Bound glob lists so a pathological config can't stall permission checks
const MAX_GLOBS = 100;
const MAX_GLOB_LENGTH = 256;
function sanitizeGlobs(value, fallback) {
    if (!Array.isArray(value))
        return fallback;
    return value
        .filter((g) => typeof g === "string" && g.length > 0 && g.length <= MAX_GLOB_LENGTH)
        .slice(0, MAX_GLOBS);
}
function isValidPrivacyMode(v) {
    return v === "full" || v === "redacted" || v === "off";
}
function parseClaudeMdScope(v) {
    if (v === "global" || v === "local" || v === "both")
        return v;
    if (v === false || v === null || v === undefined)
        return false;
    if (v === true)
        return "both"; // backward-compat
    return false; // unknown value: fail closed
}
function cloneDefaults() {
    return structuredClone(DEFAULTS);
}
// Only accept a custom transcript root that lives strictly inside the user's home dir
function homeRoot(v) {
    if (typeof v !== "string" || v.length === 0)
        return false;
    const rel = path.relative(path.resolve(os.homedir()), path.resolve(v));
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
function mergeWithDefaults(raw) {
    if (typeof raw !== "object" || raw === null)
        return cloneDefaults();
    const r = raw;
    const read = (typeof r.read === "object" && r.read !== null ? r.read : {});
    const write = (typeof r.write === "object" && r.write !== null ? r.write : {});
    const targets = (typeof write.targets === "object" && write.targets !== null ? write.targets : {});
    const style = (typeof r.style === "object" && r.style !== null ? r.style : {});
    const improve = (typeof r.improve === "object" && r.improve !== null ? r.improve : {});
    const exclude = r.trace?.exclude;
    return {
        mode: "suggest",
        warmupSessions: typeof r.warmupSessions === "number" ? Math.max(1, Math.min(50, r.warmupSessions)) : DEFAULTS.warmupSessions,
        maxSuggestionsPerRun: typeof r.maxSuggestionsPerRun === "number" ? Math.max(1, Math.min(20, r.maxSuggestionsPerRun)) : DEFAULTS.maxSuggestionsPerRun,
        flagThreshold: typeof r.flagThreshold === "number" ? Math.max(0, Math.min(100, r.flagThreshold)) : DEFAULTS.flagThreshold,
        read: {
            scope: (read.scope === "global" || read.scope === "project" || read.scope === "both") ? read.scope : DEFAULTS.read.scope,
            transcripts: isValidPrivacyMode(read.transcripts) ? read.transcripts : DEFAULTS.read.transcripts,
            mistakeTracking: typeof read.mistakeTracking === "boolean"
                ? read.mistakeTracking
                : DEFAULTS.read.mistakeTracking,
            denyGlobs: sanitizeGlobs(read.denyGlobs, DEFAULTS.read.denyGlobs),
            trackCursor: typeof read.trackCursor === "boolean" ? read.trackCursor : DEFAULTS.read.trackCursor,
            trackCodex: typeof read.trackCodex === "boolean" ? read.trackCodex : DEFAULTS.read.trackCodex,
            ...(homeRoot(read.cursorRoot) ? { cursorRoot: read.cursorRoot } : {}),
            ...(homeRoot(read.codexRoot) ? { codexRoot: read.codexRoot } : {}),
        },
        write: {
            targets: {
                agents: typeof targets.agents === "boolean" ? targets.agents : DEFAULTS.write.targets.agents,
                skills: typeof targets.skills === "boolean" ? targets.skills : DEFAULTS.write.targets.skills,
                claudeMd: parseClaudeMdScope(targets.claudeMd),
            },
            allow: sanitizeGlobs(write.allow, DEFAULTS.write.allow),
            deny: sanitizeGlobs(write.deny, DEFAULTS.write.deny),
        },
        style: {
            deriveGuide: typeof style.deriveGuide === "boolean" ? style.deriveGuide : DEFAULTS.style.deriveGuide,
            preserveSkeleton: typeof style.preserveSkeleton === "boolean" ? style.preserveSkeleton : DEFAULTS.style.preserveSkeleton,
        },
        trackers: Array.isArray(r.trackers) ? r.trackers.filter((t) => typeof t === "string") : DEFAULTS.trackers,
        improve: {
            skipNeverInvoked: typeof improve.skipNeverInvoked === "boolean"
                ? improve.skipNeverInvoked
                : DEFAULTS.improve.skipNeverInvoked,
            minScore: typeof improve.minScore === "number"
                ? Math.max(0, Math.min(100, improve.minScore))
                : DEFAULTS.improve.minScore,
            minInvocations: typeof improve.minInvocations === "number"
                ? Math.max(0, Math.min(100, improve.minInvocations))
                : DEFAULTS.improve.minInvocations,
        },
        trace: {
            exclude: {
                agents: excludeList(exclude?.agents),
                projects: excludeList(exclude?.projects),
                sessions: excludeList(exclude?.sessions),
            },
            names: r.trace?.names !== false,
        },
    };
}
function loadConfig(pluginRoot) {
    const configPath = path.join(pluginRoot, "config.jsonc");
    try {
        const raw = fs.readFileSync(configPath, "utf8");
        const stripped = stripJsoncComments(raw);
        const parsed = JSON.parse(stripped);
        return mergeWithDefaults(parsed);
    }
    catch (err) {
        if ((0, hookErrors_js_1.isNodeError)(err, "ENOENT")) {
            return cloneDefaults();
        }
        // Fixed text for a parse failure: the parser's message can quote the file
        (0, hookErrors_js_1.logHookError)(pluginRoot, "load-config", err instanceof SyntaxError ? "config.jsonc is not valid JSON; using defaults" : err);
        return cloneDefaults();
    }
}
// Saving through a link can overwrite a foreign file, and renaming over it would detach it
function assertPlainConfigFile(configPath) {
    const stat = fs.lstatSync(configPath, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
        throw new Error("config.jsonc in the data folder is a link. Nothing was changed; edit the file it points to, or replace the link with a regular file.");
    }
    return stat;
}
function writeConfig(pluginRoot, config) {
    const configPath = path.join(pluginRoot, "config.jsonc");
    const json = JSON.stringify(config, null, 2);
    const cannotWrite = (err) => new Error(`Cannot write ${clean(configPath)} (${err.code}). Nothing was changed.`);
    try {
        fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    }
    catch (err) {
        throw cannotWrite(err);
    }
    const stat = assertPlainConfigFile(configPath);
    if (stat && !stat.isFile()) {
        throw new Error("config.jsonc in the data folder is not a regular file. Nothing was changed.");
    }
    try {
        // A new one is private, since it can name excluded projects. One that is there keeps its mode.
        (0, atomicWrite_js_1.atomicWrite)(configPath, json, stat ? {} : { mode: 0o600 });
    }
    catch (err) {
        throw cannotWrite(err);
    }
}
// Dotted names of the keys that do not come through mergeWithDefaults: ones it cannot keep, and known ones whose
// value goes back to the default. Names only: values may be private.
function notKept(given, kept, defaults, prefix = "") {
    return Object.keys(given).flatMap((key) => {
        const name = `${prefix}${key}`;
        if (!Object.hasOwn(kept, key))
            return [{ name, unknown: true }];
        if (isPlainObject(given[key]) && isPlainObject(kept[key]))
            return notKept(given[key], kept[key], defaults?.[key], `${name}.`);
        const isReset = !isDeepStrictEqual(given[key], kept[key]) && isDeepStrictEqual(kept[key], defaults?.[key]);
        return isReset ? [{ name, unknown: false }] : [];
    });
}
// before: the settings being replaced. A value of theirs that the new ones give again is not reset.
function warnLeftOut(before, given = {}) {
    const has = (name) => name.split(".").reduce((o, k) => (isPlainObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), given) !== undefined;
    const [old, now] = [before, given].map((config) => notKept(config, mergeWithDefaults(config), DEFAULTS));
    const found = [...old.filter((f) => f.unknown || !has(f.name)), ...now];
    for (const [unknown, text] of [
        [true, "config.jsonc was saved without these keys, which it cannot keep"],
        [false, "these settings had a value metamorph cannot use and are now at the default"],
    ]) {
        const names = new Set(found.filter((f) => f.unknown === unknown).map((f) => clean(f.name)));
        if (names.size > 0)
            console.warn(`metamorph: ${text}: ${[...names].join(", ")}`);
    }
}
// The settings a save is about to replace, for the warning above; a file that can't be read gives none
function configBeforeSave(dataRoot, pluginRoot) {
    try {
        return readConfigInUse(dataRoot, pluginRoot, "").config;
    }
    catch {
        return {};
    }
}
const SAFE_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isGlobList = (v) => Array.isArray(v) && v.length <= MAX_GLOBS
    && v.every((g) => typeof g === "string" && g.length > 0 && g.length <= MAX_GLOB_LENGTH);
// mergeWithDefaults silently drops these, so writing its result back would lose the user's rules
function assertRulesSurviveMerge(config, source, outcome) {
    const check = (name, value, isValid, expected) => {
        if (value !== undefined && !isValid(value)) {
            throw new Error(`${name} in ${source} must be ${expected}. ${outcome}`);
        }
    };
    const { read, write } = config;
    const globList = `a list of at most ${MAX_GLOBS} strings of 1 to ${MAX_GLOB_LENGTH} characters`;
    check("read", read, isPlainObject, "an object");
    check("write", write, isPlainObject, "an object");
    check("write.targets", write?.targets, isPlainObject, "an object");
    check("read.denyGlobs", read?.denyGlobs, isGlobList, globList);
    check("write.allow", write?.allow, isGlobList, globList);
    check("write.deny", write?.deny, isGlobList, globList);
    const isBoolean = (v) => typeof v === "boolean";
    check("write.targets.agents", write?.targets?.agents, isBoolean, "true or false");
    check("write.targets.skills", write?.targets?.skills, isBoolean, "true or false");
    check("read.trackCursor", read?.trackCursor, isBoolean, "true or false");
    check("read.trackCodex", read?.trackCodex, isBoolean, "true or false");
    check("read.mistakeTracking", read?.mistakeTracking, isBoolean, "true or false");
    check("read.transcripts", read?.transcripts, isValidPrivacyMode, '"full", "redacted" or "off"');
    const problem = excludeProblem(config.trace);
    if (problem) {
        throw new Error(`${problem[0]} in ${source} must be ${problem[1]}. ${outcome}`);
    }
}
// config-write replaces the whole file, so only the payload is checked
function assertValidPayload(payload) {
    if (!isPlainObject(payload)) {
        throw new Error("The config-write payload is not a JSON object. Nothing was written.");
    }
    assertRulesSurviveMerge(payload, "the config-write payload", "Nothing was written.");
}
// The config the trace uses: the data folder's, else the plugin's. loadConfig falls back to defaults, which would lose the user's rules when written back.
function readConfigInUse(dataRoot, pluginRoot, outcome, isSaving = true) {
    if (isSaving)
        assertPlainConfigFile(path.join(dataRoot, "config.jsonc"));
    for (const [root, folder] of [[dataRoot, "data"], [pluginRoot, "plugin"]]) {
        const source = `config.jsonc in the ${folder} folder`;
        const configPath = path.join(root, "config.jsonc");
        let raw;
        try {
            raw = fs.readFileSync(configPath, "utf8");
        }
        catch (err) {
            // A link that leads nowhere is a lost config, not a missing one
            if ((0, hookErrors_js_1.isNodeError)(err, "ENOENT") && !fs.lstatSync(configPath, { throwIfNoEntry: false }))
                continue;
            throw new Error(`Cannot read ${source} (${err.code}). ${outcome}`);
        }
        let config;
        try {
            config = JSON.parse(stripJsoncComments(raw));
        }
        catch {
            // Fixed text: the parser's message can quote the file
            throw new Error(`${source} is not valid JSON. ${outcome}`);
        }
        if (!isPlainObject(config)) {
            throw new Error(`${source} is not a JSON object. ${outcome}`);
        }
        return { config, source };
    }
    return { config: {} };
}
// config-write replaces the file. A payload that leaves out an exclusion list or trace.names must not show again what
// the user hid.
function keepExclusions(dataRoot, pluginRoot, payload) {
    const given = payload.trace?.exclude ?? {};
    const isComplete = Object.keys(EXCLUDES).every((key) => given[key] !== undefined);
    if (isComplete && payload.trace.names !== undefined) {
        return payload;
    }
    const outcome = "Nothing was written; fix the file, or give all three exclusion lists (agents, projects, sessions) in the payload.";
    // Stays false when the old value can't be read
    let names = false;
    let trace;
    try {
        const { config, source } = readConfigInUse(dataRoot, pluginRoot, outcome);
        trace = config.trace;
        names = excludeProblem(trace) === null && trace?.names !== false;
        if (!isComplete) {
            assertRulesSurviveMerge({ trace }, source, outcome);
        }
    }
    catch (err) {
        // A payload with all three lists is how a broken file is replaced
        if (!isComplete) {
            throw err;
        }
    }
    return { ...payload, trace: { names, ...payload.trace, exclude: { ...trace?.exclude, ...given } } };
}
// Every rule must be readable. isSaving: the file is about to be written back, so it must not be a link.
function readConfigForUpdate(dataRoot, pluginRoot, isSaving = true) {
    return mergeWithDefaults(readCheckedConfig(dataRoot, pluginRoot, isSaving));
}
function readCheckedConfig(dataRoot, pluginRoot, isSaving) {
    const outcome = "Nothing was changed; fix the file and try again.";
    const { config, source } = readConfigInUse(dataRoot, pluginRoot, outcome, isSaving);
    assertRulesSurviveMerge(config, source, outcome);
    return config;
}
function setConfigValue(dataRoot, keyPath, rawValue, pluginRoot = dataRoot) {
    const before = readCheckedConfig(dataRoot, pluginRoot, true);
    const config = mergeWithDefaults(before);
    const keys = keyPath.split(".");
    // Block prototype pollution — every key segment must be a safe identifier (M-6)
    for (const k of keys) {
        if (!SAFE_KEY_RE.test(k)) {
            throw new Error(`Invalid config key segment: "${k}"`);
        }
    }
    // Parse value — guard empty string to avoid Number("") === 0 coercion (MEDIUM)
    let value = rawValue;
    if (rawValue === "true")
        value = true;
    else if (rawValue === "false")
        value = false;
    else if (rawValue.trim() !== "" && !isNaN(Number(rawValue)))
        value = Number(rawValue);
    // Set nested key
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let obj = config;
    // The value is always a scalar, so writing over a list or group would reset it to defaults
    const notSettable = `${keyPath} is a list or group, which config-set cannot change. Edit config.jsonc in the data folder.`;
    for (let i = 0; i < keys.length - 1; i++) {
        if (typeof obj[keys[i]] !== "object" || obj[keys[i]] === null) {
            throw new Error(`Invalid config key path: ${keyPath}`);
        }
        obj = obj[keys[i]];
        if (Array.isArray(obj)) {
            throw new Error(notSettable);
        }
    }
    const last = keys[keys.length - 1];
    if (typeof obj[last] === "object" && obj[last] !== null) {
        throw new Error(notSettable);
    }
    obj[last] = value;
    // Re-merge with defaults to validate all bounds
    const validated = mergeWithDefaults(config);
    // A value the merge replaces, clamps or drops must not be reported as saved; true is documented for claudeMd
    const expected = keyPath === "write.targets.claudeMd" && value === true ? "both" : value;
    if (keys.reduce((o, k) => o?.[k], validated) !== expected) {
        throw new Error(`${keyPath} is not a setting, or does not accept that value. Nothing was changed.`);
    }
    writeConfig(dataRoot, validated);
    warnLeftOut(before, keys.reduceRight((inner, key) => ({ [key]: inner }), value));
}
//# sourceMappingURL=config.js.map