"use strict";
// Loaded first: talking to the server, and the small helpers every file uses.
(() => {
    // What the files of the page share.
    const page = globalThis.tracePage = {};
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    history.replaceState(null, "", location.pathname);
    // A full URL pasted into this tab only changes the fragment.
    addEventListener("hashchange", () => location.reload());

    // Above any rebuild that is followed. A server that is gone refuses at once, so this is only for a stuck one.
    const ANSWER_MS = 15000;

    // The page's own words: its controls, and the few that words.js doesn't have.
    const SAYS = {
        views: { agents: "Agents", flame: "Flame graph", timeline: "Timeline", steps: "Steps" },
        play: "Play", stop: "Stop", all: "All", failed: "Failed", time: "Time", tokens: "Tokens",
        thinking: "thinking", using: "using tools", wrong: "failed",
        session: "Whole session", none: "no work", unknown: "unknown",
        openAgent: "Click a block to open that agent.", openBlock: "Click a block to see its details.",
        point: "Point at a line to see what it was. Click it for the steps.",
        tree: "Agents and who started them", pick: "Agent", graph: "When each agent worked",
        inside: (label, owner) => `${label} in ${owner}`,
        open: (name) => `Open ${name}`,
        from: (n) => `start, ${n}`, to: (n) => `end, ${n}`,
        grew: (from, to) => `Context at each request, from ${from} to ${to} tokens`,
        needsUrl: "Open the full URL printed in the terminal: this link's access token is missing or wrong.",
        restarted: "Disconnected. Open the new URL printed in the terminal.",
        silent: "Disconnected. Trying again.", trouble: "The session can't be shown right now. Trying again.",
        lost: (reason, retrying) => `Not following: ${reason}. ${retrying ? "Trying again" : "Run the command again to update"}.`,
    };

    const byId = (id) => document.getElementById(id);

    function fill(node, kids) {
        node.append(...kids.filter((kid) => kid !== null && kid !== undefined && kid !== false && kid !== ""));
        return node;
    }
    function el(tag, className, ...kids) {
        const node = document.createElement(tag);
        if (className)
            node.className = className;
        return fill(node, kids);
    }
    function svg(tag, attrs, ...kids) {
        const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [name, value] of Object.entries(attrs))
            node.setAttribute(name, value);
        return fill(node, kids);
    }
    // `key` says which thing this is, so the focus finds it again after a new drawing.
    function press(className, key, run, ...kids) {
        const node = el("button", className, ...kids);
        node.type = "button";
        node.dataset.key = key;
        node.onclick = run;
        return node;
    }
    // Places a node, in pixels unless another unit is given.
    function put(node, sizes, unit = "px") {
        for (const [name, value] of Object.entries(sizes))
            node.style[name] = `${value}${unit}`;
        return node;
    }
    // A live region speaks on each write, so the same words are written once.
    function say(text) {
        if (byId("say").textContent !== text)
            byId("say").textContent = text;
    }

    // One line above the page: the connection first, then what is gone, then why nothing is followed.
    const lines = { connection: "", gone: "", following: "" };
    function tell(kind, text) {
        lines[kind] = text;
        const node = byId("tell"), shown = lines.connection || lines.gone || lines.following;
        node.hidden = !shown;
        if (node.textContent !== shown)
            node.textContent = shown;
    }

    const requests = {};
    let wasIn = false; // Once an answer came, a refused token means that the server was started again.

    // One request per slot: a new one aborts the old. Returns undefined when superseded.
    async function ask(slot, path) {
        requests[slot]?.abort();
        const control = requests[slot] = new AbortController();
        const timer = setTimeout(() => control.abort(), ANSWER_MS);
        let res, body;
        try {
            res = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal: control.signal });
            // A body that never ends is no answer either, so the time limit covers it.
            body = await res.json();
        }
        catch {
            if (requests[slot] !== control)
                return undefined;
            tell("connection", SAYS.silent);
            throw Object.assign(new Error(SAYS.silent), { status: 0 });
        }
        finally {
            clearTimeout(timer);
        }
        if (requests[slot] !== control)
            return undefined;
        tell("connection", res.status !== 401 ? "" : wasIn ? SAYS.restarted : SAYS.needsUrl);
        if (!body.success)
            throw Object.assign(new Error(body.error), { status: res.status });
        wasIn = true;
        return body.data;
    }
    // Late answers of these requests are thrown away.
    function drop(...slots) {
        for (const slot of slots) {
            requests[slot]?.abort();
            requests[slot] = null;
        }
    }

    Object.assign(page, { token, SAYS, byId, el, svg, press, put, say, tell, ask, drop });
})();
