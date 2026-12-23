"use strict";
(() => {
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    history.replaceState(null, "", location.pathname);
    // A full URL pasted into this tab only changes the fragment.
    addEventListener("hashchange", () => location.reload());

    const KINDS = { instructions: "Instructions", memory: "Memory", hooks: "Hooks", conversation: "Conversation",
        skills: "Skills", results: "Tool results", files: "Files", tools: "Tools / MCP", system: "System",
        unknown: "Unknown" };
    const TYPES = { prompt: "Prompt", notice: "Notice", reply: "Reply", tool: "Tool", skill: "Skill",
        subagent: "Subagent", error: "✖ Error", denial: "⊘ Denial", summary: "Summary" };
    // Titles of these steps read "Tool · argument".
    const CALLS = new Set(["tool", "skill", "subagent", "error", "denial"]);
    const BASIS = {
        before: "What the agent saw when it chose this step.",
        next: "What the agent saw next, after this step.",
    };
    // Explained in words by the legend under the chip.
    const MARKS = { "●": "used", "◐": "loaded", "○": "used earlier, not in context now", "?": "used, context unknown" };
    const BLOCK_SKILLS = 3;
    const FIRST_CARDS = 3;
    const NEEDS_URL = "Open the full URL printed in the terminal: this link's access token is missing or wrong.";
    const narrow = matchMedia("(max-width: 899px)");

    const byId = (id) => document.getElementById(id);
    const list = byId("steps");
    const view = byId("view");
    const banner = byId("disconnected");
    const blocks = [...document.querySelectorAll(".block")];
    const requests = {};
    let steps = [];
    let selected = -1;
    let step = null; // Detail of the selected step, or an Error.
    let context = null; // Last context received; `stale` while a newer one loads.
    let stale = true;
    let shown = { mode: "step" }; // What the inspector holds: a step, a block or an item.
    let slow;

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
    const missingText = (n) => n === null ? "messages not in the log: unknown"
        : `${plural(n, "message")} not in the log`;
    const one = (n) => n.toFixed(1).replace(/\.0$/, "");
    // From 999,950 the thousands would round to "1000k".
    const short = (n) => n < 1000 ? String(n) : n < 999950 ? `${one(n / 1000)}k` : `${one(n / 1000000)}M`;
    const tokens = (block, none) => !block.complete || block.tokens === null ? none
        : `~${short(block.tokens)} ${block.tokens === 1 ? "token" : "tokens"}`;
    const clock = (time) => time && !Number.isNaN(Date.parse(time))
        ? new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "--:--";
    const isUnknown = () => !context || context.basis === "unknown";
    // Nothing in the block, and nothing unknown that could belong to it.
    const isEmpty = (block) => block.count === 0 && block.charsLabel !== "unknown";
    const marks = (item) => ["redacted", "withheld"].filter((m) => item[m]).map((m) => el("span", "mark", m));
    const focus = (node) => node.focus({ preventScroll: true });

    // One request per slot: a new one aborts the old. Returns undefined when superseded.
    async function api(slot, path, timeout) {
        requests[slot]?.abort();
        const control = new AbortController();
        requests[slot] = control;
        const timer = timeout && setTimeout(() => control.abort(), timeout);
        let res;
        try {
            res = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal: control.signal });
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
        const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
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
            throw new Error(body.error);
        return body.data;
    }

    // Hands the data or the Error to `done`; says nothing when superseded.
    async function load(slot, path, done) {
        try {
            const data = await api(slot, path);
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

    function skillMark(s) {
        if (!s.used)
            return "◐";
        return s.current || s.loaded === "yes" ? "●" : s.loaded === "no" ? "○" : "?";
    }

    // Counts lead; then the used skills (current first), then those only loaded.
    function skillLines() {
        const skills = context.skills;
        // One unresolved skill makes the count a guess.
        const loadedKnown = skills.every((s) => s.loaded !== "unknown");
        const used = skills.filter((s) => s.used).sort((a, b) => b.current - a.current);
        const only = skills.filter((s) => !s.used && s.loaded === "yes");
        const available = skills.filter((s) => s.available === "yes").length;
        const counts = skills.length ? [`${used.length} used`, loadedKnown && `${only.length} loaded only`,
            `${count(available)} available`].filter(Boolean).join(" · ") : "no skills listed";
        const active = [...used, ...only];
        const names = active.slice(0, BLOCK_SKILLS).map((s) => {
            const mark = skillMark(s);
            const symbol = el("span", "", mark);
            symbol.setAttribute("aria-hidden", "true");
            const node = el("span", "", symbol, ` ${s.name}`, el("span", "sr", `, ${MARKS[mark]}`));
            node.title = s.name;
            return node;
        });
        if (active.length > BLOCK_SKILLS)
            names.push(el("span", "", `+${active.length - BLOCK_SKILLS} more`));
        return { counts: el("span", "counts", counts), names };
    }

    function renderBlock(node) {
        const kind = node.dataset.kind;
        const name = (label) => el("span", `name ${label}`, KINDS[kind]);
        const line = (text, className = "") => el("span", className, text);
        if (shown.kind === kind)
            node.setAttribute("aria-current", "true");
        else
            node.removeAttribute("aria-current");
        // With no request link the skill list is still known.
        const skills = kind === "skills" && context?.skills?.length ? skillLines() : null;
        if (isUnknown()) {
            node.replaceChildren(name("unknown"), ...(skills ? [skills.counts, ...skills.names]
                : [line("–", "tokens"), line(context ? "unknown" : "loading")]));
            return;
        }
        const block = context.blocks.find((b) => b.kind === kind);
        const total = context.blocks.reduce((sum, b) => sum + b.chars, 0);
        const missing = kind === "unknown" && context.unresolved !== 0;
        const empty = !block || isEmpty(block);
        const lines = [name((!empty && block.charsLabel) || (missing ? "unknown" : "logged"))];
        if (skills)
            lines.push(skills.counts);
        if (!empty) {
            const unnamed = block.charsLabel === "unknown";
            const size = tokens(block, unnamed ? "unknown" : "tokens unknown");
            // The Unknown block's name already says both its label and its size.
            if (kind !== "unknown" || size !== "unknown")
                lines.push(el("span", "tokens", size, size.startsWith("~") && " ",
                    size.startsWith("~") && el("span", "est", "inferred")));
            if (block.count)
                lines.push(line(`${items(block.count)}${unnamed || kind === "unknown" ? "" : ` · ${block.charsLabel}`}`));
        }
        else if (!missing && !skills)
            lines.push(line("empty", "tokens"));
        if (missing)
            lines.push(line(missingText(context.unresolved)));
        if (skills)
            lines.push(...skills.names);
        if (block?.chars && total) {
            const fill = el("span", "fill");
            // A full fill stops below the label, so its line style stays readable.
            fill.style.height = `max(3px, calc((100% - 26px) * ${(block.chars / total).toFixed(3)}))`;
            fill.setAttribute("aria-hidden", "true");
            lines.unshift(fill);
        }
        node.replaceChildren(...lines);
    }

    function renderChip() {
        const die = byId("die");
        byId("chip-title").textContent = `In the agent's context at step ${selected + 1}${stale && context ? " · loading" : ""}`;
        die.className = stale ? "die loading" : "die";
        die.setAttribute("aria-busy", String(stale));
        byId("basis").textContent = !context ? "Loading context…"
            : context.basis === "unknown" ? context.reason : BASIS[context.basis];
        byId("totals").textContent = isUnknown() || context.totalTokens === null ? "Input tokens: unknown"
            : `${count(context.totalTokens)} input tokens (logged) · window limit unknown`;
        blocks.forEach(renderBlock);
    }

    function content(title, item) {
        const box = el("div", "content", el("h3", "", title, " ", badge(item.label), ...marks(item)));
        if (item.truncated)
            box.append(note(`Showing first ${count(item.text.length)} of ${count(item.length)} characters.`));
        box.append(el("pre", "", item.text));
        return box;
    }

    function stepView() {
        if (step instanceof Error)
            return [failure("this step", step)];
        if (!step)
            return [note("Loading step…")];
        const nodes = [el("p", "", step.title, step.label && badge(step.label))];
        if (step.skillTag)
            nodes.push(note(`Skill tag: ${step.skillTag}`));
        if (step.linkTo !== null) {
            const jump = button("", `Go to the call that caused this (step ${step.linkTo + 1})`);
            jump.addEventListener("click", () => {
                focus(list);
                select(step.linkTo);
            });
            nodes.push(el("p", "", jump));
        }
        for (const p of step.paths)
            nodes.push(el("p", "path", p.path, badge(p.label)));
        const text = ["reply", "prompt", "notice"].includes(step.type) ? "Text"
            : step.type === "summary" ? "Summary" : null;
        const slash = step.type === "skill" && !step.input;
        if (step.input)
            nodes.push(content(text ?? "Input", step.input));
        if (step.result)
            nodes.push(content(text ?? (slash ? "Skill text" : "Result"), step.result));
        return nodes;
    }

    function skillRow(s) {
        const state = (word, value, label) => el("span", "state", `${word}: ${value}`, badge(label));
        const gone = !s.used || s.current ? null
            : s.loaded === "no" ? "used earlier, no longer in context"
            : s.loaded === "unknown" ? "used earlier, context unknown" : null;
        return el("li", s.current ? "skill current" : "skill",
            el("b", "", s.name, badge(s.nameLabel)),
            state("available", s.available, s.available === "yes" ? "logged" : "unknown"),
            state("loaded", s.loaded, s.loadedLabel),
            state("used", s.used ? (s.current ? "yes, this step" : "yes") : "no", "logged"),
            gone && el("em", "", gone));
    }
    const rank = (s) => s.used ? 0 : s.loaded === "yes" ? 1 : 2;
    const skillList = () => el("ul", "", ...[...context.skills].sort((a, b) => rank(a) - rank(b)).map(skillRow));

    function blockView(kind) {
        if (stale)
            return [note("Loading context…")];
        if (isUnknown()) {
            const why = el("p", "", context?.reason ?? "unknown: the context could not be loaded");
            return kind === "skills" && context?.skills?.length ? [why, skillList()] : [why];
        }
        const nodes = [];
        if (kind === "unknown" && context.unresolved !== 0)
            nodes.push(el("p", "", missingText(context.unresolved)));
        if (kind === "skills") {
            nodes.push(context.skills.length ? skillList() : note("No skills listed at this step."),
                el("h3", "", "Items"));
        }
        const rows = context.parts.filter((p) => p.kind === kind).map((part) => {
            const size = part.placeholder ? "no size"
                : part.chars === null ? "size unknown" : plural(part.chars, "character");
            const open = button("entry", el("span", "", part.title), el("span", "muted", size),
                badge(part.label), ...marks(part));
            open.dataset.id = part.id;
            open.addEventListener("click", () => openItem(part));
            return el("li", "", open);
        });
        nodes.push(rows.length ? el("ul", "", ...rows) : note("No items in this block."));
        return nodes;
    }

    // Exact characters and both labels, shown under the heading of an open block.
    function sizeLine() {
        const block = shown.mode === "block" && !stale && !isUnknown()
            && context.blocks.find((b) => b.kind === shown.kind);
        if (!block)
            return [];
        if (block.charsLabel === "unknown" && !block.chars)
            return ["characters unknown", badge("unknown")];
        if (block.count === 0)
            return [];
        const known = block.complete && block.tokens !== null;
        return [plural(block.chars, "character"), badge(block.charsLabel), " · ", tokens(block, "tokens unknown"),
            badge(known ? "inferred" : "unknown")];
    }

    function renderInspector() {
        const { mode, kind, part, item } = shown;
        const at = `step ${selected + 1}`;
        let heading;
        let nodes;
        if (mode === "step") {
            const type = steps[selected].type;
            heading = `Step ${selected + 1} of ${count(steps.length)} · ${TYPES[type] ?? type}`;
            nodes = stepView();
        }
        else if (mode === "block") {
            let n = stale || isUnknown() ? null : context.parts.filter((p) => p.kind === kind).length;
            // No items, but missing messages could belong here: a count of zero would overclaim.
            if (n === 0 && context.blocks.find((b) => b.kind === kind)?.charsLabel === "unknown")
                n = null;
            heading = `${KINDS[kind]} at ${at}${n === null ? "" : ` · ${items(n)}`}`;
            nodes = blockView(kind);
        }
        else {
            heading = `${KINDS[kind]} item at ${at}`;
            nodes = !item ? [note("Loading item…")]
                : item instanceof Error ? [failure("the item", item)]
                : [el("p", "", part.title), content("Content", item)];
        }
        const had = view.contains(document.activeElement);
        byId("shown").textContent = heading;
        byId("size").replaceChildren(...sizeLine());
        byId("back").hidden = mode === "step";
        byId("used").hidden = !(mode === "block" && kind === "skills");
        view.replaceChildren(...nodes);
        view.scrollTop = 0;
        if (had)
            focus(view);
    }

    // Under 900px the inspector is below the fold, so a tap or Enter brings it up.
    function reveal() {
        if (!narrow.matches)
            return;
        focus(view);
        byId("inspector").scrollIntoView({ block: "start" });
    }

    function show(next) {
        requests.entry?.abort();
        requests.entry = null;
        shown = next;
        blocks.forEach(renderBlock);
        renderInspector();
    }

    function openItem(part) {
        const next = { mode: "item", kind: shown.kind, part, item: null };
        show(next);
        focus(byId("back"));
        load("entry", `/api/entries/${part.id}`, (data) => {
            next.item = data;
            if (shown === next)
                renderInspector();
        });
    }

    function back() {
        const { mode, kind, part } = shown;
        if (mode === "item") {
            show({ mode: "block", kind });
            ([...view.querySelectorAll(".entry")].find((b) => b.dataset.id === part.id) ?? view).focus();
        }
        else {
            show({ mode: "step" });
            blocks.find((b) => b.dataset.kind === kind).focus();
        }
    }

    // Scrolls the list only, so arrow keys never move the page.
    function keepVisible(option) {
        const own = option.getBoundingClientRect();
        const box = list.getBoundingClientRect();
        if (own.top < box.top)
            list.scrollTop -= box.top - own.top;
        else if (own.bottom > box.bottom)
            list.scrollTop += own.bottom - box.bottom;
    }

    async function select(n) {
        const next = Math.max(0, Math.min(steps.length - 1, n));
        list.children[selected]?.setAttribute("aria-selected", "false");
        selected = next;
        const option = list.children[next];
        option.setAttribute("aria-selected", "true");
        list.setAttribute("aria-activedescendant", option.id);
        keepVisible(option);
        step = null;
        stale = true;
        show({ mode: "step" });
        // Fast answers replace the chip directly; only a slow one dims it, so arrowing doesn't flash.
        clearTimeout(slow);
        slow = setTimeout(() => stale && renderChip(), 150);
        await Promise.all([
            load("step", `/api/steps/${next}`, (data) => {
                step = data;
                if (shown.mode === "step")
                    renderInspector();
            }),
            load("context", `/api/steps/${next}/context`, (data) => {
                const failed = data instanceof Error;
                context = failed ? { basis: "unknown", reason: `unknown: ${data.message}`, unresolved: null } : data;
                stale = false;
                renderChip();
                if (failed)
                    byId("basis").replaceChildren(failure("the context", data));
                if (shown.mode === "block")
                    renderInspector();
            }),
        ]);
    }

    function stepButton(n) {
        const jump = button("", `Step ${n + 1}`);
        jump.addEventListener("click", () => {
            focus(list);
            select(n);
            reveal();
        });
        return jump;
    }

    function findingCard(f) {
        const rows = f.items.map((i) => el("li", "", el("span", "", i.name), " ",
            i.chars !== null && el("span", "muted", plural(i.chars, "character")), " ",
            i.note && el("span", "muted", i.note)));
        return el("li", "finding", el("h3", "", f.title, badge(f.label)), el("p", "", f.fact), el("p", "", f.advice),
            rows.length > 0 && el("ul", "finding-items", ...rows),
            f.more > 0 && note(`+${count(f.more)} more`),
            f.steps.length > 0 && el("p", "finding-steps", ...f.steps.map(stepButton),
                f.moreSteps > 0 && el("span", "muted", `+${count(f.moreSteps)} more`)));
    }

    function renderFindings(data) {
        const title = byId("improve-title");
        const body = byId("improve-body");
        byId("improve").hidden = false;
        // The row sits in a closed list, so its title is announced from outside it.
        const announce = (text) => { title.textContent = byId("improve-status").textContent = text; };
        if (data instanceof Error) {
            announce("What to improve: could not load");
            const alert = failure("suggestions", data);
            alert.removeAttribute("role");
            body.replaceChildren(alert);
            return;
        }
        const { overhead, findings, notChecked } = data;
        announce(findings.length ? `What to improve (${findings.length})` : "What to improve: nothing stood out");
        const nodes = [];
        if (overhead?.items.length) {
            nodes.push(el("h3", "", "Always loaded", badge(overhead.label)));
            if (!overhead.complete)
                nodes.push(note("Shares of the known text only."));
            nodes.push(el("ul", "strip", ...overhead.items.map((i) => el("li", "", `${i.name} `, el("b", "", `${i.percent}%`)))));
        }
        const cards = findings.map(findingCard);
        nodes.push(cards.length ? el("ul", "findings", ...cards) : el("p", "", "Nothing stood out in this session."));
        const rest = cards.slice(FIRST_CARDS);
        if (rest.length) {
            const more = button("more", `Show ${rest.length} more`);
            rest.forEach((card) => { card.hidden = true; });
            more.addEventListener("click", () => {
                rest.forEach((card) => { card.hidden = false; });
                more.hidden = true;
                // The button is gone, so focus goes to what it revealed.
                rest[0].setAttribute("tabindex", "-1");
                rest[0].focus();
            });
            nodes.push(more);
        }
        body.replaceChildren(...nodes, ...notChecked.map(note));
    }

    function header(summary) {
        const c = summary.counts;
        const unknownRows = Object.values(summary.unknownTypes).reduce((a, b) => a + b, 0);
        const bits = [plural(steps.length, "step")];
        if (summary.skipped)
            bits.push(`${plural(summary.skipped, "row")} skipped`);
        if (unknownRows)
            bits.push(`${plural(unknownRows, "row")} of unknown type`);
        const title = summary.title ?? summary.sessionId;
        byId("title").textContent = title;
        byId("full-title").textContent = title;
        byId("counts").textContent = bits.join(" · ");
        byId("running").hidden = !summary.maybeRunning;
        byId("session").textContent = [
            summary.usedSkills.length ? `Skills used: ${summary.usedSkills.join(", ")}` : "no skill use logged",
            `${plural(summary.fileCount, "file")} opened or edited with file tools`,
            plural(c.error ?? 0, "error"), plural(c.denial ?? 0, "denial")].join(" · ");
    }

    function row(s, tag) {
        const parts = CALLS.has(s.type) ? s.title.split(" · ") : [s.title];
        const kind = s.type === "denial" && parts.length > 1 ? `${parts.shift()} ` : null;
        // "Skill · planner" under the type "Skill" says it once.
        if (s.type === "skill" && parts.length > 1 && parts[0] === "Skill")
            parts.shift();
        const tool = parts.length > 1 ? el("span", "tool", parts.shift()) : null;
        const skill = tag ? el("span", "tag", tag) : null;
        const item = el("li", `step t-${s.type}`, el("span", "num", s.n + 1), el("span", "time", clock(s.time)),
            el("span", "type", TYPES[s.type] ?? s.type),
            el("span", "arg", s.label && s.label !== "logged" && badge(s.label), skill, " ", kind, tool, parts.join(" · ")));
        item.id = `step-${s.n}`;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        return item;
    }

    list.addEventListener("click", (event) => {
        const item = event.target.closest("[role=option]");
        if (!item)
            return;
        select(Number(item.id.slice(5)));
        reveal();
    });
    list.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            show({ mode: "step" });
            reveal();
            return;
        }
        const target = { ArrowUp: selected - 1, ArrowDown: selected + 1, PageUp: selected - 10,
            PageDown: selected + 10, Home: 0, End: steps.length - 1 }[event.key];
        if (target === undefined || event.altKey || event.ctrlKey || event.metaKey)
            return;
        event.preventDefault();
        select(target);
    });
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

    async function start() {
        const status = byId("status");
        if (!token) {
            status.textContent = NEEDS_URL;
            return;
        }
        try {
            const data = await api("trace", "/api/trace");
            steps = data.steps;
            header(data.summary);
            setInterval(() => api("ping", "/api/ping", 5000).catch(() => {}), 10000);
            if (steps.length === 0) {
                status.textContent = "This session has no agent activity.";
                return;
            }
            // With no request records the chip says so; once is enough.
            status.textContent = "";
            list.replaceChildren(...steps.map((s) => row(s, data.summary.stepSkills[s.n])));
            byId("main").hidden = false;
            focus(list);
            select(0);
            // Not awaited: the trace never waits for suggestions.
            load("findings", "/api/findings", renderFindings);
        }
        catch (err) {
            const alert = err.denied ? el("p", "alert", err.message) : failure("the session", err);
            alert.setAttribute("role", "alert");
            status.replaceChildren(alert);
        }
    }

    start();
})();
