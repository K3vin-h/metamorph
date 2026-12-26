"use strict";
// Compare: the same facts for two sessions in one table. The second session has its own bookkeeping here.
(() => {
    const page = globalThis.tracePage;
    const { SAYS, byId, el, say, ask, drop, motion } = page;
    const sessions = globalThis.metamorphSessions;

    const box = el("div", "");
    byId("stage").append(box);
    let ping = null; // what the last ping said of the second session
    let held = null; // its overview
    let refused = null; // { revision, sentence }
    let generation = 0; // an answer asked for before a clearing is thrown away
    let isLoading = false;
    let hasFailed = false; // the last try gave neither its overview nor a refusal

    // Its facts, its running request, and what was remembered of a refusal or a failure.
    function clearOther() {
        generation++;
        drop("other");
        held = refused = null;
        isLoading = hasFailed = false;
    }

    async function load(revision, { redraw, refuse }) {
        const mine = generation;
        isLoading = true;
        try {
            const overview = await ask("other", "/api/other/overview");
            if (!overview || mine !== generation)
                return;
            held = overview;
            refused = null;
            hasFailed = false;
            redraw();
        }
        catch (err) {
            if (mine !== generation)
                return;
            if (err.status === 403 || err.status === 409) {
                clearOther();
                refused = { revision, sentence: err.message };
                redraw();
            }
            else if (err.status === 401) // the command was started again, for both sessions
                refuse("");
            else if (!(err.status >= 0))
                throw err;
            else {
                hasFailed = true;
                redraw();
            }
        }
        finally {
            if (mine === generation)
                isLoading = false;
        }
    }

    // Nothing is asked while nothing of the first session is held: its refusal clears this one too.
    async function followOther(next, { hasFirst, ...hooks }) {
        const before = ping?.reason;
        ping = next || null;
        if (!ping)
            return clearOther();
        if (held && ping.reason !== before)
            hooks.redraw();
        if (hasFirst && !isLoading && ping.revision !== (held ? held.revision : refused?.revision))
            await load(ping.revision, hooks);
    }

    const attrs = (node, set) => {
        for (const [name, value] of Object.entries(set))
            node.setAttribute(name, value);
        return node;
    };
    // The roles keep it a table for screen readers where the narrow layout changes how its parts are displayed.
    const cellNode = (tag, role, text, set = {}) => attrs(el(tag, "", text), { role, ...set });
    const rowNode = (...cells) => attrs(el("tr", "", ...cells), { role: "row" });
    const part = (tag, ...rows) => attrs(el(tag, "", ...rows), { role: "rowgroup" });

    function tableNode({ title, heads, groups }) {
        const top = rowNode(cellNode("td", "cell", ""), ...heads.map((head) => cellNode("th", "columnheader", head, { scope: "col" })));
        const bodies = groups.map((group) => part("tbody",
            rowNode(cellNode("th", "rowheader", group.label, { scope: "rowgroup", colspan: 3 })),
            ...group.rows.map((row) => rowNode(cellNode("th", "rowheader", row.label, { scope: "row" }),
                ...row.values.map((value, i) => {
                    const node = cellNode("td", "cell", value);
                    node.className = row.bad[i] ? "bad" : "";
                    return node;
                })))));
        return attrs(el("table", "cmp", part("thead", top), ...bodies), { role: "table", "aria-label": title });
    }

    // What each session says of itself: why it isn't followed, and its notices. They go with that session's facts.
    const stateOf = (overview, reason, n) => !overview ? []
        : [...(reason ? [SAYS.lost(reason)] : []), ...overview.notices].map((text) => `Session ${n}: ${text}`);

    function drawCompare({ overview }, state, { isEntry, isQuiet, reason }) {
        const info = byId("info");
        if (refused) {
            info.replaceChildren(el("p", "sub", refused.sentence));
            box.replaceChildren();
            return say(refused.sentence);
        }
        const data = sessions.compareOf(overview, held);
        // Not there yet is not "unknown".
        const sentence = held ? data.sub : hasFailed ? SAYS.otherTrouble : SAYS.reading;
        info.replaceChildren(el("div", "back"), el("h1", "", data.title), el("p", "sub", sentence));
        // Also after a quiet drawing: the table comes with one. The same words are not written twice.
        say(`${data.title}. ${sentence}`);
        if (!held)
            return box.replaceChildren();
        const table = tableNode(data);
        const said = [...data.notes, ...stateOf(overview, reason, 1), ...stateOf(held, ping?.reason, 2)];
        box.replaceChildren(table, ...said.map((text) => el("p", "note", text)));
        if (!isQuiet && isEntry && !motion.less.matches)
            motion.rise([...table.querySelectorAll("tr")]); // a NodeList has no slice
    }

    function hideCompare(isHidden) {
        box.hidden = isHidden;
        if (isHidden)
            box.replaceChildren();
    }

    Object.assign(page, { followOther, clearOther, drawCompare, hideCompare });
})();
