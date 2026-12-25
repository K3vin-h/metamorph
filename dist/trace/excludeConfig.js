"use strict";
// The shape of trace.exclude in config.jsonc: what the user hid from the trace. A value that could never match is refused: it would hide nothing, and say nothing.
const { isObject } = require("./requests.js");

const MAX_EXCLUDES = 200;
const SESSION_ID = /^[0-9a-f][0-9a-f-]{7,63}$/i;
const isExcludeName = (v) => typeof v === "string" && v.trim() !== "";
const excludeList = (v) => Array.isArray(v) ? v.filter(isExcludeName).slice(0, MAX_EXCLUDES) : [];
const EXCLUDES = {
    agents: [() => true, "agent types or IDs"],
    projects: [(v) => /^(?:\/|~\/|~$)/.test(v) && !v.includes("*"), "full folder paths, starting with / or ~/ and without *"],
    sessions: [(v) => SESSION_ID.test(v), "session IDs of at least 8 characters"],
};
const hasOnly = (value, keys) => isObject(value) && Object.keys(value).every((key) => keys.includes(key));
// null, or the first setting under trace that can't be used and what it must be
function excludeProblem(trace) {
    if (trace === undefined)
        return null;
    if (!hasOnly(trace, ["exclude"]))
        return ["trace", "an object with only exclude in it"];
    if (trace.exclude === undefined)
        return null;
    if (!hasOnly(trace.exclude, Object.keys(EXCLUDES)))
        return ["trace.exclude", "an object with only agents, projects and sessions in it"];
    for (const [key, [isValid, what]] of Object.entries(EXCLUDES)) {
        const list = trace.exclude[key];
        if (list !== undefined && !(Array.isArray(list) && list.length <= MAX_EXCLUDES
            && list.every((v) => isExcludeName(v) && isValid(v.trim()))))
            return [`trace.exclude.${key}`, `a list of at most ${MAX_EXCLUDES} ${what}`];
    }
    return null;
}

module.exports = { EXCLUDES, SESSION_ID, excludeList, excludeProblem };
