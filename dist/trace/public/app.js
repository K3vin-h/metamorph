"use strict";
// Loaded last: holds one snapshot and what is open in it, follows the session and starts the page.
(() => {
    const page = globalThis.tracePage;
    const { token, SAYS, byId, el, press, say, tell, ask, drop, motion } = page;
    const flameApi = globalThis.metamorphFlame, words = globalThis.metamorphWords;
    const { WEB } = globalThis.metamorphLayout;
    const PING_MS = 2000;
    const WAIT_MS = 150; // how long a click waits for its steps before the page shows what it has
    const TRIES = 2; // answers that don't fit together; after that the next ping goes on
    const START = { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 };

    let state = START;
    let held = null; // { overview, flame } of one revision
    let traces = {}; // of the same revision, by agent
    let drawn = null; // the state on the screen
    let clicks = 0; // a later click or rebuild makes an earlier one give up
    let isFirst = true; // the blocks light up once per load
    let answered = null; // the revision the server had when it refused, so it isn't asked again for the same one
    let refreshing = null;
    let following = null; // what the last ping asked of the first session
    let reason = null; // why it isn't followed, as the last ping said

    // ---- drawing ----

    // The agent whose steps this state shows, or null.
    function needOf(s) {
        if (s.view === "steps" || s.step)
            return s.agent || "main";
        return s.view === "timeline" ? (s.part ? s.part.slice(0, s.part.lastIndexOf("@")) : null) : s.view === "agents" ? s.agent : null;
    }
    // Whether something on the screen comes from those steps. An agent's own page needs them only for what comes next.
    const showsSteps = (s) => s.view === "steps" || (s.part !== "" && (s.view === "timeline" || s.part === "Tools"));
    // The flame's box for a measure, made once for each snapshot: a click asks for it twice. Drawing only reads it.
    const boxes = new WeakMap();
    function boxOf({ flame, overview }, measure) {
        if (!boxes.has(flame))
            boxes.set(flame, {});
        return boxes.get(flame)[measure] ??= flameApi.totalsOf(flame, overview, measure, { width: WEB.w });
    }
    // Everything words.js and the views need. Boxes and lines are made from one snapshot only.
    const dataOf = (s, facts, trace) => ({ ...facts, trace: trace || null, most: page.MOST,
        box: s.view === "flame" ? boxOf(facts, s.measure) : null,
        line: s.view === "timeline" ? page.lineOf(facts.flame, facts.overview) : null });

    const nav = byId("nav"), mark = el("span", "mark");
    const views = Object.entries({ ...SAYS.views, compare: SAYS.compare }).map(([view, label]) => {
        const node = press("", `view ${view}`, () => page.go({ view, agent: view === "agents" ? null : state.agent, part: "", step: 0, only: "", at: 0 }), label);
        node.dataset.view = view;
        return node;
    });
    const compareTab = views[views.length - 1];
    compareTab.hidden = true; // until a ping says that there is a second session
    nav.append(...views, mark);
    function underline() {
        for (const node of nav.querySelectorAll("button")) {
            if (node.dataset.view !== state.view)
                node.removeAttribute("aria-current");
            else {
                node.setAttribute("aria-current", "page");
                mark.style.transform = `translateX(${node.offsetLeft}px) scaleX(${node.offsetWidth / 100})`;
            }
        }
    }

    // Notices stay behind one small "i" that is there only when there are any.
    const why = byId("why"), notes = byId("notes");
    function openNotes(isOpen) {
        notes.hidden = !isOpen;
        why.setAttribute("aria-expanded", String(isOpen));
    }
    why.onclick = () => openNotes(notes.hidden);
    why.onblur = () => openNotes(false);
    function drawHeader() {
        const said = held ? words.info(held.overview) : [];
        byId("status").textContent = held ? words.status(held.overview) : "";
        why.hidden = !said.length;
        notes.replaceChildren(...said.map((text) => el("li", "", text)));
        if (!said.length)
            openNotes(false);
        underline();
    }

    // The focus stays on the same thing, or goes to what was left, what is open now, or the first of its kind.
    function keepFocus(key, isQuiet) {
        const main = byId("main"), isStaying = (node) => main.contains(node) && !node.closest("[inert]");
        if (!key || isStaying(document.activeElement))
            return;
        const kindOf = (node) => node.dataset.key.split(" ")[0];
        const kind = key.split(" ")[0], nodes = [...main.querySelectorAll("[data-key]")].filter(isStaying);
        const alike = nodes.filter((n) => kindOf(n) === kind);
        const left = before && (before.part.replace("files/", "file ") || before.agent); // a file page's row is "file N"
        const node = nodes.find((n) => n.dataset.key === key) || alike.find((n) => n.dataset.key === `${kind} ${left}`) || nodes.find((n) => n.dataset.key === left)
            || alike.find((n) => n.getAttribute("aria-current") === "true" || n.getAttribute("aria-expanded") === "true") || alike[0]
            || nodes.find((n) => n.dataset.key === `row ${left}`) || nodes.find((n) => kindOf(n) === "row") || nodes[0];
        node?.focus({ preventScroll: true });
        if (node && !isQuiet && motion.isByKey() && byId("info").contains(node))
            node.scrollIntoView({ block: "nearest" }); // such as in the long list of agents
    }

    let before = null; // the state on the screen before this one
    function draw({ isQuiet = false, isByKey = false } = {}) {
        const { view } = state, main = byId("main"), active = document.activeElement;
        const key = active && main.contains(active) ? active.dataset.key : null;
        before = drawn;
        drawn = state;
        const isEntry = !before || before.view !== view || (view === "steps" && before.agent !== state.agent);
        const isSlim = view === "steps" || view === "compare";
        const isWide = view === "timeline" || isSlim;
        drawHeader();
        main.classList.toggle("wide", isWide);
        main.classList.toggle("slim", isSlim);
        page.hideChip(isWide);
        page.hideTimeline(view !== "timeline");
        page.hideSteps(view !== "steps");
        page.hideCompare(view !== "compare");
        const how = { isEntry, isQuiet, isFirst, reason };
        isFirst = false;
        const run = { timeline: page.drawTimeline, steps: page.drawSteps, compare: page.drawCompare }[view] || page.drawChip;
        const paint = () => run(dataOf(state, held, traces[needOf(state)]), state, how);
        if (isQuiet || isByKey)
            motion.still(paint);
        else
            paint();
        keepFocus(key, isQuiet);
    }

    function hideAll() {
        for (const hide of [page.hideChip, page.hideTimeline, page.hideSteps, page.hideCompare])
            hide(true);
    }

    // Nothing may stay on show: no fact, no held answer, no word for screen readers.
    function refuse(sentence) {
        held = drawn = null;
        traces = {};
        state = { ...START, view: state.view, measure: state.measure };
        drop("overview", "flame", "trace", "next");
        page.clearOther(); // nothing of a second session stays either
        tell("gone", "");
        hideAll();
        byId("main").classList.remove("wide", "slim");
        byId("info").replaceChildren(el("p", "sub", sentence));
        drawHeader();
        say(sentence);
    }

    // ---- the server ----

    // One agent's steps. "newer": the session went on, so everything is asked for again. undefined: nobody wants them now.
    async function traceAt(slot, id, revision) {
        for (let i = 0; i < TRIES; i++) {
            const trace = await ask(slot, `/api/agents/${id}/trace`);
            if (!trace)
                return undefined;
            if (trace.agent !== id)
                return null;
            if (trace.revision >= revision)
                return trace.revision === revision ? trace : "newer";
        }
        return null;
    }
    async function loadTrace(id) {
        try {
            const revision = held.overview.revision, trace = await traceAt("trace", id, revision);
            if (trace === "newer")
                return await refresh();
            // Only what is wanted now counts.
            if (!trace || !held || held.overview.revision !== revision || needOf(state) !== id)
                return;
            traces[id] = trace;
            if (drawn === state && showsSteps(state))
                draw({ isQuiet: true });
        }
        catch (err) {
            failed(err);
        }
    }
    function failed(err) {
        if (err.status === 403 || err.status === 409)
            refuse(err.message);
        else if (err.status === 401) // the command was started again; the line above the page says so
            refuse("");
        else if (!(err.status >= 0))
            throw err;
        else if (!held && err.status) // the line above the page says the rest
            byId("info").replaceChildren(el("p", "sub", SAYS.trouble));
    }

    // Overview and flame of one revision, or null.
    async function pair() {
        for (let i = 0; i < TRIES; i++) {
            const [overview, flame] = await Promise.all([ask("overview", "/api/overview"), ask("flame", "/api/flame")]);
            if (!overview || !flame)
                return null;
            if (overview.revision === flame.revision)
                return held && overview.revision < held.overview.revision ? null : { overview, flame };
        }
        return null;
    }

    // The steps as far as the flame knows them: enough to find an open step again when its trace wasn't there yet.
    function outline(flame, id) {
        const found = new Map();
        for (const s of (flame.agents.find((a) => a.id === id) || {}).segments || []) {
            if (s.n !== null && !found.has(s.n))
                found.set(s.n, { n: s.n, start: s.start, type: s.doing, tool: s.tool, command: null });
        }
        return { agent: id, steps: [...found.values()] };
    }
    // What was open, under its new numbers.
    function carried(fresh, trace) {
        if (!held)
            return { state, isGone: false };
        const id = needOf(state), to = trace && trace.agent;
        const isWhole = !id || !trace || Boolean(traces[id]);
        const result = words.carry(state, { ...held, trace: id && (isWhole ? traces[id] : outline(held.flame, id)) },
            { ...fresh, trace: to && !isWhole ? outline(fresh.flame, to) : trace });
        const next = result.state;
        return isThere(next, fresh) ? result : { state: { ...next, part: "", at: 0 }, isGone: true };
    }
    // Whether the view can still find the block, box or line that is open.
    function isThere(s, facts) {
        if (!s.part)
            return true;
        const file = s.view === "agents" && s.agent === null ? words.sharedPart(facts.overview, s.part) : null;
        if (file !== null)
            return file === s.part;
        const { box, line } = dataOf(s, facts, null);
        if (box)
            return Boolean(flameApi.findBox(box, s.part));
        if (line)
            return Boolean(flameApi.barOf(line, needOf({ ...s, step: 0 }), Number(s.part.slice(s.part.lastIndexOf("@") + 1))));
        return s.agent !== null || page.blocksAt(facts, s.part) !== null;
    }

    // Shows a newer snapshot. What was open stays open, and nothing moves but the blocks with new steps.
    function install(fresh, trace) {
        const { state: next, isGone } = carried(fresh, trace);
        const steps = new Map((held ? held.overview.agents : []).map((a) => [a.id, a.steps]));
        const grown = fresh.overview.agents.filter((a) => steps.has(a.id) && a.steps > steps.get(a.id)).map((a) => a.id);
        const isNew = !held;
        held = fresh;
        traces = trace ? { [trace.agent]: trace } : {};
        state = next;
        answered = null;
        clicks++;
        if (isGone)
            tell("gone", words.GONE);
        draw({ isQuiet: !isNew });
        if (isGone)
            say(words.GONE);
        page.brighten(grown);
    }

    // Steps the server doesn't have ("none"), or can't give now (null). A refusal or a lost connection goes on.
    function missing(err) {
        if (err.status !== 404 && err.status !== 500)
            throw err;
        return err.status === 404 ? "none" : null;
    }

    async function load(revision) {
        try {
            for (let i = 0; i < TRIES; i++) {
                const before = held, fresh = await pair();
                if (!fresh)
                    return;
                await motion.zoomed();
                // A click may change what is wanted while the steps are on their way, or while a zoom ends.
                const wanted = () => needOf(carried(fresh, null).state);
                let trace = null, asked = null;
                for (let k = 0; k < TRIES && wanted() && wanted() !== asked && trace !== undefined && trace !== "newer"; k++) {
                    asked = wanted();
                    trace = await traceAt("next", asked, fresh.overview.revision).catch(missing);
                    await motion.zoomed();
                }
                if (trace === undefined || held !== before)
                    return; // what was held was taken away meanwhile
                if (trace === "newer")
                    continue;
                const id = wanted(), isAnswer = id === asked && trace !== null;
                // An open step is gone only when an answer says so. Else everything stays until the next ping.
                if (state.step && id && !isAnswer)
                    return;
                install(fresh, isAnswer && trace !== "none" ? trace : null);
                return;
            }
        }
        catch (err) {
            failed(err);
            if (err.status === 403 || err.status === 409)
                answered = revision;
        }
    }
    // One at a time: whoever asks meanwhile gets the same answer.
    function refresh(revision = null) {
        refreshing ??= load(revision).finally(() => { refreshing = null; });
        return refreshing;
    }

    const redraw = () => {
        if (held && state.view === "compare")
            draw({ isQuiet: true });
    };
    // The nav has Compare only while the ping has a second session.
    function offerCompare(isOffered) {
        if (compareTab.hidden === !isOffered)
            return;
        compareTab.hidden = !isOffered;
        nav.classList.toggle("five", isOffered);
        if (!isOffered && state.view === "compare")
            page.go({ view: "agents", agent: null, part: "", step: 0, at: 0 });
        underline();
    }
    // What a ping asks of the first session. One at a time: a second request for the same steps would cut the first short.
    function followFirst(ping) {
        tell("following", ping.reason ? SAYS.lost(ping.reason) : "");
        if (reason !== ping.reason) {
            reason = ping.reason;
            redraw();
        }
        following ??= (async () => {
            if (ping.revision !== (held ? held.overview.revision : answered))
                await refresh(ping.revision);
            else if (held && needOf(state) && !traces[needOf(state)])
                await loadTrace(needOf(state));
        })().catch(failed).finally(() => { following = null; });
        return following;
    }

    let isBeating = false;
    async function beat() {
        // A rebuild can hold up the answer; a second ping would cut the first one short.
        if (isBeating)
            return;
        isBeating = true;
        let ping;
        try {
            ping = await ask("ping", "/api/ping");
        }
        catch (err) {
            failed(err);
        }
        finally {
            isBeating = false;
        }
        if (!ping)
            return;
        offerCompare(Boolean(ping.other));
        // Side by side: a slow answer for one session holds up neither the next ping nor the other session.
        await Promise.all([followFirst(ping), page.followOther(ping.other, { hasFirst: Boolean(held), redraw, refuse }).catch(failed)]);
    }

    // ---- what a person does ----

    // The one way to another state. A new one wins at once.
    page.go = async (change) => {
        const next = { ...state, ...change };
        tell("gone", "");
        if (!held) {
            state = { ...START, view: next.view, measure: next.measure };
            return underline();
        }
        if (next.view !== "steps")
            next.step = 0;
        if (next.view === "flame")
            settleFlame(next);
        state = next;
        const mine = ++clicks, id = needOf(state), isByKey = motion.isByKey();
        if (id && !traces[id]) {
            const loading = loadTrace(id);
            if (showsSteps(state))
                await Promise.race([loading, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
            if (mine !== clicks || !held)
                return;
        }
        draw({ isByKey });
    };
    // A box chooses its agent for the other views too; without one, the agent that was open stays. A box that the other measure doesn't have gives way to its owner.
    function settleFlame(next) {
        const { box: root } = dataOf(next, held, null);
        while (next.part && !flameApi.findBox(root, next.part))
            next.part = next.part.slice(0, Math.max(0, next.part.lastIndexOf("/")));
        if (next.part === root.key)
            next.part = "";
        const box = next.part && flameApi.findBox(root, next.part);
        next.agent = box && box.kind !== "small" && !box.key.startsWith("all") ? box.agents[0] : state.agent;
    }

    const isTyping = (node) => Boolean(node) && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName));
    addEventListener("keydown", (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey)
            return;
        if (event.key === "Escape") {
            if (!notes.hidden)
                openNotes(false);
            else
                byId("info").querySelector("button.back")?.click();
        }
        else if (event.key === "t" && !event.shiftKey && !isTyping(event.target) && state.view === "flame" && held)
            page.go({ measure: state.measure === "time" ? "tokens" : "time", at: 0 });
    });

    let resized = 0, width = innerWidth;
    addEventListener("resize", () => {
        if (width === innerWidth)
            return; // the address bar of a phone came or went
        width = innerWidth;
        underline();
        clearTimeout(resized);
        resized = setTimeout(() => {
            if (held && (state.view === "timeline" || state.view === "steps"))
                draw({ isQuiet: true });
        }, 120);
    });

    hideAll(); // until the first answer
    underline();
    if (token) {
        refresh();
        setInterval(beat, PING_MS);
    }
    else
        tell("connection", SAYS.needsUrl);
})();
