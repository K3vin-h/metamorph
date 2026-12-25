"use strict";
const test = require("node:test");
const assert = require("node:assert");
const {
  isRejectedToolResult, classifyUserFixMessage, extractUserText, extractToolResults,
} = require("../dist/capture/mistakeSignals.js");

// Assembled at run time so no scanner stops a commit
const SECRET = "gh" + "p_" + "a1B2c3D4".repeat(5);
const MESSAGE = `That is wrong, the key is ${SECRET}. Use the env var instead.`;

test("classifyUserFixMessage keeps nothing in off mode, or for a message that asks for no fix", () => {
  assert.equal(classifyUserFixMessage(MESSAGE, "off"), null);
  assert.equal(classifyUserFixMessage("   ", "full"), null);
  assert.equal(classifyUserFixMessage("thanks, looks good", "full"), null);
});

test("classifyUserFixMessage in redacted mode returns fixed text only", () => {
  assert.deepEqual(classifyUserFixMessage(MESSAGE, "redacted"), {
    confidence: "high",
    mistakeSummary: "User asked to fix output after a completed tool run",
    correctionSummary: "User described a preferred approach",
  });
  assert.equal(classifyUserFixMessage("please fix", "redacted").correctionSummary, undefined);
});

test("classifyUserFixMessage in full mode quotes the message with secrets scrubbed and cut to 80", () => {
  const out = classifyUserFixMessage(MESSAGE, "full");
  assert.equal(out.confidence, "high");
  assert.match(out.mistakeSummary, /^That is wrong, the key is /);
  assert.equal(out.correctionSummary, "Use the env var instead.");
  assert.ok(!JSON.stringify(out).includes(SECRET));
  assert.equal(classifyUserFixMessage(`wrong ${"x ".repeat(100)}`, "full").mistakeSummary.length, 80);
});

test("isRejectedToolResult matches a refusal, not an ordinary failure", () => {
  assert.ok(isRejectedToolResult("The user doesn't want to proceed with this tool use."));
  assert.ok(!isRejectedToolResult("command not found"));
});

test("extractUserText joins text blocks and leaves tool results out", () => {
  assert.equal(extractUserText("  hi  "), "hi");
  assert.equal(extractUserText([{ type: "text", text: "a" }, { type: "tool_result", content: "no" }, null, { content: "b" }]), "a\nb");
  assert.equal(extractUserText([{ type: "tool_result", content: "no" }]), null);
  assert.equal(extractUserText(5), null);
});

test("extractToolResults gives each result its id, error flag and scrubbed summary", () => {
  assert.deepEqual(extractToolResults("text"), []);
  const out = extractToolResults([
    { type: "text", text: "skip" },
    { type: "tool_result", content: "no id" },
    { type: "tool_result", tool_use_id: "a", is_error: true, content: `failed: ${SECRET}` },
    { type: "tool_result", tool_use_id: "b", content: [{ text: "one" }, { text: "two" }, 3] },
    { type: "tool_result", tool_use_id: "c" },
  ]);
  assert.deepEqual(out.map((r) => [r.toolUseId, r.isError]), [["a", true], ["b", false], ["c", false]]);
  assert.ok(!out[0].summary.includes(SECRET));
  assert.equal(out[1].summary, "one two");
  assert.equal(out[2].summary, "completed");
});
