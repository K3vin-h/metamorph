"use strict";
// The agent list of the overview: real buttons in nested lists.
(() => {
    const page = globalThis.tracePage;
    const { el, button, plural } = page;
    const NOTES = { excluded: "Hidden by you", denied: "Blocked by your permission rules" };

    const stateWords = (node) => node.access !== "open" ? NOTES[node.access]
        : node.status === "unknown" ? "status unknown" : node.status;
    const warningWords = (node) => node.warnings > 0 && el("span", "ov-warn", `! ${plural(node.warnings, "warning")}`);

    // nodes: what treeOf returns. Returns the list and the agent buttons by id.
    function drawTree(nodes, pick) {
        const buttons = new Map();
        function item(node) {
            if (node.kind === "group") {
                const toggle = button("ov-group", el("span", "ov-name", node.label), ` × ${node.count} `, warningWords(node));
                const members = list(node.children, "ov-members");
                members.hidden = true;
                toggle.setAttribute("aria-expanded", "false");
                toggle.addEventListener("click", () => {
                    members.hidden = !members.hidden;
                    toggle.setAttribute("aria-expanded", String(!members.hidden));
                });
                return el("li", "", toggle, members);
            }
            const own = button(`ov-agent ov-is-${node.access}`, el("span", "ov-name", node.label), " ",
                el("span", "ov-state", stateWords(node)), " ", warningWords(node));
            own.addEventListener("click", () => pick(node.id));
            buttons.set(node.id, own);
            return el("li", "", own, node.children.length > 0 && list(node.children, ""));
        }
        const list = (children, className) => el("ul", className, ...children.map(item));
        return { list: list(nodes, "ov-tree"), buttons };
    }

    Object.assign(page, { drawTree, stateWords });
})();
