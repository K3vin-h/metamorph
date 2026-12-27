"use strict";
// Claude Code's Read and Edit rules: https://code.claude.com/docs/en/permissions
// Where the docs leave a question open, this takes the reading that hides more.
const fs = require("fs");
const path = require("path");

const SEARCHES = ["grep", "glob", "ls", "notebookread"];
const EDITS = ["edit", "write", "multiedit", "notebookedit"];
const MAX_PATTERN = 4096;
const MAX_PATH = 4096; // no system opens a longer one
const MAX_RULES = 2000; // in one list
const MAX_LINKS = 40;
const MAX_ENTRIES = 1000; // looked at for links, in all folders together
// Comparisons for one path. Real settings stay far below it; past it the path counts as covered.
const MAX_STEPS = 1e6;
const STAR = Symbol("any run");
const WILD = /[*?[\\]/;

// ---------------------------------------------------------------- matching

const newBudget = () => ({ left: MAX_STEPS });
function spend(budget, steps) {
    budget.left -= steps;
    if (budget.left < 0)
        throw new Error("too many comparisons");
}

// Folders in a path and characters in a name are the same problem: a star stands for any run of items.
// No regular expression, and a budget, so a crafted rule can't stall it.
function matchRun(tokens, items, same, budget, start = 0, end = items.length) {
    let t = 0;
    let i = start;
    let star = -1;
    let from = 0;
    while (i < end) {
        spend(budget, 1);
        if (tokens[t] === STAR) {
            star = t;
            t += 1;
            from = i;
            if (t === tokens.length)
                return true;
        }
        else if (t < tokens.length && same(tokens[t], items[i], budget)) {
            t += 1;
            i += 1;
        }
        else if (star !== -1) {
            t = star + 1;
            from += 1;
            i = from;
        }
        else
            return false;
    }
    while (tokens[t] === STAR)
        t += 1;
    return t === tokens.length;
}

// One folder or file name of a gitignore pattern, in parts: *, ?, [a-z], [!a-z], \x and plain characters.
function partsOf(source) {
    const parts = [];
    const chars = Array.from(source);
    const lastClose = chars.lastIndexOf("]");
    for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        const not = c === "[" && /[!^]/.test(chars[i + 1] ?? "");
        const first = i + (not ? 2 : 1);
        const end = c === "[" && first + 1 <= lastClose ? chars.indexOf("]", first + 1) : -1;
        if (c === "*")
            parts.push({ star: true });
        else if (c === "?")
            parts.push({ any: true });
        else if (end !== -1) {
            parts.push({ set: chars.slice(first, end), not });
            i = end;
        }
        else if (c === "\\" && i + 1 < chars.length) {
            parts.push({ char: chars[i + 1] });
            i += 1;
        }
        else
            parts.push({ char: c, isLoose: c === "\\" });
    }
    return parts;
}

// Forms that gitignore tools read differently, or that mean something else once case is folded:
// [[:digit:]], a backslash in brackets, [!a-z], [A-z], and a backslash at the end of a name.
function isOdd(name) {
    return WILD.test(name) && partsOf(name).some(({ set, not, isLoose }) => isLoose || (set !== undefined
        && (set.includes("\\") || /\[[:.=]/.test(set.join("")) || (not && /\p{L}/u.test(set.join("")))
            || set.some((c, k) => c === "-" && k > 0 && set[k + 1] !== undefined
                && !(set[k - 1] <= set[k + 1] && /^(?:[a-z]{2}|[A-Z]{2}|[0-9]{2})$/.test(set[k - 1] + set[k + 1]))))));
}

const inSet = (set, x) => set.some((low, k) => x === low
    || (set[k + 1] === "-" && set[k + 2] !== undefined && x >= low && x <= set[k + 2]));

// A string when the name has no wildcard, which is the usual and quick case.
function nameToken(source) {
    if (!WILD.test(source))
        return source;
    const parts = partsOf(source);
    if (parts.every((p) => p.char !== undefined))
        return parts.map((p) => p.char).join("");
    return parts.map(({ star, any, set, not, char }) => star ? STAR : any ? () => true
        : set ? (x, budget) => (spend(budget, set.length), not !== inSet(set, x)) : (x) => x === char); // a set is read through
}
const sameChar = (token, c, budget) => token(c, budget);
const sameName = (token, name, budget) => typeof token === "string" ? token === name.text
    : matchRun(token, name.chars, sameChar, budget);
// git reads "***/" as "**/", so a run of stars is any number of folders: that hides more
const MANY_STARS = /^\*{3,}$/;
const toTokens = (names) => names.map((n) => n === "**" || MANY_STARS.test(n) ? STAR : nameToken(n));
const ANY_NAME = nameToken("*");

// ---------------------------------------------------------------- the forms of a name

const isPlain = (text) => /^[\x00-\x7f]*$/.test(text);
// A final sigma is another letter only at the end of a word, and a wildcard can stand there.
const fold = (text, form = "NFC") => text.toLowerCase().normalize(form).replace(/\u03c2/g, "\u03c3");
// "e" with an accent is one character or two. A rule that fits either counts.
const formsOf = (text, change) => (isPlain(text) ? ["NFC"] : ["NFC", "NFD"]).map((form) => change(text, form));
const exact = (text, form) => text.normalize(form);
const asNames = (text) => namesOf(text).map((name) => ({ text: name, chars: Array.from(name) }));
const namesOf = (file) => file.split("/").filter(Boolean);

// A full path, ready to be compared. Shared by all lists so that they share one budget.
function readPath(file, budget = newBudget()) {
    const names = namesOf(file);
    let cased;
    return { budget, size: names.length, folded: formsOf(file, fold).map(asNames),
        exact: () => cased ??= formsOf(file, exact).map(asNames) };
}

const startsWith = (names, base) => base.length <= names.length && base.every((name, i) => name === names[i]);
const foldedNames = (file) => namesOf(fold(file));

// ---------------------------------------------------------------- links

// Where a link leads. null: not a link. undefined: nothing is there.
function targetOf(place) {
    try {
        const stat = fs.lstatSync(place, { throwIfNoEntry: false });
        return stat?.isSymbolicLink() ? fs.readlinkSync(place) : stat && null;
    }
    catch (err) {
        if (err.code === "ENOTDIR")
            return undefined;
        throw err;
    }
}

// Follows a path one name at a time, as the system does: ".." after a link starts from where the link leads, and a
// link still counts when its target is gone. Each reader remembers what it saw. Throws when it can't look.
// budget: of characters, for all paths together. Past it every path throws, and budget.left stays below zero.
function linkReader(budget) {
    const seen = new Map();
    const read = (file) => {
        if (file.length > MAX_PATH) {
            // Under a budget this spends it all: a crafted rule costs time here before any walking.
            if (budget)
                budget.left = -1;
            throw new Error("the path is too long");
        }
        const left = file.split("/").reverse();
        let at = "/";
        let isGone = false; // then so is everything in it
        for (let links = 0; left.length > 0;) {
            const name = left.pop();
            if (name === "" || name === ".")
                continue;
            const next = name === ".." ? path.dirname(at) : `${at === "/" ? "" : at}/${name}`;
            if (budget)
                spend(budget, next.length); // each step reads the whole path so far
            // Looking at a network folder can mount it.
            const isKnown = name === ".." || isGone || at === "/net" || at.startsWith("/net/");
            if (!isKnown && !seen.has(next))
                seen.set(next, targetOf(next));
            const target = isKnown ? null : seen.get(next);
            isGone = target === undefined || (isGone && name !== "..");
            if (!target) {
                at = next;
                continue;
            }
            links += 1;
            if (links > MAX_LINKS)
                throw new Error("too many links");
            left.push(...target.split("/").reverse());
            at = target.startsWith("/") ? "/" : at;
        }
        return at;
    };
    read.isSpent = () => budget !== undefined && budget.left < 0;
    return read;
}

const hasDots = (file) => /(?:^|\/)\.\.(?:\/|$)/.test(file);

// Every place a full path can mean. "link/../x" is one file to the system and another one to a tool that tidies the
// path first: both count. So don't tidy a path before it gets here. Throws when it can't look.
const placesOf = (file, realOf = linkReader()) =>
    [...new Set([path.resolve(file), realOf(file), ...(hasDots(file) ? [realOf(path.resolve(file))] : [])])];

// The same for a list. A path that can't be followed stands for itself. Once the reader is spent the list is empty:
// whoever gave it a budget must then hide everything.
function withReal(files, realOf = linkReader()) {
    return [...new Set(files.flatMap((f) => {
        if (realOf.isSpent())
            return [];
        try {
            return placesOf(f, realOf);
        }
        catch {
            return [path.resolve(f)];
        }
    }))];
}

// The links in the session's folders, as [link, names of where it leads]: a rule about a link is about that place too.
// Looks at what is directly in each folder, for rules with a wildcard, and at the start of each rule.
// shortcut: a wildcard misses a link deeper down or after the first 1,000 entries of all folders, walk them if that matters
function linksIn(folders, patterns, realOf) {
    const found = new Map();
    const add = (folder, name) => {
        if (realOf.isSpent())
            return; // even joining the names costs time
        const link = path.join(folder, name);
        const [real] = withReal([link], realOf).slice(-1);
        if (real !== undefined && real !== link)
            found.set(link, foldedNames(real));
    };
    const starts = [...new Set(patterns.filter((p) => !/^[!/~]/.test(p)).map((p) => literalStart(p).join("/")).filter(Boolean))];
    const real = folders.map((f) => withReal([f], realOf)).flatMap((places) => places.length > 1 ? places.slice(1) : places);
    let left = MAX_ENTRIES;
    for (const folder of new Set(real)) {
        starts.forEach((start) => add(folder, start));
        if (left === 0 || realOf.isSpent() || folder === "/net" || folder.startsWith("/net/"))
            continue;
        let dir;
        try {
            dir = fs.opendirSync(folder);
            for (let entry; left > 0 && (entry = dir.readSync()) !== null; left--) {
                if (entry.isSymbolicLink())
                    add(folder, entry.name);
            }
        }
        catch {
            // A folder that is gone or closed to us shows no links.
        }
        finally {
            dir?.closeSync();
        }
    }
    return [...found];
}

// ---------------------------------------------------------------- rules

// "!" reopens files. One we can't be sure of is left out, which hides more: in gitignore "!x/" and "!*/" are about
// folders only, and "!//x" and "!~/x" don't reach the rules it stands with.
function isUsableException(pattern) {
    const rest = pattern.slice(1).replace(/^\.\//, "");
    return !/^(?:\/\/|~)/.test(rest)
        && rest.replace(/^\//, "").split("/").every((n) => n !== "" && n !== "." && n !== ".." && !MANY_STARS.test(n) && !isOdd(n));
}

const isEverything = (pattern) => /^\*{0,2}$/.test(pattern);
const tidy = (pattern) => pattern.split("/").filter((n) => n !== "" && n !== ".");
// The names before the first wildcard.
function literalStart(pattern) {
    const names = tidy(pattern);
    const wild = names.findIndex((n) => WILD.test(n));
    return wild === -1 ? names : names.slice(0, wild);
}
// ".." is followed at the start of a rule, and nowhere else. In "a**/b" git reads "**/" as folders, its docs as "*/".
const isUnclear = (pattern) => /[^*/]\*\*+\//.test(pattern) || tidy(pattern.replace(/^~(?=\/)/, ""))
    .some((name, i, all) => isOdd(name) || (name === ".." && i > 0 && all[i - 1] !== ".."));

// null: says nothing about files, or is an exception left out. pattern null: the whole tool.
// unclear: about files, but we can't tell which.
function parseRule(given) {
    const text = given.trim();
    const m = text.length > MAX_PATTERN ? null : /^([A-Za-z_*]+)\s*(?:\(([^]*)\))?$/.exec(text);
    const tool = nameToken((m ? m[1] : /^[A-Za-z]{0,99}\*?/.exec(text)[0]).toLowerCase());
    const isTool = (name) => sameName(tool, { text: name, chars: Array.from(name) }, newBudget());
    const pattern = m?.[2]?.trim() ?? "";
    // Denying a search tool as a whole hides no file by itself; with a path the user means that path.
    const reads = isTool("read") || (SEARCHES.some(isTool) && (!m || !isEverything(pattern)));
    const edits = EDITS.some(isTool);
    if (!reads && !edits)
        return null;
    if (!m || /^[A-Za-z_]+:/.test(pattern))
        return { reads, edits, unclear: true };
    if (pattern.startsWith("!"))
        return isUsableException(pattern) ? { reads, edits, pattern } : null;
    if (isUnclear(pattern))
        return { reads, edits, unclear: true };
    return { reads, edits, pattern: isEverything(pattern) ? null : pattern };
}

// "x/**" is about what is in x, not x itself.
const insideOnly = (tokens) => tokens.length > 1 && tokens[tokens.length - 1] === STAR
    ? [...tokens.slice(0, -1), ANY_NAME, STAR] : tokens;

// Do the names of a path from one place to another match a pattern, in any of its forms, or in all of them?
const fit = (forms, budget, start, end) => (names, i) => matchRun(forms[Math.min(i, forms.length - 1)], names, sameName, budget, start, end);
const fits = (forms, file, start, end = file.size) => file.folded.some(fit(forms, file.budget, start, end));
const fitsExactly = (forms, file, start, end) => file.exact().every(fit(forms, file.budget, start, end));

// One deny or ask list of one settings source. slash: the folders "/x" starts from, null when they are not known.
// The session's folders are compared without case: a Mac disk and a Windows disk under WSL ignore it.
function compileList(rules, { slash, folders, home, realOf = linkReader() }) {
    if (rules.length > MAX_RULES)
        return { unclear: true, matches: () => true };
    const fixed = [];
    const relative = [];
    // The part before the first wildcard can lead through a link (/etc on macOS): both places count.
    const anchor = (bases, pattern) => {
        const literal = literalStart(pattern);
        const rest = tidy(pattern).slice(literal.length).join("/");
        const forms = formsOf(rest, fold).map((text) => [...toTokens(tidy(text)), STAR]);
        for (const place of withReal(bases.map((base) => [base, ...literal].join("/")), realOf))
            fixed.push({ base: foldedNames(place), forms });
    };
    for (const { pattern: p } of rules.filter((r) => !r.unclear && r.pattern !== null)) {
        if (p.startsWith("!")) {
            const rest = p.slice(1).replace(/^\.\//, "");
            const lead = rest.includes("/") ? [] : [STAR];
            relative.push({ isException: true, forms: formsOf(rest, exact).map((text) => insideOnly([...lead, ...toTokens(tidy(text))])) });
        }
        else if (p.startsWith("//"))
            anchor(["/"], p);
        else if (p === "~" || p.startsWith("~/"))
            anchor([home], p.slice(1));
        else if (p.startsWith("/") && slash)
            anchor(slash, p);
        else if (p.startsWith("/"))
            fixed.push({ base: [], forms: formsOf(p, fold).map((text) => [STAR, ...toTokens(tidy(text).filter((n) => n !== "..")), STAR]) });
        else if (tidy(p)[0] === "..")
            anchor(folders, p);
        else {
            const forms = formsOf(p, fold).map((text) => [STAR, ...toTokens(tidy(text))]);
            // The listing of x is held back by "x/**" too.
            const isInner = forms[0].length > 2 && forms[0][forms[0].length - 1] === STAR;
            relative.push({ isException: false, forms: forms.map(insideOnly), below: forms.map((t) => [...insideOnly(t), STAR]),
                listing: isInner ? forms.map((t) => t.slice(0, -1)) : null });
        }
    }
    const bases = relative.length > 0 ? withReal(folders, realOf).map(foldedNames) : [];
    const hasException = relative.some((r) => r.isException);
    // As in gitignore, the last rule that matches decides, and nothing in a blocked folder can be reopened.
    const isBlocked = (file, skip) => {
        if (!hasException)
            return file.size > skip && relative.some((r) => fits(r.below, file, skip) || (r.listing !== null && fits(r.listing, file, skip)));
        for (let end = skip + 1; end <= file.size; end++) {
            let blocked = false;
            for (const { isException, forms, listing } of relative) {
                if (isException)
                    blocked &&= !fitsExactly(forms, file, skip, end);
                else
                    blocked ||= fits(forms, file, skip, end) || (end === file.size && listing !== null && fits(listing, file, skip));
            }
            if (blocked)
                return true;
        }
        return false;
    };
    const all = rules.some((r) => r.pattern === null);
    const compared = fixed.reduce((sum, { base }) => sum + 3 + base.length, 0);
    const matches = (given) => {
        if (all)
            return true;
        const file = typeof given === "string" ? readPath(given) : given;
        const folded = file.folded[0].map((n) => n.text);
        spend(file.budget, compared); // each rule compares its base name by name
        return fixed.some(({ base, forms }) => startsWith(folded, base)
            && fits(forms, file, base.length))
            || bases.some((base) => startsWith(folded, base) && isBlocked(file, base.length));
    };
    return { unclear: rules.some((r) => r.unclear), matches };
}

module.exports = { MAX_PATH, compileList, foldedNames, linkReader, linksIn, newBudget, parseRule, placesOf, readPath, startsWith, withReal };
