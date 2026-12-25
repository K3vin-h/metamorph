"use strict";
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { TraceError } = require("./findSession.js");
const { checkFacts } = require("./facts.js");

const PUBLIC = path.join(__dirname, "public");
const STATIC = [["/", "index.html", "text/html"], ["/style.css", "style.css", "text/css"],
    ["/overview.css", "overview.css", "text/css"],
    // The chip code that Node shares with the page.
    ...["scene.js", "agentTree.js"].map((name) => [`/chip/${name}`, `../../chip/${name}`, "text/javascript"]),
    ...["api.js", "context.js", "steps.js", "tree.js", "die.js", "callout.js", "overview.js", "app.js"]
        .map((name) => [`/${name}`, name, "text/javascript"])];
const HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;
const HEADERS = {
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
        + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    // Other websites can't load the page's scripts, so they can't find out that this runs.
    "Cross-Origin-Resource-Policy": "same-origin",
};
const ROUTES = [
    [/^\/api\/ping$/, (trace, _, live) => live.poll()],
    [/^\/api\/trace$/, (trace, _, live) => ({ version: live.version(), summary: trace.summary, steps: trace.steps })],
    [/^\/api\/findings$/, (trace) => trace.findings()],
    [/^\/api\/steps\/(\d{1,7})$/, (trace, n) => trace.step(Number(n))],
    [/^\/api\/steps\/(\d{1,7})\/context$/, (trace, n) => trace.context(Number(n))],
    [/^\/api\/entries\/([0-9a-f]{64}\.\d{1,6}|shape-[0-9a-f]{64}\.(?:system|tools))$/, (trace, id) => trace.entry(id)],
];

// What the command serves: facts only, checked once more on the way out. No route for text exists.
const FACTS_ROUTES = [
    ROUTES[0],
    [/^\/api\/overview$/, (data) => checkFacts(data.overview)],
    [/^\/api\/trace$/, (data) => checkFacts(data.steps)],
];

// Hashing first gives equal lengths, which timingSafeEqual requires.
const digest = (value) => crypto.createHash("sha256").update(value).digest();

function send(res, status, type, body) {
    res.writeHead(status, { ...HEADERS, "Content-Type": `${type}; charset=utf-8` });
    res.end(body);
}
const sendJson = (res, status, payload) => send(res, status, "application/json", JSON.stringify(payload));
const fail = (res, status, error) => sendJson(res, status, { success: false, error });

function createHandler(live, expected, files, routes) {
    const handle = (req, res) => {
        if (!HOST.test(req.headers.host ?? ""))
            return fail(res, 403, "Forbidden host");
        const url = req.url.split("?")[0];
        const file = files.get(url);
        if (file)
            return req.method === "GET" ? send(res, 200, file.type, file.body) : fail(res, 405, "Method not allowed");
        // Digests are the same length whatever was sent, so length leaks nothing.
        if (!crypto.timingSafeEqual(digest(req.headers.authorization ?? ""), expected))
            return fail(res, 401, "Missing or wrong token");
        const route = routes.find(([pattern]) => pattern.test(url));
        if (!route)
            return fail(res, 404, "Not found");
        if (req.method !== "GET")
            return fail(res, 405, "Method not allowed");
        const held = live.trace();
        // Dropped by live.js: only the ping is answered.
        if (held === null && url !== "/api/ping")
            return fail(res, 403, live.refusal());
        const data = route[1](held, url.match(route[0])[1], live);
        return data === null ? fail(res, 404, "Not found") : sendJson(res, 200, { success: true, data });
    };
    return (req, res) => {
        try {
            handle(req, res);
        }
        catch {
            // The message may quote log content or paths, so none of it leaves the process.
            fail(res, 500, "Internal error");
        }
    };
}

// live: what followTrace() returns. facts: its trace is { overview, steps } from facts.js.
async function startServer(live, { port, facts = false }) {
    const token = crypto.randomBytes(32).toString("hex");
    const files = new Map(STATIC.map(([url, name, type]) => [url, { type, body: fs.readFileSync(path.join(PUBLIC, name)) }]));
    const server = http.createServer(createHandler(live, digest(`Bearer ${token}`), files,
        facts ? FACTS_ROUTES : ROUTES));
    await new Promise((resolve, reject) => {
        server.once("error", (err) => reject(err.code === "EADDRINUSE"
            ? new TraceError(`Port ${port} is in use. Pick another with --port N`) : err));
        server.listen(port, "127.0.0.1", resolve);
    });
    const { address, port: actual } = server.address();
    const close = () => new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
    });
    return { address, port: actual, token, url: `http://127.0.0.1:${actual}/#token=${token}`, close };
}

module.exports = { startServer, HEADERS, HOST };
