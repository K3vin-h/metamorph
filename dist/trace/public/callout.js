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
    const MAX_TEXT = 4000;
    const MAX_WARNINGS = 20;

    const rows = (value) => Array.isArray(value) ? value.filter((x) => x && typeof x === "object") : [];
    const words = (value, max) => globalThis.metamorphChip.text(value, max);
    const ID = 255; // As the chip reads an ID: cut shorter, two agents could be one.
    // A goal or report keeps its lines.
    const paragraphs = (value) => typeof value === "string"
        ? value.slice(0, MAX_TEXT).split("\n").map((line) => words(line, MAX_TEXT) ?? "").join("\n").trim() : "";
    const cutNote = (value, max = MAX_TEXT) => typeof value === "string" && value.length > max
        && note(`Showing first ${count(max)} of ${count(value.length)} characters.`);

    function report(agent) {
        const text = paragraphs(agent.report);
        if (!text)
            return note("No report.");
        const body = el("div", "ov-report", note("reported by the agent"), el("p", "ov-words", text), cutNote(agent.report));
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

    // Claims and conflicts by agent, read once per draw: looked up per agent they cost agents times entries.
    function namedIn(overview) {
        const byAgent = new Map();
        const add = (id, line) => {
            if (!byAgent.has(id))
                byAgent.set(id, []);
            byAgent.get(id).push(line);
        };
        for (const c of rows(overview.claims)) {
            if (c.verdict === "contradicted")
                add(words(c.agentId, ID), `Contradicted claim: ${words(c.kind) ?? "unknown"}`);
        }
        for (const c of rows(overview.conflicts)) {
            const line = `Conflict: ${words(c.path, 300) ?? "unknown"}`;
            for (const id of new Set((Array.isArray(c.agents) ? c.agents : []).map((a) => words(a, ID))))
                add(id, line);
        }
        return byAgent;
    }

    // What counts as a warning of an agent, a line each. The rare kinds first, so that the cut keeps them.
    function warningList(named, agent) {
        const lines = (named.get(agent.id) ?? [])
            .concat(rows(agent.errors).map((e) => `Error: ${words(e.title, 200) ?? "unknown"}`));
        return lines.length > 0 && el("div", "", el("ul", "ov-warnings",
            ...lines.slice(0, MAX_WARNINGS).map((line) => el("li", "ov-warning", line))),
        lines.length > MAX_WARNINGS && note(`${count(lines.length - MAX_WARNINGS)} more not listed.`));
    }

    const counted = (value, word) => Array.isArray(value) ? plural(rows(value).length, word) : `${word}s unknown`;

    // main's RESULT: its own warnings and report, then a line per subagent.
    function subagentLines(overview, named) {
        const chip = globalThis.metamorphChip;
        const lines = chip.agentsOf(overview).filter((a) => a.id !== "main").map((a) => {
            const access = chip.accessOf(a);
            const name = el("h4", "ov-name", chip.labelOf(a));
            if (access !== "open")
                return el("li", "ov-line ov-shut", name, note(stateWords({ access })));
            const warnings = chip.warningsOf(overview, a);
            const facts = [stateWords({ access, status: words(a.status) ?? "unknown" }),
                counted(a.files, "file"), counted(a.commits, "commit"),
                plural(warnings, "warning")];
            return el("li", "ov-line", name, el("p", "ov-words", paragraphs(a.goal) || "Goal unknown"), cutNote(a.goal),
                el("p", warnings ? "ov-warn" : "muted", facts.join(" · ")), warningList(named, a), report(a));
        });
        return lines.length ? el("ul", "ov-list", ...lines) : note("No subagents.");
    }

    function drawCallout(overview, scene, id) {
        const block = scene.blocks.find((b) => b.id === id);
        const agent = globalThis.metamorphChip.agentsOf(overview).find((a) => a.id === scene.id);
        const head = [el("h3", "ov-block-name", block.name), note(scene.label)];
        if (scene.note)
            return [...head, el("p", "ov-number", "unknown"), el("p", "ov-sentence", scene.note)];
        const isMain = agent.id === "main";
        const named = id === "result" && isMain ? namedIn(overview) : null;
        const extra = id === "files" ? fileList(agent)
            : id !== "result" ? [] : !isMain ? [report(agent)]
                : [el("div", "ov-own", el("h4", "ov-name", "main"), warningList(named, agent), report(agent)),
                    subagentLines(overview, named)];
        // The goal word for word; the scene's sentence is cut to fit a chip.
        const goal = id === "goal" ? paragraphs(agent.goal) : "";
        return [...head,
            el("p", "ov-number", block.number === null ? "unknown" : count(block.number), " ",
                block.number !== null && UNITS[id] && el("span", "ov-unit", block.number === 1 ? UNITS[id] : `${UNITS[id]}s`)),
            el("p", goal ? "ov-sentence ov-words" : "ov-sentence", goal || block.sentence),
            goal && cutNote(agent.goal),
            block.perMark > 1 && note(`Each mark in this block stands for ${count(block.perMark)} ${
                id === "result" && isMain ? "subagents" : MARKED[id]}.`),
            id === "result" && isMain && rows(overview.agents).length > 1 && note(
                "The marks in this block are subagents, not check results: a broken one has warnings, a half one is "
                + "not finished or not opened."),
            ...extra].filter(Boolean);
    }

    Object.assign(page, { drawCallout, cutNote });
})();
