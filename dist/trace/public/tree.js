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
        const top = el("ul", "ov-tree");
        // The lists still to fill. A loop, so that a long chain of agents can't run out of stack.
        const todo = [[nodes, top]];
        function sublist(children, className) {
            const list = el("ul", className);
            todo.push([children, list]);
            return list;
        }
        function item(node) {
            if (node.kind === "group") {
                const toggle = button("ov-group", el("span", "ov-name", node.label), ` × ${node.count} `, warningWords(node));
                const members = sublist(node.children, "ov-members");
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
            return el("li", "", own, node.children.length > 0 && sublist(node.children, ""));
        }
        while (todo.length) {
            const [children, list] = todo.pop();
            list.append(...children.map(item));
        }
        return { list: top, buttons };
    }

    Object.assign(page, { drawTree, stateWords });
})();
