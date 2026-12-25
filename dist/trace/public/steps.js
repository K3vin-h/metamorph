"use strict";
// The step list, the findings and the inspector.
(() => {
    const page = globalThis.tracePage;
    const { now, byId, el, button, badge, note, count, plural, items, clock, marks, focus, say, settle, load,
        failure, same, requests, retries, KINDS, blocks, isUnknown, renderBlock, renderChip, blockView,
        sizeLine, loadContext } = page;
    const TYPES = { prompt: "Prompt", notice: "Notice", reply: "Reply", tool: "Tool", skill: "Skill",
        subagent: "Subagent", error: "✖ Error", denial: "⊘ Denial", summary: "Summary" };
    // Titles of these steps read "Tool · argument".
    const CALLS = new Set(["tool", "skill", "subagent", "error", "denial"]);
    const FIRST_CARDS = 3;
    const narrow = matchMedia("(max-width: 899px)");

    const list = byId("steps");
    const view = byId("view");
    let slow;

    function content(title, item) {
        const box = el("div", "content", el("h3", "", title, " ", badge(item.label), ...marks(item)));
        if (item.truncated)
            box.append(note(`Showing first ${count(item.text.length)} of ${count(item.length)} characters.`));
        box.append(el("pre", "", item.text));
        return box;
    }

    function stepView() {
        if (now.step instanceof Error)
            return [failure("this step", now.step)];
        if (!now.step)
            return [note("Loading step…")];
        const nodes = [el("p", "", now.step.title, now.step.label && badge(now.step.label))];
        if (now.step.skillTag)
            nodes.push(note(`Skill tag: ${now.step.skillTag}`));
        if (now.step.linkTo !== null) {
            const jump = button("jump", `Go to the call that caused this (step ${now.step.linkTo + 1})`);
            jump.addEventListener("click", () => {
                focus(list);
                select(now.step.linkTo);
            });
            nodes.push(el("p", "", jump));
        }
        for (const p of now.step.paths)
            nodes.push(el("p", "path", p.path, badge(p.label)));
        const text = ["reply", "prompt", "notice"].includes(now.step.type) ? "Text"
            : now.step.type === "summary" ? "Summary" : null;
        const slash = now.step.type === "skill" && !now.step.input;
        if (now.step.input)
            nodes.push(content(text ?? "Input", now.step.input));
        if (now.step.result)
            nodes.push(content(text ?? (slash ? "Skill text" : "Result"), now.step.result));
        return nodes;
    }

    // Call before a box is drawn again; what it returns puts focus back on the same button, or else on the box.
    function keepFocus(box) {
        const held = document.activeElement;
        if (!box.contains(held))
            return () => {};
        // "Show N more" is one button whatever N is.
        const name = (b) => b.dataset.id ?? (b.className === "more" ? "more" : b.textContent);
        const twins = () => [".entry", ".jump", ".more"].flatMap((c) => [...box.querySelectorAll(c)])
            .filter((b) => name(b) === name(held));
        const nth = twins().indexOf(held);
        return () => focus(twins()[nth] ?? box);
    }

    function stepHeading() {
        const type = now.steps[now.selected].type;
        return `Step ${now.selected + 1} of ${count(now.steps.length)} · ${TYPES[type] ?? type}`;
    }

    // keep: the same thing drawn again with newer data, so the reader's place is kept.
    function renderInspector(keep = false) {
        const top = view.scrollTop;
        const { mode, kind, part, item } = now.shown;
        const at = `step ${now.selected + 1}`;
        let heading;
        let nodes;
        if (mode === "step") {
            heading = stepHeading();
            nodes = stepView();
        }
        else if (mode === "block") {
            let n = now.stale || isUnknown() ? null : now.context.parts.filter((p) => p.kind === kind).length;
            // No items, but missing messages could belong here: a count of zero would overclaim.
            if (n === 0 && now.context.blocks.find((b) => b.kind === kind)?.charsLabel === "unknown")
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
        const refocus = keepFocus(view);
        byId("shown").textContent = heading;
        byId("size").replaceChildren(...sizeLine());
        byId("back").hidden = mode === "step";
        byId("used").hidden = !(mode === "block" && kind === "skills");
        view.replaceChildren(...nodes);
        view.scrollTop = keep ? top : 0;
        refocus();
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
        delete retries.entry;
        now.shown = next;
        blocks.forEach(renderBlock);
        renderInspector();
    }

    // The title too: it can have become withheld since the list was drawn.
    function setItem(view, item) {
        view.item = item;
        if (!(item instanceof Error))
            view.part = { ...view.part, title: item.title };
    }

    function openItem(part) {
        const next = { mode: "item", kind: now.shown.kind, part, item: null };
        show(next);
        focus(byId("back"));
        loadItem(next);
    }

    // Fetches the open item, the first time or again.
    function loadItem(open) {
        load("entry", `/api/entries/${open.part.id}`, (item) => {
            if (now.shown !== open)
                return;
            settle("entry", item, () => loadItem(open));
            if (open.item && same(open.item, item))
                return;
            setItem(open, item);
            renderInspector(true);
        });
    }

    function back() {
        const { mode, kind, part } = now.shown;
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

    function mark(n) {
        list.children[now.selected]?.setAttribute("aria-selected", "false");
        now.selected = n;
        const option = list.children[n];
        option.setAttribute("aria-selected", "true");
        list.setAttribute("aria-activedescendant", option.id);
        if (n === now.steps.length - 1)
            now.unread = 0;
        renderNewest();
        return option;
    }

    function renderNewest() {
        byId("newest").hidden = now.unread === 0;
        byId("newest").textContent = `${plural(now.unread, "new step")}: go to the latest`;
        // Said once, not on every new step.
        say("fresh", now.unread === 0 ? "" : "New steps have arrived.");
    }

    async function select(n) {
        const next = Math.max(0, Math.min(now.steps.length - 1, n));
        keepVisible(mark(next));
        now.step = null;
        now.stale = true;
        delete retries.step;
        delete retries.context;
        show({ mode: "step" });
        // Fast answers replace the chip directly; only a slow one dims it, so arrowing doesn't flash.
        clearTimeout(slow);
        slow = setTimeout(() => now.stale && renderChip(), 150);
        await Promise.all([loadDetail(false), loadContext(false)]);
    }

    // keep: the step already shown, fetched again, so the reader's place is kept.
    function loadDetail(keep) {
        return load("step", `/api/steps/${now.selected}`, (data) => {
            settle("step", data, () => loadDetail(true));
            if (keep && same(now.step, data))
                return;
            now.step = data;
            if (now.shown.mode === "step")
                renderInspector(keep);
        });
    }

    function stepButton(n) {
        const jump = button("jump", `Step ${n + 1}`);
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
        const announce = (text) => {
            title.textContent = text;
            say("improve-status", text);
        };
        settle("findings", data, loadFindings);
        if (data instanceof Error) {
            if (now.found === `error: ${data.message}`)
                return;
            now.found = `error: ${data.message}`;
            announce("What to improve: could not load");
            const alert = failure("suggestions", data);
            alert.removeAttribute("role");
            const refocus = keepFocus(body);
            body.replaceChildren(alert);
            refocus();
            return;
        }
        const text = JSON.stringify(data);
        if (text === now.found)
            return;
        now.found = text;
        const refocus = keepFocus(body);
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
            more.hidden = now.allCards;
            rest.forEach((card) => { card.hidden = !now.allCards; });
            more.addEventListener("click", () => {
                rest.forEach((card) => { card.hidden = false; });
                more.hidden = true;
                now.allCards = true;
                // The button is gone, so focus goes to what it revealed.
                rest[0].setAttribute("tabindex", "-1");
                rest[0].focus();
            });
            nodes.push(more);
        }
        body.replaceChildren(...nodes, ...notChecked.map(note));
        refocus();
    }

    const loadFindings = () => load("findings", "/api/findings", renderFindings);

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

    // With facts only there are no step details to ask for, and the arrow keys scroll the list.
    list.addEventListener("click", (event) => {
        if (now.factsOnly)
            return;
        const item = event.target.closest("[role=option]");
        if (!item)
            return;
        select(Number(item.id.slice(5)));
        reveal();
    });
    list.addEventListener("keydown", (event) => {
        if (now.factsOnly)
            return;
        if (event.key === "Enter") {
            event.preventDefault();
            show({ mode: "step" });
            reveal();
            return;
        }
        const target = { ArrowUp: now.selected - 1, ArrowDown: now.selected + 1, PageUp: now.selected - 10,
            PageDown: now.selected + 10, Home: 0, End: now.steps.length - 1 }[event.key];
        if (target === undefined || event.altKey || event.ctrlKey || event.metaKey)
            return;
        event.preventDefault();
        select(target);
    });

    Object.assign(page, { narrow, list, view, reveal, show, openItem, loadItem, back, stepHeading, renderInspector,
        mark, renderNewest, select, loadDetail, loadFindings, row });
})();
