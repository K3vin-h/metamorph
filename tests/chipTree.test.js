"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { treeOf, MAX_DEPTH } = require("../dist/chip/agentTree.js");

const overview = require("./fixtures/overview.json");

const agent = (id, parentId = "main", more = {}) =>
    ({ id, parentId, access: "open", type: null, description: id, status: "finished", errors: [], ...more });
const tree = (...agents) => treeOf({ agents: [agent("main", null), ...agents], conflicts: [], claims: [] });
// ids, groups as [label, ids], children after a colon
const shape = (nodes) => nodes.map((n) => {
    if (n.kind === "group")
        return [n.label, shape(n.children)];
    return n.children.length ? { [n.id]: shape(n.children) } : n.id;
});

test("main comes first, the order of the overview is kept", () => {
    const [main, lost, ...rest] = treeOf(overview);
    assert.deepStrictEqual([main.id, main.label, rest.length], ["main", "main", 0]);
    assert.deepStrictEqual(shape(main.children), [
        "a9999999999999999", "aaaaaaaaaaaaaaaaa", { a1111111111111111: ["a3333333333333333"] },
        "a2222222222222222", "a5555555555555555", "a6666666666666666", "abbbbbbbbbbbbbbbb", "a4444444444444444",
        "a7777777777777777",
    ]);
    assert.deepStrictEqual(shape([lost]), [["Started by: unknown", ["a8888888888888888"]]]);
});

test("a node holds what the views show, closed rows included", () => {
    const [main, lost] = treeOf(overview);
    const closed = main.children.at(-1);
    assert.deepStrictEqual(closed, { kind: "agent", id: "a7777777777777777", label: "a7777777777777777",
        status: "unknown", access: "excluded", warnings: 0, children: [] });
    assert.strictEqual(lost.children[0].access, "denied");
    const fixer = main.children.find((n) => n.id === "a2222222222222222");
    assert.deepStrictEqual([fixer.label, fixer.status, fixer.warnings], ["Fix the limiter tests", "finished", 4]);
    assert.deepStrictEqual(Object.keys(lost), ["kind", "label", "count", "warnings", "children"]);
});

test("three or more open siblings of one type make a group", () => {
    const t = (id, type, more) => agent(id, "main", { type, ...more });
    const [main] = tree(t("a", "Explore"), t("b", "other"), t("c", "Explore", { errors: [{}, {}] }), t("d", "other"),
        t("e", "Explore", { errors: [{}] }), t("f", "Explore", { access: "excluded" }));
    assert.deepStrictEqual(shape(main.children), [["Explore", ["a", "c", "e"]], "b", "d", "f"]);
    const [group] = main.children;
    assert.deepStrictEqual([group.count, group.warnings], [3, 3]);
});

test("a group counts the warnings of everything it hides", () => {
    const t = (id) => agent(id, "main", { type: "Explore" });
    const [main, lost] = tree(t("a"), t("b"), t("c"),
        agent("d", "a", { errors: [{}, {}] }), agent("e", "d", { errors: [{}] }),
        agent("x", "gone"), agent("y", "x", { errors: [{}] }));
    const [group] = main.children;
    assert.deepStrictEqual([group.warnings, group.children[0].warnings, main.warnings], [3, 0, 0]);
    assert.strictEqual(lost.warnings, 1);
});

test("agents without a type are never grouped", () => {
    const [main] = tree(agent("a"), agent("b"), agent("c"));
    assert.deepStrictEqual(shape(main.children), ["a", "b", "c"]);
});

test("unknown and missing parents stand under Started by: unknown", () => {
    const [main, lost] = tree(agent("a", null, { errors: [{}] }), agent("b", "gone"), agent("c", "b"));
    assert.deepStrictEqual(main.children, []);
    assert.deepStrictEqual(shape([lost]), [["Started by: unknown", ["a", { b: ["c"] }]]]);
    assert.deepStrictEqual([lost.count, lost.warnings], [2, 1]);
    assert.strictEqual(treeOf({ agents: [agent("main", null)] }).length, 1);
});

test("a broken parentId neither loops nor loses an agent", () => {
    const nodes = tree(agent("a", "b"), agent("b", "a"), agent("c", "c"), agent("a", "main"),
        agent("main", "a"));
    assert.deepStrictEqual(shape(nodes), ["main", ["Started by: unknown", [{ a: ["b"] }, "c"]]]);
});

test("what is no overview gives an empty tree", () => {
    for (const data of [null, undefined, {}, { agents: "x" }, { agents: [null, 4, { id: 7 }] }])
        assert.deepStrictEqual(treeOf(data), []);
});

test("labels are cleaned", () => {
    const [main] = tree(agent("a", "main", { description: "x\u001b\u202ey", type: "T\u0007" }));
    assert.strictEqual(main.children[0].label, "xy");
    const same = (id) => agent(id, "main", { type: "T\u0007" });
    assert.strictEqual(tree(same("a"), same("b"), same("c"))[0].children[0].label, "T");
});

// Walked without recursion, as the tree must be built.
function walk(nodes) {
    const out = [];
    const stack = nodes.map((node) => ({ node, depth: 0 })).reverse();
    while (stack.length) {
        const { node, depth } = stack.pop();
        out.push({ node, depth });
        for (const child of [...node.children].reverse())
            stack.push({ node: child, depth: depth + 1 });
    }
    return out;
}

test("a chain of 5,000 parents hangs flat under the last allowed node, in its order", () => {
    const chain = Array.from({ length: 5000 }, (_, i) => agent(`n${i}`, i ? `n${i - 1}` : "main"));
    chain[4999].errors = [{}];
    const nodes = tree(...chain);
    const seen = walk(nodes);
    assert.strictEqual(MAX_DEPTH, 50);
    assert.strictEqual(nodes.length, 1, "nothing is lost under an unknown parent");
    assert.strictEqual(seen.length, 5001);
    assert.strictEqual(Math.max(...seen.map((s) => s.depth)), MAX_DEPTH);
    assert.deepStrictEqual(seen.map((s) => s.node.id), ["main", ...chain.map((a) => a.id)]);
    const last = seen[MAX_DEPTH - 1].node;
    assert.strictEqual(last.children.length, 5001 - MAX_DEPTH);
});

test("a circle of 5,000 parents ends, and a group still counts what it hides", () => {
    const circle = Array.from({ length: 5000 }, (_, i) => agent(`c${i}`, `c${(i + 4999) % 5000}`));
    const [main, lost] = tree(...circle);
    assert.strictEqual(main.id, "main");
    assert.strictEqual(walk([lost]).filter((s) => s.node.kind === "agent").length, 5000);
    const deep = Array.from({ length: 200 }, (_, i) => agent(`n${i}`, i ? `n${i - 1}` : "t0", { errors: [{}] }));
    const [root] = tree(...["t0", "t1", "t2"].map((id) => agent(id, "main", { type: "Explore" })), ...deep);
    assert.strictEqual(root.children[0].warnings, 200);
});
