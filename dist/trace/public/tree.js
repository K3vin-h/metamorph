"use strict";
// The agent list of the overview: real buttons in nested lists.
(() => {
    const page = globalThis.tracePage;
    const { el, button, note, count, plural } = page;
    const MAX_ROWS = 500; // in one list: more can't be read, and spread into one call they overflow the stack
    const stateWords = (node) => node.access !== "open" ? globalThis.metamorphChip.NOTES[node.access]
        : node.status === "unknown" ? "status unknown" : node.status;
    const warningWords = (node) => node.warnings === null ? el("span", "ov-warn", "warnings unknown")
        : node.warnings > 0 && el("span", "ov-warn", `! ${plural(node.warnings, "warning")}`);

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
            list.append(...children.slice(0, MAX_ROWS).map(item));
            if (children.length > MAX_ROWS)
                list.append(el("li", "", note(`${count(children.length - MAX_ROWS)} more not listed.`)));
        }
        return { list: top, buttons };
    }

    Object.assign(page, { drawTree, stateWords });
})();
