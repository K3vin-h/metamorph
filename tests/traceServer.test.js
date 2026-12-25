"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const fs = require("fs");
const net = require("net");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { startServer } = require("../dist/trace/server.js");

const HTML = "<img src=x onerror=alert(1)></script>";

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
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
    });
}

async function withServer(trace, run) {
    const server = await startServer(f.still(trace), { port: 0 });
    try {
        await run(server);
    }
    finally {
        await server.close();
    }
}

async function fixtureTrace() {
    const root = mkTemp("mm-srv-");
    try {
        const file = f.writeSession(root, [...f.skillSession(), f.prompt(HTML)]);
        return await buildTrace(file, { denyGlobs: [], claudeRoot: root });
    }
    finally {
        rmTemp(root);
    }
}

test("serves the API with a token, static files without one, and safe headers on both", async () => {
    const trace = await fixtureTrace();
    await withServer(trace, async (server) => {
        assert.match(server.url, new RegExp(`^http://127\\.0\\.0\\.1:${server.port}/#token=[0-9a-f]{64}$`));
        const part = trace.context(1).parts[0].id;
        for (const url of ["/api/ping", "/api/trace", "/api/steps/1", "/api/steps/1/context", "/api/findings", `/api/entries/${part}`]) {
            const res = await call(server, url);
            assert.equal(res.status, 200, url);
            assert.equal(JSON.parse(res.body).success, true);
            assert.match(res.headers["content-type"], /^application\/json/);
        }
        const html = fs.readFileSync(`${__dirname}/../dist/trace/public/index.html`, "utf8");
        const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
        assert.ok(scripts.includes("/app.js"));
        for (const url of ["/", ...scripts, "/style.css", "/api/ping"]) {
            const res = await call(server, url, { token: url.startsWith("/api") ? server.token : null });
            assert.equal(res.status, 200, url);
            assertSafeHeaders(res.headers);
        }
        const step = await call(server, "/api/steps/7");
        assert.equal(JSON.parse(step.body).data.input.text, HTML);
        assert.match(step.headers["content-type"], /^application\/json/);
    });
});

test("403, 401, 404 and 405", async () => {
    await withServer(await fixtureTrace(), async (server) => {
        for (const host of ["localhost", "127.0.0.1:9999", `LOCALHOST:${server.port}`])
            assert.equal((await call(server, "/api/ping", { host })).status, 200, host);
        for (const host of ["evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "[::1]:80", "a@localhost",
            "localhost@evil.com", "127.0.0.1@evil.com", "127.0.0.1.evil.com"]) {
            assert.equal((await call(server, "/api/ping", { host })).status, 403, host);
            assert.equal((await call(server, "/", { host, token: null })).status, 403, host);
        }
        for (const token of [null, "", "short", "0".repeat(64), `${server.token}0`, server.token.slice(1), "x".repeat(5000)])
            assert.equal((await call(server, "/api/trace", { token })).status, 401, String(token));
        assert.equal((await call(server, "/nope", { token: null })).status, 401);
        for (const url of ["/nope", "/api/steps/999", "/api/steps/x", "/api/steps/999/context", "/api/entries/..%2f..%2fetc",
            `/api/entries/${"a".repeat(64)}.0`, "/index.html", "/../config.jsonc"])
            assert.equal((await call(server, url)).status, 404, url);
        assert.equal((await call(server, "/api/trace", { method: "POST" })).status, 405);
        assert.equal((await call(server, "/", { method: "POST" })).status, 405);
        const denied = await call(server, "/api/trace", { token: null });
        assertSafeHeaders(denied.headers);
        assertSafeHeaders((await call(server, "/", { host: "evil.example" })).headers);
        assert.deepEqual(JSON.parse(denied.body), { success: false, error: "Missing or wrong token" });
    });
});

test("GET /api/findings: the findings object, behind the same token, host and method checks", async () => {
    await withServer(await fixtureTrace(), async (server) => {
        const res = await call(server, "/api/findings");
        assert.equal(res.status, 200);
        assert.deepEqual(Object.keys(JSON.parse(res.body).data), ["overhead", "findings", "notChecked"]);
        assert.equal((await call(server, "/api/findings", { token: "0".repeat(64) })).status, 401);
        assert.equal((await call(server, "/api/findings", { host: "evil.example" })).status, 403);
        assert.equal((await call(server, "/api/findings", { method: "POST" })).status, 405);
    });
});

test("a crashing handler or an unserializable result gives a generic 500 and the server stays up", async () => {
    // The second result throws outside the route, when it is turned into JSON.
    const boom = { step: () => { throw new Error("/home/u/secret/path"); }, context: () => ({ big: 1n }) };
    await withServer(boom, async (server) => {
        for (const url of ["/api/steps/1", "/api/steps/1/context"]) {
            const res = await call(server, url);
            assert.equal(res.status, 500, url);
            assert.deepEqual(JSON.parse(res.body), { success: false, error: "Internal error" });
        }
        assert.equal((await call(server, "/api/ping")).status, 200);
    });
});

test("a busy port is reported with the --port hint", async () => {
    await withServer({}, async (server) => {
        await assert.rejects(startServer(f.still({}), { port: server.port }), /--port/);
    });
});

test("binds 127.0.0.1 only", async () => {
    await withServer({}, async (server) => assert.equal(server.address, "127.0.0.1"));
});

test("close() ends a connection that is still open", { timeout: 5000 }, async () => {
    const server = await startServer(f.still({}), { port: 0 });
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

test("content is capped through the API, and the running flag is served", async () => {
    const root = mkTemp("mm-srv-");
    try {
        const file = f.writeSession(root, [f.prompt("word ".repeat(40001))]);
        const privacy = { denyGlobs: [], claudeRoot: root };
        const check = async (running) => withServer(await buildTrace(file, privacy), async (server) => {
            const step = JSON.parse((await call(server, "/api/steps/0")).body).data;
            assert.deepEqual([step.input.text.length, step.input.truncated, step.input.length], [200000, true, 200005]);
            assert.equal(JSON.parse((await call(server, "/api/trace")).body).data.summary.maybeRunning, running);
        });
        await check(true);
        fs.utimesSync(file, new Date(0), new Date(0));
        await check(false);
    }
    finally {
        rmTemp(root);
    }
});

// The text server has no overview; scripts/serve-sample.mjs adds one, from made-up data.
test("the text server has no source for the overview, also with the token", async () => {
    await withServer(await fixtureTrace(), async (server) => {
        assert.equal((await call(server, "/api/overview")).status, 404);
    });
});

// Facts-only mode, which is what the command serves: three data routes, each result checked on the way out.
const facts = () => ({
    overview: { version: 1, factsOnly: true, session: { id: "session", title: null, goal: null, running: false },
        agents: [], conflicts: [], claims: [], timeline: { start: null, end: null, spans: [], longestPath: [] },
        notices: [] },
    steps: { version: 1, factsOnly: true, session: { id: "session", running: false },
        steps: [{ n: 0, type: "tool", time: null, tool: "Bash", failed: false }], notices: [] },
});

test("facts only: overview and steps are served, the text routes do not exist", async () => {
    const data = facts();
    const server = await startServer(f.still(data), { port: 0, facts: true });
    try {
        for (const [url, expected] of [["/api/overview", data.overview], ["/api/trace", data.steps]]) {
            const res = await call(server, url);
            assert.deepStrictEqual(JSON.parse(res.body), { success: true, data: expected }, url);
        }
        assert.equal((await call(server, "/api/ping")).status, 200);
        for (const url of ["/api/findings", "/api/steps/0", "/api/steps/0/context", `/api/entries/${"a".repeat(64)}.1`,
            `/api/entries/shape-${"a".repeat(64)}.system`])
            assert.equal((await call(server, url)).status, 404, url);
        assert.equal((await call(server, "/api/overview", { token: null })).status, 401);
        // A string that is not metamorph's own never leaves, nor is it quoted.
        data.steps.steps[0].tool = "planted-secret";
        data.overview.notices.push("planted-secret");
        for (const url of ["/api/overview", "/api/trace"]) {
            const res = await call(server, url);
            assert.equal(res.status, 500, url);
            assert.ok(!res.body.includes("planted"), res.body);
        }
    }
    finally {
        await server.close();
    }
});
