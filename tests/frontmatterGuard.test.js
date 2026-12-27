"use strict";
// A write may improve an agent or skill, never what it is allowed to do.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { frontmatterRefusal } = require("../dist/frontmatterGuard.js");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { rollbackFile } = require("../dist/rollback/rollback.js");
const improver = require("../dist/improve/improver.js");
const { DEFAULTS } = require("../dist/config.js");
const { rmTemp, setupAgent, seedV1, mkPluginRoot } = require("./_setup.js");

const NEVER = /metamorph never changes what an agent or skill is allowed to do/;
const fm = (...lines) => `---\n${lines.join("\n")}\n---\nbody\n`;
const BASE = fm("name: a", "description: d", "tools: Read, Grep");

const refused = (before, after) => assert.match(String(frontmatterRefusal(before, after)), NEVER, JSON.stringify([before, after]));
const allowed = (before, after) => assert.equal(frontmatterRefusal(before, after), null, JSON.stringify([before, after]));

test("adding, removing or changing a key that grants or limits power is refused", () => {
    for (const key of ["tools", "Tools", "allowed-tools", "disallowedTools", "disallowed-tools", "permissionMode", "PERMISSIONMODE",
        "mcpServers", "hooks", "model", "skills", "memory", "isolation", "background", "maxTurns", "initialPrompt", "omitClaudeMd",
        "context", "agent", "shell", "paths", "disable-model-invocation", "user-invocable", "a-key-from-next-year"]) {
        const plain = fm("name: a", "description: d");
        const with1 = fm("name: a", "description: d", `${key}: one`);
        const with2 = fm("name: a", "description: d", `${key}: two`);
        refused(plain, with1);
        refused(with1, plain);
        refused(with1, with2);
        refused("", with1);
    }
});

test("no YAML spelling gets such a key in or out", () => {
    const plain = fm("name: a", "description: d");
    for (const lines of [
        ['"tools": Bash'], ["'permissionMode': bypassPermissions"], ["? tools", ": Bash"], ["tools : Bash"],
        ["{tools: Bash}"], ["tools: [Read,", "  Bash]"], ["tools:", "- Bash"], ["tools:", "  - Bash"],
        ["hooks:", "  Stop:", "    - hooks: []"], ["tools: Read", "tools: Bash"], ["x: 1", "<<: {tools: Bash}"],
        ["\ttools: Bash"], ["tools: |", "  Bash"],
    ]) {
        refused(plain, fm("name: a", "description: d", ...lines));
        refused("", fm("name: a", "description: d", ...lines));
    }
    for (const after of [
        plain.replace(/\n/g, "\r"), `\uFEFF${fm("name: a", "tools: Bash")}`, `\n${fm("tools: Bash")}`,
        `--- \ntools: Bash\n---\nbody\n`, `---\nhooks: {}\n`, `---\n---\n---\nhooks: x\n---\nbody\n`,
        fm("name: a", "description: d") .replace("body", "---\nhooks: x\n---"),
    ]) {
        refused(plain, after);
        refused("", after);
    }
    // the same with CRLF on both sides
    refused(BASE.replace(/\n/g, "\r\n"), BASE.replace("Grep", "Bash").replace(/\n/g, "\r\n"));
});

test("a free key cannot be used to hide or unhide a locked one", () => {
    // a quote left open swallows the lines below it
    refused(BASE, fm("name: a", 'description: "d', "tools: Read, Grep", 'e"'));
    refused(BASE, fm("name: a", "description:", '  "d', "tools: Read, Grep", '"'));
    refused(BASE, fm("name: a", "description: [d,", "tools: Read, Grep", "]"));
    // a broken block is ignored whole, so its limits are too
    refused(BASE, BASE.replace("description: d", "description: use when: always"));
    refused(BASE, BASE.replace("description: d", 'description: "d" e'));
    refused(BASE, BASE.replace("description: d", "description: @d"));
    for (const value of ['"d\\q"', "]d", "}d", "|+-\n  d", "|0\n  d", "|\n    d\n  e", "|\n     \n  d", "d\n  # c\n  e",
        "d\n# c\n  e", "|\n  d\n# c\n  e", '"d" # c\n  e', "d\u0001", ">\u00a0", "|\n  d\n \u00a0", ">\n# c\n  d", "- d", "? d", ",d"]) {
        refused(BASE, BASE.replace("description: d", () => `description: ${value}`));
    }
    refused(BASE, BASE.replace("name: a", "# \u0001\nname: a"));
    for (const value of ['"d \\"e\\" \\n"', "'it''s: fine'", ">-\n  d: e\n\n   f", "d\n\n  e"]) {
        allowed(BASE, BASE.replace("description: d", () => `description: ${value}`));
    }
    // an anchor in a free key changes what a locked alias means
    const alias = (v) => fm("name: a", `description: &x ${v}`, "tools: *x");
    refused(alias("Read"), alias("Bash"));
    // a second description makes the block invalid; YAML 1.1 also breaks lines at U+0085
    refused(BASE, BASE.replace("description: d", "description: d\ndescription: e"));
    refused(BASE, BASE.replace("description: d", "description: |\n  d\u0085tools: Bash"));
    // a quote left open further down swallows the description, so changing it changes the hook
    const swallowed = fm("name: a", "hooks:", '  k: "one', 'description: two"');
    refused(swallowed, swallowed.replace("two", "three"));
    // the "tools" line is inside the quoted description; taking the quote away would create the key
    const inside = fm("name: a", 'description: "one', 'tools: two"');
    refused(inside, inside.replace('"one', "one"));
    // Claude Code ends the block at the first "---", wherever it is
    refused(BASE, BASE.replace("description: d", "description: d --- e"));
});

test("description and body can still be changed; a name only in a new file", () => {
    allowed(BASE, BASE.replace("description: d", "description: Reviews code"));
    refused(BASE, BASE.replace("name: a", "name: b"));
    refused(BASE, BASE.replace("name: a\n", ""));
    refused(fm("description: d"), fm("name: b", "description: d"));
    allowed("", fm("name: b", "description: d"));
    refused("", fm("name: b: c", "description: d"));
    allowed(BASE, BASE.replace("description: d", "Description: e"));
    allowed(BASE, BASE.replace("body", "new body\n---\ntools: Bash\n---"));
    allowed(BASE, BASE.replace("description: d", 'description: "Use when: always"'));
    allowed(BASE, BASE.replace("description: d", "description: |\n  Use when: always\n  tools: Bash"));
    allowed(BASE, BASE.replace("description: d", "description: one\n  two"));
    allowed(BASE.replace(/\n/g, "\r\n"), BASE.replace("body", "x").replace(/\n/g, "\r\n"));
    // an unchanged frontmatter never matters, however odd
    const odd = fm('"tools": [Read,', " Bash]", "description: a: b");
    allowed(odd, odd.replace("body", "other"));
    allowed(`\uFEFF${BASE}`, `\uFEFF${BASE.replace("body", "other")}`);
    // locked keys may sit still in any spelling the split is sure of
    const full = fm("name: a", "description: d", "tools:", "- Read", "hooks:", "  Stop:", '    - matcher: "*"', "      command: |", '        echo "');
    allowed(full, full.replace("description: d", "description: new"));
    allowed("", fm("name: a", "description: d"));
    allowed("", "no frontmatter\n");
});

async function withAgent(content, fn) {
    const agent = setupAgent(content);
    const pluginRoot = mkPluginRoot();
    try {
        await fn(agent, pluginRoot);
    } finally {
        rmTemp(pluginRoot);
        agent.restore();
    }
}

test("the writer refuses the change and leaves the file, also for a new file", async () => {
    await withAgent(BASE, async ({ target }, pluginRoot) => {
        const res = await writeWithBackup(target, BASE.replace("Grep", "Bash"), "r", DEFAULTS, pluginRoot);
        assert.match(res.error, NEVER);
        assert.equal(fs.readFileSync(target, "utf8"), BASE);
        const fresh = path.join(path.dirname(target), "new.md");
        assert.match((await writeWithBackup(fresh, BASE, "r", DEFAULTS, pluginRoot)).error, NEVER);
        assert.ok(!fs.existsSync(fresh));
    });
});

test("review says so too, so nothing refused can be approved", async () => {
    await withAgent(BASE, async ({ target }, pluginRoot) => {
        const id = "run-1-2-a";
        const sha = crypto.createHash("sha256").update(BASE).digest("hex");
        const put = (rel, data) => {
            const file = path.join(pluginRoot, rel);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, JSON.stringify(data));
        };
        put("data/analysis.json", { agents: [{ id: "a", path: "agents/a.md", absPath: target }], skills: [], feedback: [] });
        put(`suggestions/${id}.record.json`, { suggestionId: id, target: "a", targetPath: target, baseHash: sha });
        put(`data/patch-${id}.json`, { suggestionId: id, target: "a", rationale: "r", edits: [{ old: "Read, Grep", new: "Read, Bash" }] });
        const claudeRoot = path.dirname(path.dirname(target));
        await assert.rejects(() => improver.reviewImprovement(pluginRoot, claudeRoot, id), NEVER);
        await assert.rejects(() => improver.approveImprovement(pluginRoot, claudeRoot, id), NEVER);
        assert.equal(fs.readFileSync(target, "utf8"), BASE);
    });
});

test("undo puts the user's own frontmatter back", async () => {
    await withAgent(BASE, async ({ target }, pluginRoot) => {
        const mine = BASE.replace("Grep", "Bash");
        seedV1(pluginRoot, "agents/a.md", target, mine);
        const res = await rollbackFile(pluginRoot, "agents/a.md");
        assert.ok(res.ok, res.error);
        assert.equal(fs.readFileSync(target, "utf8"), mine);
    });
});
