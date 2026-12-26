"use strict";
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { TraceError } = require("./findSession.js");
// Read through the module when used.
const facts = require("./facts.js");

const PUBLIC = path.join(__dirname, "public");
const STATIC = [["/", "index.html", "text/html"], ["/style.css", "style.css", "text/css"],
    ...["api", "motion", "info", "chip", "timeline", "steps", "compare", "app"].map((name) => [`/${name}.js`, `${name}.js`, "text/javascript"]),
    // The code that Node shares with the page.
    ...["flame", "words", "sessions", "layout", "pattern"]
        .map((name) => [`/chip/${name}.js`, `../../chip/${name}.js`, "text/javascript"])];
const HEADERS_MS = 5000;
const REQUEST_MS = 10000; // a body sent slowly holds a connection too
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
// Each picks its part of the snapshot. No route for text exists. An agent is compared with the ids held; it never
// becomes part of a path.
const ROUTES = [
    [/^\/api\/ping$/, null],
    [/^\/api\/overview$/, (snapshot) => snapshot.overview],
    [/^\/api\/flame$/, (snapshot) => snapshot.flame],
    [/^\/api\/agents\/(main|agent-\d{1,6})\/trace$/, (snapshot, id) => snapshot.traces.find((t) => t.agent === id)],
];

// Hashing first gives equal lengths, which timingSafeEqual requires.
const digest = (value) => crypto.createHash("sha256").update(value).digest();

function send(res, status, type, body) {
    res.writeHead(status, { ...HEADERS, "Content-Type": `${type}; charset=utf-8` });
    res.end(body);
}
const sendJson = (res, status, payload) => send(res, status, "application/json", JSON.stringify(payload));
const fail = (res, status, error) => sendJson(res, status, { success: false, error });

// What a ping says of one session. A fault in it must not take the other session's answer away.
function polled(live) {
    try {
        return live.poll();
    }
    catch {
        return { revision: live.revision(), reason: "the log or the settings can't be read", retrying: true };
    }
}

function createHandler(live, other, expected, files) {
    // The second session gives its overview only, and has no route when there is none.
    const routes = other ? [...ROUTES, [/^\/api\/other\/overview$/, (snapshot) => snapshot.overview, other]] : ROUTES;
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
        const [pattern, pick, from = live] = route;
        if (!pick) {
            const data = other ? { ...polled(live), other: polled(other) } : { ...live.poll(), other: null };
            return sendJson(res, 200, { success: true, data });
        }
        // Before every answer with facts: the settings or names may have changed since they were read.
        const refused = from.check();
        if (refused)
            return fail(res, refused.status, refused.error);
        const snapshot = from.snapshot();
        const data = pick(snapshot, url.match(pattern)[1]);
        // Checked once more on the way out.
        return data ? sendJson(res, 200, { success: true, data: facts.checkFacts(data, snapshot.names) })
            : fail(res, 404, "Not found");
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

async function listen(server, port) {
    await new Promise((resolve, reject) => {
        server.once("error", (err) => reject(err.code === "EADDRINUSE"
            ? new TraceError(`Port ${port} is in use. Pick another with --port N`) : err));
        server.listen(port, "127.0.0.1", resolve);
    });
}

// Said before the first reading, which can take long. Nothing is answered: a connection is dropped at once.
async function checkPort(port) {
    const probe = net.createServer((socket) => socket.destroy());
    await listen(probe, port);
    await new Promise((resolve) => probe.close(resolve));
}

// live, other: what followTrace() returns; other is the session to compare with, when there is one.
async function startServer(live, { port, other }) {
    const token = crypto.randomBytes(32).toString("hex");
    const files = new Map(STATIC.map(([url, name, type]) => [url, { type, body: fs.readFileSync(path.join(PUBLIC, name)) }]));
    // A request that never finishes its headers is closed after 5 s; Node looks only every 30 s unless told.
    const server = http.createServer({ headersTimeout: HEADERS_MS, requestTimeout: REQUEST_MS, connectionsCheckingInterval: 1000 }, createHandler(live, other, digest(`Bearer ${token}`), files));
    await listen(server, port);
    const { address, port: actual } = server.address();
    const close = () => new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
    });
    return { address, port: actual, token, url: `http://127.0.0.1:${actual}/#token=${token}`, close };
}

module.exports = { startServer, checkPort, HEADERS, HOST };
