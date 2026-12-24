"use strict";
// Loaded first: talking to the server, and the small helpers every file uses.
(() => {
    // What the files of the page share. `now` holds the variables that more than one of them writes.
    const page = globalThis.tracePage = {};
    const now = {
        steps: [],
        selected: -1,
        step: null, // Detail of the selected step, or an Error.
        context: null, // Last context received; `stale` while a newer one loads.
        stale: true,
        shown: { mode: "step" }, // What the inspector holds: a step, a block or an item.
        unread: 0, // Steps that arrived while an earlier one was selected.
        found: null, // The findings on the page, as text, to tell whether new ones differ.
        allCards: false,
    };
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    history.replaceState(null, "", location.pathname);
    // A full URL pasted into this tab only changes the fragment.
    addEventListener("hashchange", () => location.reload());

    // Above any rebuild that is followed. A server that is gone refuses at once, so this is only for a stuck one.
    const ANSWER_MS = 15000;
    const MAX_WAIT = 15; // Pings between two tries of a failing request: 30 seconds.
    const NEEDS_URL = "Open the full URL printed in the terminal: this link's access token is missing or wrong.";

    const byId = (id) => document.getElementById(id);
    const banner = byId("disconnected");
    const requests = {};
    const retries = {}; // By slot: a request that failed, and in how many pings it is sent again.

    function el(tag, className, ...children) {
        const node = document.createElement(tag);
        if (className)
            node.className = className;
        for (const child of children) {
            if (child !== null && child !== undefined && child !== false)
                node.append(typeof child === "object" ? child : String(child));
        }
        return node;
    }
    function button(className, ...children) {
        const node = el("button", className, ...children);
        node.type = "button";
        return node;
    }
    const badge = (label) => el("span", `label ${label}`, label);
    const note = (text) => el("p", "muted", text);
    const count = (n) => Number(n).toLocaleString("en-US");
    const plural = (n, word, many = `${word}s`) => `${count(n)} ${n === 1 ? word : many}`;
    const items = (n) => plural(n, "item");
    const one = (n) => n.toFixed(1).replace(/\.0$/, "");
    // From 999,950 the thousands would round to "1000k".
    const short = (n) => n < 1000 ? String(n) : n < 999950 ? `${one(n / 1000)}k` : `${one(n / 1000000)}M`;
    const clock = (time) => time && !Number.isNaN(Date.parse(time))
        ? new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "--:--";
    const marks = (item) => ["redacted", "withheld"].filter((m) => item[m]).map((m) => el("span", "mark", m));
    const focus = (node) => node.focus({ preventScroll: true });
    // A live region speaks on each write, so the same words are written once.
    const say = (id, text) => {
        const node = byId(id);
        if (node.textContent !== text)
            node.textContent = text;
    };

    // After each load: a failed one is sent again, after twice as many pings each time. Not found stays so.
    function settle(slot, data, run) {
        if (!(data instanceof Error) || data.status === 404) {
            delete retries[slot];
            return;
        }
        const wait = Math.min(MAX_WAIT, (retries[slot]?.wait ?? 0.5) * 2);
        retries[slot] = { wait, left: wait, run };
    }

    // One request per slot: a new one aborts the old. Returns undefined when superseded.
    async function api(slot, path, timeout) {
        requests[slot]?.abort();
        const control = new AbortController();
        requests[slot] = control;
        const timer = timeout && setTimeout(() => control.abort(), timeout);
        let res;
        let body;
        try {
            res = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal: control.signal });
            // A body that never ends is no answer either, so the time limit covers it.
            body = await res.json().catch((err) => {
                if (control.signal.aborted)
                    throw err;
                return { error: `HTTP ${res.status}` };
            });
        }
        catch (err) {
            if (requests[slot] !== control)
                return undefined;
            banner.hidden = false;
            throw new Error("no answer from the server", { cause: err });
        }
        finally {
            clearTimeout(timer);
        }
        if (requests[slot] !== control)
            return undefined;
        // A restarted server has a new token, so this page can never work again.
        // On first load nothing was connected yet: the address is simply incomplete.
        if (res.status === 401 && slot === "trace")
            throw Object.assign(new Error(NEEDS_URL), { denied: true });
        if (res.status === 401)
            banner.textContent = "Disconnected. Open the new URL printed in the terminal.";
        banner.hidden = res.status !== 401;
        if (!body.success)
            throw Object.assign(new Error(body.error), { status: res.status });
        return body.data;
    }

    // Hands the data or the Error to `done`; says nothing when superseded.
    async function load(slot, path, done) {
        try {
            const data = await api(slot, path, ANSWER_MS);
            if (data !== undefined)
                done(data);
        }
        catch (err) {
            done(err);
        }
    }

    function failure(what, err) {
        const node = el("p", "alert", `Could not load ${what}: ${err.message}`);
        node.setAttribute("role", "alert");
        return node;
    }

    // Whether this is already on the page, so nothing needs drawing. An error that stays is not said twice.
    const same = (a, b) => a instanceof Error || b instanceof Error ? a?.message === b?.message
        : JSON.stringify(a) === JSON.stringify(b);

    Object.assign(page, { now, token, ANSWER_MS, NEEDS_URL, byId, requests, retries, el, button, badge, note,
        count, plural, items, short, clock, marks, focus, say, settle, api, load, failure, same });
})();
