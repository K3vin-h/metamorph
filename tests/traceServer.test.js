"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const facts = require("../dist/trace/facts.js");
const { startServer } = require("../dist/trace/server.js");
const { followTrace } = require("../dist/trace/live.js");
const demo = require("../dist/chip/demo.json");

const DIST = path.join(__dirname, "..", "dist");
const PUBLIC = path.join(DIST, "trace", "public");
const CHANGED = "Your settings or names changed. The session is being read again.";

const names = { agents: new Set(demo.names.agents), skills: new Set(demo.names.skills) };
const snapshot = () => ({ ...structuredClone(demo.snapshot), names });
const still = (held = snapshot(), refused = null) => ({ snapshot: () => held, check: () => refused,
    poll: () => ({ revision: 1, reason: null, retrying: false }), revision: () => 1 });

function assertSafeHeaders(headers) {
    assert.match(headers["content-security-policy"], /default-src 'none'; script-src 'self';/);
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.equal(headers["cache-control"], "no-store");
    assert.equal(headers["referrer-policy"], "no-referrer");
    assert.equal(headers["cross-origin-resource-policy"], "same-origin");
}

function call(server, url, { host, token = server.token, method = "GET" } = {}) {
    const headers = { Host: host ?? `localhost:${server.port}` };
    if (token !== null)
        headers.Authorization = `Bearer ${token}`;
    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: server.port, path: url, method, headers }, (res) => {
            let body = "";
            res.on("data", (chunk) => { body += chunk; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body,
                json: () => JSON.parse(body) }));
        });
        req.on("error", reject);
        req.end();
    });
}

async function withServer(live, run) {
    const server = await startServer(live, { port: 0 });
    try {
        await run(server);
    }
    finally {
        await server.close();
    }
}

const ROUTES = ["/api/ping", "/api/overview", "/api/flame", "/api/agents/main/trace", "/api/agents/agent-1/trace"];
const FILES = ["/", "/style.css", "/api.js", "/motion.js", "/info.js", "/chip.js", "/timeline.js", "/steps.js", "/compare.js", "/app.js",
    "/chip/flame.js", "/chip/words.js", "/chip/sessions.js", "/chip/layout.js", "/chip/pattern.js"];

test("serves the listed files without a token, the four routes with one, and safe headers on both", () =>
    withServer(still(), async (server) => {
        assert.match(server.url, new RegExp(`^http://127\\.0\\.0\\.1:${server.port}/#token=[0-9a-f]{64}$`));
        for (const url of FILES) {
            const res = await call(server, url, { token: null });
            assert.equal(res.status, 200, url);
            assertSafeHeaders(res.headers);
        }
        const held = demo.snapshot;
        const expected = [held.overview, held.flame, held.traces[0], held.traces[1]];
        for (const [i, url] of ROUTES.slice(1).entries()) {
            const res = await call(server, url);
            assert.deepStrictEqual(res.json(), { success: true, data: expected[i] }, url);
            assert.match(res.headers["content-type"], /^application\/json/);
            assertSafeHeaders(res.headers);
        }
        assert.equal((await call(server, "/api/ping")).json().data.revision, 1);
    }));

test("every file the page's index.html names is served", () => {
    const html = fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8");
    const named = [...html.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)].map((match) => match[1]);
    assert.ok(named.includes("/app.js"));
    return withServer(still(), async (server) => {
        for (const url of named)
            assert.equal((await call(server, url, { token: null })).status, 200, url);
    });
});

test("each answer is checked once more on the way out, with the names, and a refusal is quoted nowhere", async () => {
    const real = facts.checkFacts;
    const seen = [];
    try {
        facts.checkFacts = (tree, given) => {
            seen.push([tree, given]);
            throw new Error("planted-secret /home/u/path");
        };
        const held = snapshot();
        await withServer(still(held), async (server) => {
            for (const url of ROUTES.slice(1)) {
                const res = await call(server, url);
                assert.equal(res.status, 500, url);
                assert.deepEqual(res.json(), { success: false, error: "Internal error" });
            }
            assert.equal((await call(server, "/api/ping")).status, 200, "the server stays up");
        });
        assert.deepEqual(seen.map(([tree]) => tree),
            [held.overview, held.flame, held.traces[0], held.traces[1]]);
        assert.ok(seen.every(([, given]) => given === names));
    }
    finally {
        facts.checkFacts = real;
    }
});

test("what check() refuses is answered with its status and sentence, and nothing of the facts", async () => {
    for (const refused of [{ status: 409, error: CHANGED }, { status: 403, error: "You exclude this session." }]) {
        const live = { ...still(null, refused), snapshot: () => assert.fail("asked for facts") };
        await withServer(live, async (server) => {
            for (const url of ROUTES.slice(1)) {
                const res = await call(server, url);
                assert.deepEqual([res.status, res.json()], [refused.status, { success: false, error: refused.error }]);
            }
            assert.equal((await call(server, "/api/ping")).status, 200);
            assert.equal((await call(server, "/api/overview", { token: null })).status, 401);
        });
    }
});

test("403, 401, 404 and 405: odd hosts, tokens, ids, encodings and methods", () => {
    const live = still();
    return withServer(live, async (server) => {
        for (const host of ["localhost", "127.0.0.1:9999", `LOCALHOST:${server.port}`])
            assert.equal((await call(server, "/api/ping", { host })).status, 200, host);
        for (const host of ["evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "[::1]:80", "a@localhost",
            "localhost@evil.com", "127.0.0.1@evil.com", "127.0.0.1.evil.com", "localhost:123456"]) {
            assert.equal((await call(server, "/api/overview", { host })).status, 403, host);
            assert.equal((await call(server, "/", { host, token: null })).status, 403, host);
        }
        for (const token of [null, "", "short", "0".repeat(64), `${server.token}0`, server.token.slice(1), "x".repeat(5000)])
            assert.equal((await call(server, "/api/overview", { token })).status, 401, String(token));
        assert.equal((await call(server, "/nope", { token: null })).status, 401);
        const agent = (id) => `/api/agents/${id}/trace`;
        for (const url of [
            // Ids that are not in the session, or not ids.
            ...["agent-99", "agent-0", "agent-1234567", "agent-01x", "Main", "MAIN", "agent 1", "hidden", "", "main/..",
                "..", "%6d%61%69%6e", "agent%2D1", "agent-1%00", "main%2f..", "%2e%2e%2f%2e%2e%2fetc", "__proto__",
                "constructor"].map((id) => agent(id.replace(" ", "%20"))),
            "/api/agents/main/trace/", "/api/agents/main", "/api//overview", "/api/overview/", "/API/overview",
            "/api/%6fverview", "/nope", "/index.html", "/../config.jsonc", "/chip/session.js", "/chip/demo.json",
            // The text routes and the old ones are gone.
            "/api/trace", "/api/findings", "/api/steps/0", "/api/steps/0/context", `/api/entries/${"a".repeat(64)}.1`,
            "/overview.js", "/chip/scene.js", "/chip/agentTree.js", "/overview.css"])
            assert.equal((await call(server, url)).status, 404, url);
        for (const method of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS", "PATCH"]) {
            for (const url of [...ROUTES, "/"])
                assert.equal((await call(server, url, { method })).status, 405, `${method} ${url}`);
        }
        const denied = await call(server, "/api/overview", { token: null });
        assertSafeHeaders(denied.headers);
        assertSafeHeaders((await call(server, "/", { host: "evil.example" })).headers);
        assert.deepEqual(denied.json(), { success: false, error: "Missing or wrong token" });
    });
});

test("a followed session: a changed limit takes the facts before the next answer, without a ping", async () => {
    const root = mkTemp("mm-srv-");
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        let said = "same";
        const live = await followTrace(file, async ({ revision }) => ({ ...snapshot(), revision }),
            { stillAllowed: () => said, log: () => {} });
        await withServer(live, async (server) => {
            assert.equal((await call(server, "/api/overview")).status, 200);
            said = "excluded";
            for (const url of ROUTES.slice(1)) {
                const res = await call(server, url);
                assert.deepEqual([res.status, res.json().error], [403, "You exclude this session."], url);
                await live.idle();
            }
        });
    }
    finally {
        rmTemp(root);
    }
});

test("a busy port is reported with the --port hint; binds 127.0.0.1 only", () =>
    withServer(still(), async (server) => {
        assert.equal(server.address, "127.0.0.1");
        await assert.rejects(startServer(still(), { port: server.port }), /--port/);
    }));

for (const [what, limit, send] of [
    ["headers", 5000, "GET / HTTP/1.1\r\n"],
    ["body", 10000, "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 90000\r\n\r\nx"],
])
    test(`a connection that never finishes its ${what} is closed after ${limit / 1000} seconds`, { timeout: 30000 }, async () => {
        let drip;
        const server = await startServer(still(), { port: 0 });
        const socket = net.connect(server.port, "127.0.0.1");
        try {
            socket.on("error", () => {});
            socket.resume();
            await new Promise((resolve) => socket.on("connect", resolve));
            const start = Date.now();
            socket.write(send);
            drip = setInterval(() => socket.write("x"), 500); // still sending, so not idle
            await new Promise((resolve) => socket.on("close", resolve));
            const took = Date.now() - start;
            assert.ok(took >= limit - 500 && took < limit + 4000, `${took} ms`);
        }
        finally {
            clearInterval(drip);
            socket.destroy();
            await server.close();
        }
    });

test("close() ends a connection that is still open", { timeout: 5000 }, async () => {
    const server = await startServer(still(), { port: 0 });
    const socket = net.connect(server.port, "127.0.0.1");
    socket.on("error", () => {});
    await new Promise((resolve) => socket.on("connect", resolve));
    // Half a request: Node does not count this connection as idle.
    socket.write("GET / HTTP/1.1\r\n");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closed = new Promise((resolve) => socket.on("close", resolve));
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("still open")), 2000); });
    try {
        await Promise.race([Promise.all([server.close(), closed]), late]);
    }
    finally {
        clearTimeout(timer);
        socket.destroy();
    }
});

test("serve-sample serves the three made-up sessions by name, 8 by default", { timeout: 30000 }, async () => {
    const script = path.join(__dirname, "..", "scripts", "serve-sample.mjs");
    for (const [args, agents, others] of [[["1"], 1], [[], 8], [["8"], 8], [["60"], 60], [["60", "--other", "8"], 60, 8],
        [["--other", "1"], 8, 1]]) {
        const child = spawn(process.execPath, [script, ...args, "--port", "0"]);
        try {
            const url = await new Promise((resolve, reject) => {
                child.stdout.on("data", (chunk) => resolve(String(chunk).trim()));
                child.on("exit", () => reject(new Error("exited")));
            });
            const [, port, token] = url.match(/:(\d+)\/#token=([0-9a-f]{64})$/);
            const res = await call({ port: Number(port), token }, "/api/overview");
            assert.equal(res.json().data.agents.length, agents, args.join(" "));
            const second = await call({ port: Number(port), token }, "/api/other/overview");
            assert.equal(second.status, others ? 200 : 404, args.join(" "));
            assert.equal(second.json().data?.agents.length, others, args.join(" "));
        }
        finally {
            child.kill("SIGKILL");
        }
    }
    for (const args of [["nope"], ["__proto__"], ["8", "--port", "x"], ["8", "--other"], ["8", "--other", "nope"]]) {
        const res = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 10000 });
        assert.equal(res.status, 1, args.join(" "));
        assert.ok(!res.stderr.includes("    at "), res.stderr);
    }
});
