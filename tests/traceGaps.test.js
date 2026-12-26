const test = require("node:test");
const assert = require("node:assert");
const f = require("./_traceFixture.js");
const { mkTemp, rmTemp } = require("./_setup.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { present } = require("../dist/trace/privacy.js");
const S = require("../dist/trace/sensitive.js");

async function t(rows, globs = []) {
    const root = mkTemp("g-");
    try { return await buildTrace(f.writeSession(root, rows), { denyGlobs: globs, claudeRoot: root }); }
    finally { rmTemp(root); }
}
// one request carrying `content`, answered by one reply
const req = (content, before = [], options) => {
    const b = f.blob("user", content);
    return [...before, f.shape("shape1", ["sys"], []), b.row, f.request("r", [b.hash], options),
        f.assistant([f.text("ok")], { requestRef: "r" })];
};
const all = (tr, n) => { const c = tr.context(n); return JSON.stringify([c, c.parts.map((p) => tr.entry(p.id))]); };

test("G-raw: a list under a secret key is hidden in step input and chip", async () => {
    const call = [f.toolUse("t", "mcp__x__y", { auth_token: ["hunter2zz"] })];
    const b = f.blob("assistant", call);
    const tr = await t([f.shape("shape1", [], []), f.assistant(call), b.row, f.request("r", [b.hash]),
        f.assistant([f.text("ok")], { requestRef: "r" })]);
    assert.ok(!(JSON.stringify(tr.step(0)) + all(tr, 1)).includes("hunter2zz"));
});
test("G-unsafe: a failed scrub is withheld", () => {
    const out = present({ text: "x", raw: { get a() { throw new Error("x"); } } });
    assert.deepEqual([out.withheld, out.text], [true, S.WITHHELD]);
});
test("G-matched: hook text quoting a denied file is withheld and its block inferred", async () => {
    const note = "private/notes:12: TOPSECRET attached through a hook";
    const tr = await t(req([f.text(note)], [f.attachment({ type: "hook_additional_context", content: [note] })]), ["**/private/**"]);
    assert.ok(!all(tr, 0).includes("TOPSECRET"));
    assert.equal(tr.context(0).blocks.find((b) => b.kind === "hooks").charsLabel, "inferred");
});
for (const [name, att] of [["file", { type: "file", filename: "/w/.env", content: { file: { content: "TOPSECRET value in attached file" } } }],
    ["edited", { type: "edited_text_file", filename: "/w/.env", snippet: "TOPSECRET value in edited file" }]]) {
    test(`G-${name}: an attached denied file is withheld`, async () => {
        const text = att.snippet ?? att.content.file.content;
        const tr = await t(req([f.text(text)], [f.attachment(att)]));
        assert.ok(!all(tr, 0).includes("TOPSECRET"));
    });
}
test("G-header: unexplained text under a denied file header is withheld", async () => {
    const tr = await t(req([f.text("Contents of /w/.env:\n\nTOPSECRET")]));
    assert.ok(!all(tr, 0).includes("TOPSECRET"));
});
test("G-memory: MEMORY.md goes to Memory", async () => {
    const tr = await t(req([f.text("Contents of /w/memory/MEMORY.md:\n\nremember this")]));
    assert.equal(tr.context(0).parts.at(-1).kind, "memory");
});
test("G-labels: empty thinking, unexplained text and unknown call are unknown", async () => {
    const tr = await t(req([{ type: "thinking", thinking: "" }, f.text("nothing explains this"), f.toolResultBlock("zz", "r")]));
    const parts = tr.context(0).parts.slice(1);
    assert.deepEqual(parts.map((p) => p.label), ["unknown", "unknown", "unknown"]);
});
test("G-skillname: a Skill body keeps its full name", async () => {
    const body = "Base directory for this skill: /skills/test\n\nTest body.";
    const b = f.blob("user", [f.toolResultBlock("s", "ok"), f.text(body)]);
    const tr = await t([f.attachment({ type: "skill_listing", names: ["a:test", "b:test"] }),
        f.assistant([f.toolUse("s", "Skill", { skill: "b:test" })]), f.toolResult("s", "ok"),
        f.user([f.text(body)], { isMeta: true, sourceToolUseID: "s" }), b.row, f.request("r", [b.hash]),
        f.assistant([f.text("ok")], { requestRef: "r" })]);
    assert.equal(tr.context(1).skills.find((s) => s.loaded === "yes")?.name, "b:test");
});
test("G-clean: summary title, step paths and skill tag are scrubbed", async () => {
    const secret = `ghp_${"a".repeat(36)}`;
    const tr = await t([f.assistant([f.toolUse("t", "Read", { file_path: `/w/${secret}` })], { attributionSkill: secret }),
        { type: "ai-title", aiTitle: `about ${secret}` }]);
    assert.ok(!JSON.stringify([tr.summary, tr.step(0).paths, tr.step(0).skillTag]).includes(secret));
});
test("G-chiptitle: chip and entry titles are scrubbed", async () => {
    const secret = `ghp_${"a".repeat(36)}`;
    const note = "A hook note long enough to be matched here.";
    const tr = await t(req([f.text(note)], [f.attachment({ type: "hook_success", hookName: `h ${secret}`, content: note })]));
    assert.ok(!all(tr, 0).includes(secret));
});
test("G-sidechain: subagent rows stay out of steps and skill lists", async () => {
    const tr = await t(req([f.text("go")], [
        f.user("inner prompt", { isSidechain: true, promptSource: "sdk" }),
        { ...f.attachment({ type: "skill_listing", names: ["inner"] }), isSidechain: true }]));
    assert.deepEqual(tr.steps.map((s) => s.type), ["reply"]);
    assert.deepEqual(tr.context(0).skills, []);
});
test("G-sidemain: a subagent's request is not the next main request", async () => {
    const b = f.blob("user", [f.text("go")]);
    const tr = await t([f.prompt("go"), b.row, f.request("sub", [b.hash], { querySource: "agent" }),
        f.assistant([f.text("inner")], { requestRef: "sub", isSidechain: true })]);
    assert.equal(tr.context(0).reason, "unknown: no later request");
});
test("G-dupid: a reused call id withholds the result", async () => {
    const tr = await t([f.assistant([f.toolUse("d", "Read", { file_path: "/w/.env" })]),
        f.assistant([f.toolUse("d", "Bash", { command: "ls" })]), f.toolResult("d", "TOPSECRET", { isError: true })]);
    assert.ok(!JSON.stringify(tr.steps.map((s) => tr.step(s.n))).includes("TOPSECRET"));
});
test("G-queued: a queued command with no origin is inferred", async () => {
    const tr = await t([f.attachment({ type: "queued_command", prompt: "do more" })]);
    assert.equal(tr.steps[0].label, "inferred");
});
test("G-meta: an origin-less meta row is not a prompt", async () => {
    const tr = await t([f.user("injected note", { isMeta: true })]);
    assert.deepEqual(tr.steps, []);
});
test("G-unlinked: a reply with no requestRef shows no request", async () => {
    const b = f.blob("user", [f.text("go")]);
    const tr = await t([b.row, f.request("r", [b.hash]), f.assistant([f.text("a")], { requestRef: "r" }), f.assistant([f.text("b")])]);
    assert.equal(tr.context(1).reason, "unknown: this step isn't linked to a request");
});
test("G-hash: canonical hash is pinned, keys sorted at every depth, cache_control dropped", () => {
    const crypto = require("crypto");
    const { buildRequests } = require("../dist/trace/requests.js");
    const want = crypto.createHash("sha256")
        .update('{"content":[{"text":"caf\u00e9","type":"text"}],"role":"user"}').digest("hex");
    const { entries } = buildRequests([f.user([{ type: "text", text: "caf\u00e9", cache_control: { type: "ephemeral" } }]),
        f.request("r", [want])]);
    assert.ok(entries.has(want));
});
test("G-chains: keep refers to the previous request of the same querySource", () => {
    const { buildRequests } = require("../dist/trace/requests.js");
    const { byId } = buildRequests([f.request("a", ["1"]), f.request("t", ["2"], { querySource: "title" }),
        f.request("b", ["3"], { keep: 1 })]);
    assert.deepEqual(byId.get("b").expand().hashes, ["1", "3"]);
});
test("G-run8: eight interleaved result rows resolve", () => {
    const { buildRequests, hashMessage } = require("../dist/trace/requests.js");
    const blocks = Array.from({ length: 8 }, (_, i) => f.toolResultBlock(`i${i}`, "x"));
    const hash = hashMessage("user", blocks);
    assert.ok(buildRequests([...blocks.map((b) => f.user([b])), f.request("r", [hash])]).entries.has(hash));
});
test("G-logged-wins: a logged body is not downgraded by a re-attached copy", () => {
    const { skillStates } = require("../dist/trace/skills.js");
    const [s] = skillStates({ listed: new Set(["p"]), steps: [{ n: 0 }], n: 0, failed: new Set(), complete: true,
        parts: [{ skill: "p", label: "logged" }, { skill: "p", label: "inferred" }] });
    assert.equal(s.loadedLabel, "logged");
});
test("G-current-name: current only on the tagged step; inferred name stays inferred", () => {
    const { skillStates } = require("../dist/trace/skills.js");
    const steps = [{ n: 0, skillTag: "p" }, { n: 1, skill: "folder" }];
    const out = skillStates({ listed: new Set(), steps, n: 1, failed: new Set(), parts: [], complete: false });
    assert.deepEqual(out.map((s) => [s.name, s.current, s.nameLabel, s.loadedLabel]),
        [["folder", false, "inferred", "unknown"], ["p", false, "logged", "unknown"]]);
});
test("G-filename: a filename input naming a denied file is denied", () => {
    assert.ok(S.deniedInCall("mcp__x__read", { filename: ".env" }, "/w", { denyGlobs: [], claudeRoot: "/c" }));
});
test("G-shells: every shell tool is parsed as a shell", () => {
    for (const name of ["Monitor", "PowerShell", "shell_command"])
        assert.ok(S.deniedInCall(name, { command: "cat .env" }, "/w", { denyGlobs: [], claudeRoot: "/c" }), name);
});
test("G-headers: set-cookie, x-auth-token and proxy-authorization are scrubbed", () => {
    for (const h of ["Set-Cookie: sid=hunter2zz; Path=/", "X-Auth-Token: hunter2zz", "Proxy-Authorization: Basic hunter2zz"])
        assert.ok(!S.scrubStrict(h).includes("hunter2zz"), h);
});
test("G-toomany: input too large to inspect fails closed", () => {
    const p = { denyGlobs: [], claudeRoot: "/c" };
    const words = Array.from({ length: 50001 }, (_, i) => `w${i}`);
    assert.ok(S.deniedInCall("Bash", { command: words.join(" ") }, "/w", p));
    assert.ok(S.deniedInCall("mcp__x__y", { a: words }, "/w", p));
});
test("G-shared: trace keeps the shared scrubber's rules", () => {
    const { scrubSecrets } = require("../dist/security.js");
    const key = "AKIA" + "ABCDEFGHIJKLMNOP";
    assert.notEqual(scrubSecrets(`see ${key} here`), `see ${key} here`);
    assert.ok(!S.scrubStrict(`see ${key} here`).includes(key));
});
test("G-shellblob: shell-mode output of a denied file that exists only in a stored blob is withheld", async () => {
    const tr = await t(req([f.text("<bash-input>cat .env</bash-input>"), f.text("<bash-stdout>TOPSECRET</bash-stdout>")]));
    assert.ok(!all(tr, 0).includes("TOPSECRET"));
});

test("a value on the line after its label is absent from the built page", async () => {
    const secrets = ["Gazelle-1963", "Walrus-2874", "Heron-3785"];
    const call = ["t", "u"].map((id) => f.toolUse(id, "Read", { file_path: "/w/notes.txt" }));
    const b = f.blob("assistant", call);
    const tr = await t([...req([f.text(`password:\n${secrets[0]}`)]), f.assistant(call, { requestRef: "r" }), b.row,
        f.toolResult("t", [f.text(`     1→password:\n     2→${secrets[1]}`)]),
        f.toolResult("u", [f.text("<password>"), f.text(`${secrets[2]}\n</password>`)])]);
    const page = JSON.stringify([tr.steps?.map?.((s, n) => tr.step(s.n ?? n)), all(tr, 0)]);
    for (const secret of secrets)
        assert.ok(!page.includes(secret), secret);
});
