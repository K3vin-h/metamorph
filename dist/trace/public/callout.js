"use strict";
// One number and one sentence for the selected block, then what that block can list.
(() => {
    const page = globalThis.tracePage;
    const { el, button, note, count, plural, stateWords } = page;
    // The word beside the number. CONTEXT and RESULT have it in their sentence already.
    const UNITS = { goal: "step", skills: "skill", tools: "call", files: "file", errors: "error" };
    // What one mark of a block counts.
    const MARKED = { goal: "steps", context: "tokens", skills: "skills", tools: "calls", files: "files",
        errors: "errors", result: "results" };
    const MAX_FILES = 100;
    const MAX_REPORT = 4000;

    const rows = (value) => Array.isArray(value) ? value.filter((x) => x && typeof x === "object") : [];
    const words = (value, max) => globalThis.metamorphChip.text(value, max);
    // A report keeps its lines.
    const paragraphs = (value) => typeof value === "string"
        ? value.slice(0, MAX_REPORT).split("\n").map((line) => words(line, MAX_REPORT) ?? "").join("\n").trim() : "";

    function report(agent) {
        const text = paragraphs(agent.report);
        if (!text)
            return note("No report.");
        const body = el("div", "ov-report", note("reported by the agent"), el("p", "", text));
        body.hidden = true;
        const toggle = button("ov-toggle", "Show report");
        toggle.setAttribute("aria-expanded", "false");
        toggle.addEventListener("click", () => {
            body.hidden = !body.hidden;
            toggle.setAttribute("aria-expanded", String(!body.hidden));
            toggle.textContent = body.hidden ? "Show report" : "Hide report";
        });
        return el("div", "", toggle, body);
    }

    function fileList(agent) {
        const files = rows(agent.files);
        const list = el("ul", "ov-list", ...files.slice(0, MAX_FILES).map((f) => el("li", "ov-file",
            el("span", "ov-path", words(f.path, 300) ?? "unknown"), " ",
            el("span", "muted", `${words(f.action) ?? "unknown"}, ${words(f.label) ?? "unknown"}`))));
        return [note("Files changed by shell commands are partly guessed, so some can be missing."), list,
            files.length > MAX_FILES && note(`${count(files.length - MAX_FILES)} more not listed.`)];
    }

    // main's RESULT: a line per subagent.
    function subagentLines(overview) {
        const chip = globalThis.metamorphChip;
        const lines = chip.agentsOf(overview).filter((a) => a.id !== "main").map((a) => {
            const access = chip.accessOf(a);
            const name = el("h4", "ov-name", chip.labelOf(a));
            if (access !== "open")
                return el("li", "ov-line", name, note(stateWords({ access })));
            const warnings = chip.warningsOf(overview, a);
            const facts = [stateWords({ access, status: words(a.status) ?? "unknown" }),
                plural(rows(a.files).length, "file"), plural(rows(a.commits).length, "commit"),
                plural(warnings, "warning")];
            return el("li", "ov-line", name, el("p", "", words(a.goal, 200) ?? "Goal unknown"),
                el("p", warnings ? "ov-warn" : "muted", facts.join(" · ")), report(a));
        });
        return lines.length ? el("ul", "ov-list", ...lines) : note("No subagents.");
    }

    function drawCallout(overview, scene, id) {
        const block = scene.blocks.find((b) => b.id === id);
        const agent = globalThis.metamorphChip.agentsOf(overview).find((a) => a.id === scene.id);
        const head = [el("h3", "ov-block-name", block.name), note(scene.label)];
        if (scene.note)
            return [...head, el("p", "ov-number", "unknown"), el("p", "ov-sentence", scene.note)];
        const extra = id === "files" ? fileList(agent)
            : id !== "result" ? [] : agent.id === "main" ? [subagentLines(overview)] : [report(agent)];
        return [...head,
            el("p", "ov-number", block.number === null ? "unknown" : count(block.number), " ",
                block.number !== null && UNITS[id] && el("span", "ov-unit", block.number === 1 ? UNITS[id] : `${UNITS[id]}s`)),
            el("p", "ov-sentence", block.sentence),
            block.perMark > 1 && note(`Each mark in this block stands for ${count(block.perMark)} ${MARKED[id]}.`),
            ...extra].filter(Boolean);
    }

    Object.assign(page, { drawCallout });
})();
