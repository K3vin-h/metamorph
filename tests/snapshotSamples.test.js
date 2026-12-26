"use strict";
// The made-up data files of section 10 of the trace contract, and the checker that holds them to section 1.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { checkSnapshot, union } = require("./_snapshotCheck.js");
const { SAMPLES, textOf } = require("./_snapshotSamples.js");

const ROOT = path.join(__dirname, "..");
const read = (...parts) => JSON.parse(fs.readFileSync(path.join(ROOT, ...parts), "utf8"));
const MIN = 60000;
const TINY = {
  "names": {"agents": [], "skills": []},
  "snapshot": {
    "revision": 1,
    "overview": {
      "version": 2,
      "factsOnly": true,
      "revision": 1,
      "startedAt": "2026-01-05T09:00:00.000Z",
      "session": {"id": "session", "running": false},
      "time": {"work": 18000, "clock": 12000, "waitingForYou": 0, "unknown": 0, "about": false, "missing": false},
      "hidden": 0,
      "background": 0,
      "agents": [
        {
          "id": "main",
          "parentId": null,
          "depth": 0,
          "startedBy": null,
          "name": "main",
          "agentType": null,
          "model": "claude-opus-5-6",
          "status": "unknown",
          "start": 0,
          "steps": 5,
          "requests": 2,
          "time": {"work": 12000, "waitingForYou": 0, "waitingForAgents": 0, "unknown": 0, "about": false, "missing": false},
          "tokens": {"input": 15, "cacheRead": 2500, "cacheWrite": 800, "output": 300},
          "context": 1805,
          "contexts": [1510,1805],
          "tools": [{"tool": "Bash", "calls": 1, "failed": 1, "denied": 0, "own": 6000, "missing": false, "unknown": 0}, {"tool": "Agent", "calls": 1, "failed": 0, "denied": 0, "own": 0, "missing": false, "unknown": 1}],
          "files": [],
          "skills": [],
          "errors": [{"n": 3, "tool": "Bash", "start": 4000}],
          "checks": [{"n": 3, "kind": "test", "same": 1, "ok": false, "start": 4000}]
        },
        {
          "id": "agent-1",
          "parentId": "main",
          "depth": 1,
          "startedBy": 4,
          "name": "Explore",
          "agentType": "Explore",
          "model": "claude-haiku-4-5",
          "status": "finished",
          "start": 4000,
          "steps": 4,
          "requests": 2,
          "time": {"work": 6000, "waitingForYou": 0, "waitingForAgents": 0, "unknown": 0, "about": false, "missing": false},
          "tokens": {"input": 12, "cacheRead": 900, "cacheWrite": 1100, "output": 130},
          "context": 1104,
          "contexts": [908,1104],
          "tools": [{"tool": "Read", "calls": 1, "failed": 0, "denied": 0, "own": 1000, "missing": false, "unknown": 0}],
          "files": [{"file": 1, "read": 1, "edited": 0, "first": 3, "label": "logged"}],
          "skills": [],
          "errors": [],
          "checks": []
        }
      ],
      "notices": []
    },
    "flame": {
      "version": 2,
      "factsOnly": true,
      "revision": 1,
      "session": {"id": "session", "running": false},
      "startedAt": "2026-01-05T09:00:00.000Z",
      "agents": [
        {
          "id": "main",
          "segments": [
            {"doing": "model", "tool": null, "start": 0, "ms": 4000, "own": 4000, "n": 2, "failed": false, "end": "known"},
            {"doing": "tool", "tool": "Bash", "start": 4000, "ms": 6000, "own": 6000, "n": 3, "failed": true, "end": "known"},
            {"doing": "waiting for agents", "tool": "Agent", "start": 4000, "ms": 0, "own": 0, "n": 4, "failed": false, "end": "known"},
            {"doing": "model", "tool": null, "start": 10000, "ms": 2000, "own": 2000, "n": 5, "failed": false, "end": "known"}
          ]
        },
        {
          "id": "agent-1",
          "segments": [
            {"doing": "model", "tool": null, "start": 4000, "ms": 3000, "own": 3000, "n": 2, "failed": false, "end": "known"},
            {"doing": "tool", "tool": "Read", "start": 7000, "ms": 1000, "own": 1000, "n": 3, "failed": false, "end": "known"},
            {"doing": "model", "tool": null, "start": 8000, "ms": 2000, "own": 2000, "n": 4, "failed": false, "end": "known"}
          ]
        }
      ],
      "waitingForYou": [],
      "notices": []
    },
    "traces": [
      {
        "version": 2,
        "factsOnly": true,
        "revision": 1,
        "session": {"id": "session", "running": false},
        "agent": "main",
        "steps": [
          {
            "n": 1,
            "type": "prompt",
            "turn": 0,
            "request": null,
            "start": 0,
            "ms": null,
            "own": null,
            "end": null,
            "outcome": null,
            "segment": null,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          },
          {
            "n": 2,
            "type": "reply",
            "turn": 1,
            "request": 1,
            "start": 0,
            "ms": 4000,
            "own": 4000,
            "end": "known",
            "outcome": null,
            "segment": 0,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          },
          {
            "n": 3,
            "type": "tool",
            "turn": 1,
            "request": 1,
            "start": 4000,
            "ms": 6000,
            "own": 6000,
            "end": "known",
            "outcome": "failed",
            "segment": 1,
            "tool": "Bash",
            "command": "Ran the tests",
            "program": "npm",
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [{"kind": "test", "same": 1, "ok": false}],
            "lines": null
          },
          {
            "n": 4,
            "type": "subagent",
            "turn": 1,
            "request": 1,
            "start": 4000,
            "ms": 0,
            "own": 0,
            "end": "known",
            "outcome": "unknown",
            "segment": 2,
            "tool": "Agent",
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": "agent-1",
            "background": true,
            "checks": [],
            "lines": null
          },
          {
            "n": 5,
            "type": "reply",
            "turn": 2,
            "request": 2,
            "start": 10000,
            "ms": 2000,
            "own": 2000,
            "end": "known",
            "outcome": null,
            "segment": 3,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          }
        ],
        "requests": [
          {"n": 1, "start": 0, "input": 10, "cacheRead": 1000, "cacheWrite": 500, "output": 200, "context": 1510},
          {"n": 2, "start": 10000, "input": 5, "cacheRead": 1500, "cacheWrite": 300, "output": 100, "context": 1805}
        ],
        "notices": []
      },
      {
        "version": 2,
        "factsOnly": true,
        "revision": 1,
        "session": {"id": "session", "running": false},
        "agent": "agent-1",
        "steps": [
          {
            "n": 1,
            "type": "prompt",
            "turn": 0,
            "request": null,
            "start": 4000,
            "ms": null,
            "own": null,
            "end": null,
            "outcome": null,
            "segment": null,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          },
          {
            "n": 2,
            "type": "reply",
            "turn": 1,
            "request": 1,
            "start": 4000,
            "ms": 3000,
            "own": 3000,
            "end": "known",
            "outcome": null,
            "segment": 0,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          },
          {
            "n": 3,
            "type": "tool",
            "turn": 1,
            "request": 1,
            "start": 7000,
            "ms": 1000,
            "own": 1000,
            "end": "known",
            "outcome": "ok",
            "segment": 1,
            "tool": "Read",
            "command": null,
            "program": null,
            "files": [{"file": 1, "action": "read", "label": "logged"}],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": {"added": null, "removed": null, "read": 40}
          },
          {
            "n": 4,
            "type": "reply",
            "turn": 2,
            "request": 2,
            "start": 8000,
            "ms": 2000,
            "own": 2000,
            "end": "known",
            "outcome": null,
            "segment": 2,
            "tool": null,
            "command": null,
            "program": null,
            "files": [],
            "skill": null,
            "agent": null,
            "background": false,
            "checks": [],
            "lines": null
          }
        ],
        "requests": [
          {"n": 1, "start": 4000, "input": 8, "cacheRead": 0, "cacheWrite": 900, "output": 50, "context": 908},
          {"n": 2, "start": 8000, "input": 4, "cacheRead": 900, "cacheWrite": 200, "output": 80, "context": 1104}
        ],
        "notices": []
      }
    ]
  }
};

test("the checker passes the contract's tiny sample", () => {
    checkSnapshot(structuredClone(TINY));
});

const BROKEN = [
    ["an extra key", (s) => s.overview.agents[0].title = "x"],
    ["text in a fixed word", (s) => s.traces[0].steps[2].command = "npm test"],
    ["unequal revisions", (s) => s.traces[1].revision = 2],
    ["another agent order", (s) => s.flame.agents.reverse()],
    ["own above the span", (s) => s.flame.agents[1].segments[0].own -= 1],
    ["a gap between segments", (s) => s.flame.agents[1].segments.splice(1, 1)],
    ["a step that points at the wrong segment", (s) => s.traces[0].steps[2].segment = 0],
    ["a wrong work total", (s) => s.overview.agents[0].time.work += 1],
    ["a wrong clock", (s) => s.overview.time.clock += 1],
    ["a wrong token total", (s) => s.overview.agents[0].tokens.output += 1],
    ["a wrong tool count", (s) => s.overview.agents[0].tools[0].calls = 2],
    ["a missing error", (s) => s.overview.agents[0].errors = []],
    ["a gap in file numbers", (s) => {
        s.overview.agents[1].files[0].file = 2;
        s.traces[1].steps[2].files[0].file = 2;
    }],
    ["a name that is not in the list", (s) => s.overview.agents[1].agentType = "tester"],
];
for (const [what, spoil] of BROKEN) {
    test(`the checker refuses ${what}`, () => {
        const sample = structuredClone(TINY);
        spoil(sample.snapshot);
        assert.throws(() => checkSnapshot(sample), assert.AssertionError);
    });
}

test("a running server may have gaps in its numbers", () => {
    const sample = structuredClone(TINY);
    sample.snapshot.overview.agents[1].files[0].file = 2;
    sample.snapshot.traces[1].steps[2].files[0].file = 2;
    checkSnapshot({ ...sample, isFresh: false });
});

for (const sample of SAMPLES) {
    const name = path.basename(sample.file);
    test(`${name} is what the maker writes, holds to section 1 and names no path`, () => {
        const text = fs.readFileSync(sample.file, "utf8");
        assert.strictEqual(text, textOf(sample));
        checkSnapshot(JSON.parse(text));
        assert.doesNotMatch(text, /[\/\\]/);
    });
}

const stepsOf = (snapshot) => snapshot.traces.flatMap((t) => t.steps || []);
const segmentsOf = (snapshot) => snapshot.flame.agents.flatMap((a) => a.segments || []);

test("flame-1 holds every awkward case", () => {
    const { snapshot } = read("tests", "fixtures", "flame-1.json");
    const [main] = snapshot.overview.agents;
    const steps = stepsOf(snapshot);
    assert.strictEqual(snapshot.overview.agents.length, 1);
    assert.strictEqual(snapshot.overview.session.running, false);
    assert.ok(steps.some((s) => s.outcome === "denied"), "a denied call");
    assert.ok(steps.some((s) => s.type === "error"), "an API error");
    assert.ok(steps.some((s) => s.end === "guessed" && s.tool), "a guessed end");
    assert.ok(steps.some((s) => s.tool && s.ms === null && s.segment === null), "a lost call");
    assert.strictEqual(main.time.missing, true);
    assert.strictEqual(snapshot.overview.background, 1);
    assert.ok(main.time.unknown > 0, "an unknown stretch");
    assert.strictEqual(main.tokens, null);
    assert.ok(snapshot.traces[0].requests.some((r) => r.context === null), "a request without usage");
    const results = (same) => main.checks.filter((c) => c.same === same).map((c) => c.ok);
    assert.deepStrictEqual([results(1), results(2), results(3)], [[false, false, true], [null], [true]]);
    assert.ok(main.files.some((f) => f.edited === 3), "a file edited 3 times");
    const reads = steps.filter((s) => s.tool === "Read").map((s) => s.outcome);
    assert.deepStrictEqual(reads, ["failed", "ok"]);
    assert.deepStrictEqual(main.skills, []);
});

test("demo.json is the sketch's session", () => {
    const { names, snapshot } = read("dist", "chip", "demo.json");
    const { agents, time } = snapshot.overview;
    assert.deepStrictEqual(names, { agents: ["tester"], skills: ["planner", "check", "test"] });
    assert.deepStrictEqual(agents.map((a) => a.name),
        ["main", "Explore 1", "Explore 2", "Explore 3", "Explore 4", "Explore 5", "Explore 6", "tester"]);
    assert.deepStrictEqual([time.work, time.clock, time.waitingForYou], [134 * MIN, 74 * MIN, 185 * MIN]);
    assert.deepStrictEqual(agents.map((a) => a.time.work / MIN), [62, 8, 8, 8, 8, 8, 8, 24]);
    assert.deepStrictEqual(snapshot.flame.waitingForYou, [{ start: 22 * MIN, ms: 185 * MIN }]);
    assert.strictEqual(agents[7].start, (44 + 181) * MIN);
    assert.strictEqual(agents.flatMap((a) => a.errors).length, 2);
    // The sketch's files: the six Explore read files 4 to 14 between them, main edits two more.
    assert.strictEqual(new Set(agents.flatMap((a) => a.files.map((f) => f.file))).size, 13);
    const launches = snapshot.traces[0].steps.filter((s) => s.tool === "Agent");
    assert.deepStrictEqual(launches.map((s) => s.ms), [0, 0, 0, 0, 0, 0, 0]);
    assert.deepStrictEqual(agents[0].skills.map((s) => s.skill), ["planner", "check"]);
    assert.deepStrictEqual(agents[7].skills, [{ skill: "test", uses: 1, first: 2 }]);
    assert.deepStrictEqual(agents[7].checks.map((c) => c.ok), [false, false, true]);
    assert.ok(stepsOf(snapshot).some((s) => s.lines && s.lines.added === 24 && s.lines.removed === 3));
});

// The most intervals that hold one moment.
const atOnce = (intervals) => Math.max(...intervals.map(([from]) =>
    intervals.filter(([a, b]) => a <= from && from < b).length));

test("flame-60 is large and awkward", () => {
    const { names, snapshot } = read("tests", "fixtures", "flame-60.json");
    const { agents, hidden, session } = snapshot.overview;
    assert.ok(fs.statSync(path.join(ROOT, "tests", "fixtures", "flame-60.json")).size <= 500 * 1024);
    assert.deepStrictEqual([agents.length, hidden, session.running], [60, 2, true]);
    const ofType = (type) => agents.slice(1).filter((a) => a.agentType === type).length;
    assert.deepStrictEqual([ofType("Explore"), ofType("reviewer"), ofType(null)], [24, 12, 6]);
    assert.deepStrictEqual(names.agents, ["reviewer"]);
    assert.deepStrictEqual([...new Set(agents.map((a) => a.depth))].sort(), [0, 1, 2, 3, 4, 5, null]);
    assert.strictEqual(agents.filter((a) => a.depth === 5).length, 1);
    assert.strictEqual(agents.filter((a) => a.depth === 4).length, 1);
    assert.strictEqual(agents.filter((a) => a.time === null && a.tokens === null).length, 1, "an unreadable log");
    assert.strictEqual(agents.filter((a) => a.time && a.time.work === 0).length, 1, "no work");
    assert.strictEqual(agents.filter((a) => a.time === null && a.tokens !== null).length, 1, "tokens without time");
    assert.strictEqual(agents.filter((a) => a.id !== "main" && a.parentId === null).length, 2);
    const work = snapshot.flame.agents.slice(1).map((a) => union((a.segments || [])
        .filter((s) => s.doing === "model" || s.doing === "tool").map((s) => [s.start, s.start + s.ms])));
    assert.strictEqual(atOnce(work.flat()), 6, "up to 6 at once");
    assert.ok(snapshot.flame.agents.some((a) => atOnce((a.segments || []).filter((s) => s.doing === "tool")
        .map((s) => [s.start, s.start + s.ms]).concat([[-1, 0]])) === 3), "three overlapping calls");
    assert.ok(snapshot.traces.some((t, i) => i > 0 && (t.steps || []).some((s) => s.type === "notice")), "one started again");
    assert.strictEqual(segmentsOf(snapshot).filter((s) => s.end === "running").length, 1, "one call still running");
    assert.ok(snapshot.traces[0].steps.some((s) => s.agent === "hidden"));
    assert.strictEqual(snapshot.traces[0].steps.length, 300);
});

// 1A-a's checkFacts is not in this branch yet: today's knows neither version 2 nor the names.
// Once dist/trace/facts.js has buildSnapshot, this runs by itself.
const facts = path.join(ROOT, "dist", "trace", "facts.js");
const hasVersion2 = fs.existsSync(facts) && typeof require(facts).buildSnapshot === "function";

test("checkFacts passes the three files", { skip: !hasVersion2 && "checkFacts of version 2 is not there yet" }, () => {
    const { checkFacts } = require(path.join(ROOT, "dist", "trace", "factsCheck.js"));
    for (const sample of SAMPLES) {
        const { names, snapshot } = sample.make();
        const known = { agents: new Set(names.agents), skills: new Set(names.skills) };
        for (const part of [snapshot.overview, snapshot.flame, ...snapshot.traces])
            checkFacts(part, known);
    }
});

test("in the 8 and the 60 agents, two agents edited one file and three another, as their traces say", () => {
    const { sharedEdits } = require("../dist/chip/words.js");
    for (const file of [["dist", "chip", "demo.json"], ["tests", "fixtures", "flame-60.json"]]) {
        const { overview, traces } = read(...file).snapshot;
        const shared = sharedEdits(overview);
        assert.deepStrictEqual(shared.map((s) => s.by.length), [3, 2], file.join("/"));
        for (const { file: number, by } of shared) {
            for (const { agent, edited } of by) {
                const calls = traces.find((t) => t.agent === agent).steps
                    .filter((s) => s.tool === "Edit" && s.outcome === "ok" && s.files.some((f) => f.file === number));
                assert.strictEqual(calls.length, edited, `${agent}, file ${number}`);
            }
        }
    }
});
