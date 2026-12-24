"use strict";
// The context chip and the views of a step's context.
(() => {
    const page = globalThis.tracePage;
    const { now, byId, el, button, badge, note, count, plural, items, short, marks, settle, load, failure,
        same } = page;
    const KINDS = { instructions: "Instructions", memory: "Memory", hooks: "Hooks", conversation: "Conversation",
        skills: "Skills", results: "Tool results", files: "Files", tools: "Tools / MCP", system: "System",
        unknown: "Unknown" };
    const BASIS = {
        before: "What the agent saw when it chose this step.",
        next: "What the agent saw next, after this step.",
    };
    // Explained in words by the legend under the chip.
    const MARKS = { "●": "used", "◐": "loaded", "○": "used earlier, not in context now", "?": "used, context unknown" };
    const BLOCK_SKILLS = 3;

    const blocks = [...document.querySelectorAll(".block")];

    const missingText = (n) => n === null ? "messages not in the log: unknown"
        : `${plural(n, "message")} not in the log`;
    const tokens = (block, none) => !block.complete || block.tokens === null ? none
        : `~${short(block.tokens)} ${block.tokens === 1 ? "token" : "tokens"}`;
    const isUnknown = () => !now.context || now.context.basis === "unknown";
    // Nothing in the block, and nothing unknown that could belong to it.
    const isEmpty = (block) => block.count === 0 && block.charsLabel !== "unknown";

    function skillMark(s) {
        if (!s.used)
            return "◐";
        return s.current || s.loaded === "yes" ? "●" : s.loaded === "no" ? "○" : "?";
    }

    // Counts lead; then the used skills (current first), then those only loaded.
    function skillLines() {
        const skills = now.context.skills;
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
        if (now.shown.kind === kind)
            node.setAttribute("aria-current", "true");
        else
            node.removeAttribute("aria-current");
        // With no request link the skill list is still known.
        const skills = kind === "skills" && now.context?.skills?.length ? skillLines() : null;
        if (isUnknown()) {
            node.replaceChildren(name("unknown"), ...(skills ? [skills.counts, ...skills.names]
                : [line("–", "tokens"), line(now.context ? "unknown" : "loading")]));
            return;
        }
        const block = now.context.blocks.find((b) => b.kind === kind);
        const total = now.context.blocks.reduce((sum, b) => sum + b.chars, 0);
        const missing = kind === "unknown" && now.context.unresolved !== 0;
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
            lines.push(line(missingText(now.context.unresolved)));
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
        const loading = now.stale && now.context ? " · loading" : "";
        byId("chip-title").textContent = `In the agent's context at step ${now.selected + 1}${loading}`;
        die.className = now.stale ? "die loading" : "die";
        die.setAttribute("aria-busy", String(now.stale));
        byId("basis").textContent = !now.context ? "Loading context…"
            : now.context.basis === "unknown" ? now.context.reason : BASIS[now.context.basis];
        byId("totals").textContent = isUnknown() || now.context.totalTokens === null ? "Input tokens: unknown"
            : `${count(now.context.totalTokens)} input tokens (logged) · window limit unknown`;
        blocks.forEach(renderBlock);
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
    const skillList = () => el("ul", "", ...[...now.context.skills].sort((a, b) => rank(a) - rank(b)).map(skillRow));

    function blockView(kind) {
        if (now.stale)
            return [note("Loading context…")];
        if (isUnknown()) {
            const why = el("p", "", now.context?.reason ?? "unknown: the context could not be loaded");
            return kind === "skills" && now.context?.skills?.length ? [why, skillList()] : [why];
        }
        const nodes = [];
        if (kind === "unknown" && now.context.unresolved !== 0)
            nodes.push(el("p", "", missingText(now.context.unresolved)));
        if (kind === "skills") {
            nodes.push(now.context.skills.length ? skillList() : note("No skills listed at this step."),
                el("h3", "", "Items"));
        }
        const rows = now.context.parts.filter((p) => p.kind === kind).map((part) => {
            const size = part.placeholder ? "no size"
                : part.chars === null ? "size unknown" : plural(part.chars, "character");
            const open = button("entry", el("span", "", part.title), el("span", "muted", size),
                badge(part.label), ...marks(part));
            open.dataset.id = part.id;
            open.addEventListener("click", () => page.openItem(part));
            return el("li", "", open);
        });
        nodes.push(rows.length ? el("ul", "", ...rows) : note("No items in this block."));
        return nodes;
    }

    // Exact characters and both labels, shown under the heading of an open block.
    function sizeLine() {
        const block = now.shown.mode === "block" && !now.stale && !isUnknown()
            && now.context.blocks.find((b) => b.kind === now.shown.kind);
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

    function loadContext(keep) {
        return load("context", `/api/steps/${now.selected}/context`, (data) => {
            settle("context", data, () => loadContext(true));
            const failed = data instanceof Error;
            const next = failed ? { basis: "unknown", reason: `unknown: ${data.message}`, unresolved: null } : data;
            if (keep && !now.stale && same(now.context, next))
                return;
            now.context = next;
            now.stale = false;
            renderChip();
            if (failed)
                byId("basis").replaceChildren(failure("the context", data));
            if (now.shown.mode === "block")
                page.renderInspector(keep);
        });
    }

    Object.assign(page, { KINDS, blocks, isUnknown, renderBlock, renderChip, blockView, sizeLine, loadContext });
})();
