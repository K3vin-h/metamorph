"use strict";
// Loaded last: draws the trace, follows the session and starts the page.
(() => {
    const page = globalThis.tracePage;
    const { now, token, ANSWER_MS, NEEDS_URL, byId, requests, retries, el, plural, focus, say, settle, api,
        failure, blocks, loadContext, narrow, list, view, reveal, show, loadItem, back, stepHeading, mark,
        renderNewest, select, loadDetail, loadFindings, row } = page;
    const PING_MS = 2000;
    let version = 0; // Of the trace on the page; the server's is higher once the log has grown.
    let wanted = 0; // The server's version last asked for.
    let listed = null; // The rows in the list, as text.

    // A button with a small panel: opens on hover or click, stays while hovered, closes with Escape.
    function wirePop(wrap, trigger, panel) {
        let pinned = false;
        const set = (open) => {
            panel.hidden = !open;
            trigger.setAttribute("aria-expanded", String(open));
        };
        const close = () => { pinned = false; set(false); };
        trigger.addEventListener("click", () => { pinned = !pinned; set(pinned); });
        wrap.addEventListener("mouseenter", () => set(true));
        wrap.addEventListener("mouseleave", () => set(pinned));
        wrap.addEventListener("focusout", (event) => {
            if (!wrap.contains(event.relatedTarget))
                close();
        });
        addEventListener("keydown", (event) => event.key === "Escape" && close());
    }

    function header(summary) {
        const c = summary.counts;
        const unknownRows = Object.values(summary.unknownTypes).reduce((a, b) => a + b, 0);
        const bits = [plural(now.steps.length, "step")];
        if (summary.skipped)
            bits.push(`${plural(summary.skipped, "row")} skipped`);
        if (unknownRows)
            bits.push(`${plural(unknownRows, "row")} of unknown type`);
        const title = summary.title ?? summary.sessionId;
        byId("title").textContent = title;
        byId("full-title").textContent = title;
        byId("counts").textContent = bits.join(" · ");
        byId("session").textContent = [
            summary.usedSkills.length ? `Skills used: ${summary.usedSkills.join(", ")}` : "no skill use logged",
            `${plural(summary.fileCount, "file")} opened or edited with file tools`,
            plural(c.error ?? 0, "error"), plural(c.denial ?? 0, "denial")].join(" · ");
    }

    for (const block of blocks) {
        block.addEventListener("click", () => {
            show({ mode: "block", kind: block.dataset.kind });
            reveal();
        });
    }
    // Stacked, the step details come before the chip, in the DOM too so Tab follows.
    let stacked = false;
    const arrange = () => {
        if (narrow.matches === stacked)
            return;
        stacked = narrow.matches;
        // Moving a node drops its focus and scroll position.
        const held = document.activeElement;
        const top = view.scrollTop;
        byId("main").append(...(stacked ? [byId("inspector"), byId("chip")] : [byId("chip"), byId("inspector")]));
        if (held)
            focus(held);
        view.scrollTop = top;
    };
    narrow.addEventListener("change", arrange);
    arrange();
    byId("back").addEventListener("click", back);
    wirePop(byId("pop"), byId("help"), byId("help-panel"));
    wirePop(byId("used"), byId("used-help"), byId("used-tip"));

    // A real session: facts only, so no step details, context or suggestions, and nothing asks for them.
    function drawFacts(data) {
        now.factsOnly = true;
        version = data.version; // of the format; the ping's version says when to ask again
        byId("main").className = "facts";
        for (const id of ["chip", "inspector", "improve", "keys"])
            byId(id).hidden = true;
        byId("title").textContent = data.session.id;
        byId("full-title").textContent = data.session.id;
        byId("session").removeAttribute("title");
        byId("session").textContent = "Facts only: text from the log is not shown.";
        const steps = data.steps;
        byId("counts").textContent = steps === null ? "steps unknown" : plural(steps.length, "step");
        byId("status").textContent = steps === null ? "The log could not be read in full, so its steps are unknown."
            : steps.length === 0 ? "This session has no agent activity yet." : "";
        say("load-status", "");
        byId("main").hidden = !steps?.length;
        now.steps = (steps ?? []).map((s) => ({ ...s,
            title: [s.tool, s.failed && "failed"].filter(Boolean).join(" · ") }));
        const top = list.scrollTop;
        list.removeAttribute("role");
        list.replaceChildren(...now.steps.map((s) => {
            const item = row(s);
            item.removeAttribute("role");
            item.removeAttribute("aria-selected");
            return item;
        }));
        list.scrollTop = top;
        // The overview changes with the log too. The first one is asked for by start().
        if (wanted)
            page.overview?.();
    }

    // Draws a trace: the first one, or a newer one of the same log.
    function draw(data) {
        if (data.factsOnly)
            return drawFacts(data);
        // Everything on the page is fetched again below, so earlier failures start over.
        // The overview is not fetched again here, so a failed one is sent now.
        const overview = retries.overview;
        for (const slot in retries)
            delete retries[slot];
        overview?.run();
        const opening = version === 0;
        const first = now.steps.length === 0;
        const atEnd = now.selected === now.steps.length - 1;
        const added = data.steps.length - now.steps.length;
        const top = list.scrollTop;
        version = data.version;
        now.steps = data.steps;
        header(data.summary);
        // With no request records the chip says so; once is enough.
        byId("status").textContent = now.steps.length === 0 ? "This session has no agent activity yet." : "";
        say("load-status", "");
        if (now.steps.length === 0) {
            // Nothing of the earlier log may stay, and no late answer may bring it back.
            for (const slot of ["step", "context", "entry", "findings"]) {
                requests[slot]?.abort();
                requests[slot] = null;
            }
            byId("main").hidden = true;
            byId("improve").hidden = true;
            list.replaceChildren();
            view.replaceChildren();
            byId("improve-body").replaceChildren();
            byId("improve-status").textContent = "";
            [listed, now.allCards] = [null, false];
            Object.assign(now, { selected: -1, unread: 0, found: null, step: null, context: null, stale: true,
                shown: { mode: "step" } });
            renderNewest();
            return;
        }
        const rows = JSON.stringify([now.steps, data.summary.stepSkills]);
        if (rows !== listed) {
            listed = rows;
            list.replaceChildren(...now.steps.map((s) => row(s, data.summary.stepSkills[s.n])));
            list.scrollTop = top;
        }
        // Not awaited: the trace never waits for suggestions.
        loadFindings();
        if (first) {
            byId("main").hidden = false;
            // Steps that arrive later don't pull focus off a control the user is on.
            // Not with the overview above: the list is then off the screen.
            if (document.body.className !== "ov-on" && (opening || document.activeElement === document.body))
                focus(list);
            select(0);
            return;
        }
        // On the last step and reading nothing else, the page follows the agent.
        if (atEnd && added > 0 && now.shown.mode === "step") {
            select(now.steps.length - 1);
            return;
        }
        now.unread += Math.max(0, added);
        mark(Math.min(now.selected, now.steps.length - 1));
        // The count in the heading grows even when the step itself is unchanged.
        if (now.shown.mode === "step")
            byId("shown").textContent = stepHeading();
        loadDetail(true);
        loadContext(true);
        if (now.shown.mode === "item")
            loadItem(now.shown);
    }

    function renderRunning({ reason, running, retrying }) {
        const lost = reason
            ? `Not following: ${reason}. ${retrying ? "Trying again" : "Run the command again to update"}` : "";
        byId("running").hidden = !reason && !running;
        byId("running").textContent = lost || "Live";
        say("follow-status", lost);
    }

    async function refresh() {
        try {
            const data = await api("trace", "/api/trace", ANSWER_MS);
            // Undefined: a newer request replaced this one.
            if (data)
                draw(data);
        }
        catch (err) {
            // The session may no longer be shown, so nothing of it stays; the overview takes its own away.
            if (err.status === 403 && now.factsOnly) {
                now.steps = [];
                list.replaceChildren();
                byId("main").hidden = true;
                byId("counts").textContent = "";
                page.overview?.();
            }
            const text = `Could not load the latest steps: ${err.message}`;
            byId("status").textContent = text;
            say("load-status", text);
            settle("trace", err, refresh);
        }
    }

    let beating = false;
    async function beat() {
        // A rebuild can hold up the answer; a second ping would cut the first one short.
        if (beating)
            return;
        beating = true;
        try {
            const state = await api("ping", "/api/ping", ANSWER_MS);
            if (!state)
                return;
            renderRunning(state);
            if (state.version !== version && state.version !== wanted) {
                wanted = state.version;
                delete retries.trace;
                await refresh();
            }
            else {
                for (const retry of Object.values(retries)) {
                    if (--retry.left === 0)
                        retry.run();
                }
            }
        }
        catch {
            // The banner says so; the next ping tries again.
        }
        finally {
            beating = false;
        }
    }
    byId("newest").addEventListener("click", () => {
        focus(list);
        select(now.steps.length - 1);
        reveal();
    });

    async function start() {
        const status = byId("status");
        if (!token) {
            status.textContent = NEEDS_URL;
            return;
        }
        try {
            draw(await api("trace", "/api/trace"));
            beat();
            page.overview?.();
            setInterval(beat, PING_MS);
        }
        catch (err) {
            const alert = err.denied ? el("p", "alert", err.message) : failure("the session", err);
            alert.setAttribute("role", "alert");
            status.replaceChildren(alert);
        }
    }

    start();
})();
