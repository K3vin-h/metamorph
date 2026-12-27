"use strict";
// Every place where Claude Code copies a subagent's text into another log, with an excluded agent's text in it.
// Row shapes follow real logs (keys and types only). Each place has its own marker, so a test can name a leak.
const f = require("./_traceFixture.js");

const LINES = {
    prompt: "Audit the zebra crossing module for unsafe input handling.",
    description: "Audit the zebra crossing",
    report: "The zebra crossing module trusts the lantern header blindly.",
    // Of an excluded type, started by main, with no log at all.
    ghostPrompt: "Inspect the drawbridge winch for a loose cable.",
    ghostReport: "The drawbridge winch cable is frayed near the drum.",
};

// [place, kind of text, how the contract's rule reaches it]. A place is "<row type> <key path> (note)".
// by: id, toolUseId, notice (a notice naming no known agent), call (result of a hidden call), line (repeats hidden text), type (Agent call of an excluded type, no known agent).
const PLACES = [
    ["assistant message.content[].input.prompt (Agent)", "prompt", "toolUseId"],
    ["assistant message.content[].input.description (Agent)", "description", "toolUseId"],
    ["assistant wireToolInputs.<id>.prompt (Agent)", "prompt", "toolUseId"],
    ["assistant wireToolInputs.<id>.description (Agent)", "description", "toolUseId"],
    ["call-started input.command", "report", "line"],
    ["user message.content[].content[].text (Agent result)", "report", "toolUseId"],
    ["user toolUseResult.prompt", "prompt", "id"],
    ["user toolUseResult.description", "description", "id"],
    ["user toolUseResult.content[].text", "report", "id"],
    ["user toolUseResult.handbackReport.text", "report", "id"],
    ["user toolUseResult.reportPointer.note", "report", "id"],
    ["user toolUseResult.adviceNotes[]", "report", "id"],
    ["assistant message.content[].input.message (SendMessage)", "prompt", "id"],
    ["assistant message.content[].input.content (SendMessage)", "prompt", "id"],
    ["assistant message.content[].input.summary (SendMessage)", "description", "id"],
    ["assistant wireToolInputs.<id>.message (SendMessage)", "prompt", "id"],
    ["assistant wireToolInputs.<id>.summary (SendMessage)", "description", "id"],
    ["user message.content[].content[].text (SendMessage result)", "report", "id"],
    ["user toolUseResult.message (SendMessage result)", "report", "id"],
    ["user toolUseResult.message (revived agent)", "report", "id"],
    ["user message.content[].content[].text (failed SendMessage result)", "report", "call"],
    ["user message.content (task-notification)", "report", "id"],
    ["user reportPointer.note", "report", "id"],
    ["user message.content (notice naming no agent)", "report", "notice"],
    ["user message.content (agent-message)", "report", "id"],
    ["user origin.body", "report", "id"],
    ["user origin.handbackReportText", "report", "id"],
    ["user origin.name", "description", "id"],
    ["user origin.failure.message", "report", "id"],
    ["user origin.failure.details", "report", "id"],
    ["queue-operation content", "report", "id"],
    ["attachment:queued_command attachment.prompt", "report", "id"],
    ["attachment:queued_command rendered[].content", "report", "id"],
    ["attachment:queued_command renderedInHumanTurn[].content", "report", "id"],
    ["attachment:queued_command attachment.reportPointer.note", "report", "id"],
    ["attachment:queued_command attachment.origin.body", "report", "id"],
    ["attachment:queued_command attachment.origin.handbackReportText", "report", "id"],
    ["attachment:queued_command attachment.origin.name", "description", "id"],
    ["attachment:queued_command attachment.origin.failure.message", "report", "id"],
    ["attachment:queued_command attachment.origin.failure.details", "report", "id"],
    ["attachment:critical_system_reminder attachment.content", "report", "id"],
    ["attachment:critical_system_reminder rendered[].content", "report", "id"],
    ["attachment:hook_additional_context attachment.content[]", "report", "toolUseId"],
    ["attachment:hook_additional_context rendered[].content", "report", "toolUseId"],
    ["attachment:hook_success attachment.content", "report", "toolUseId"],
    ["attachment:hook_success attachment.stdout", "report", "toolUseId"],
    ["attachment:hook_success rendered[].content", "report", "toolUseId"],
    ["attachment:task_status attachment.description", "description", "id"],
    ["attachment:task_status attachment.deltaSummary", "report", "id"],
    ["attachment:task_status rendered[].content", "report", "id"],
    ["api-request-blob message.content[].input.prompt", "prompt", "toolUseId"],
    ["api-request-blob message.content[].content[].text", "report", "toolUseId"],
    ["api-request-blob message.content[].text (notice)", "report", "id"],
    ["api-request-blob message.content (no ID)", "report", "line"],
    ["api-request-blob message.content[].text (later request)", "report", "line"],
    ["api-request-shape shape.system[].text", "prompt", "line"],
    ["attachment:prompt_snapshot attachment.systemPrompt[]", "description", "line"],
    ["assistant message.content[].input.prompt (Agent without a log)", "ghostPrompt", "type"],
    ["assistant wireToolInputs.<id>.prompt (Agent without a log)", "ghostPrompt", "type"],
    ["user message.content[].content[].text (result of an Agent without a log)", "ghostReport", "call"],
    ["user toolUseResult.prompt (Agent without a log)", "ghostPrompt", "call"],
    ["user toolUseResult.content[].text (Agent without a log)", "ghostReport", "call"],
];

// Under 8 characters a hidden text is no denied line: it hides whole texts and whole lines only. The excluded agent's
// notice reports it; then two commands of main print it, naming no agent. hidden: what the contract's rule 3 says.
const SHORT = { report: "FAILED", quotes: [
    { marker: "zz-short-whole-zz", line: "FAILED", hidden: true },
    { marker: "zz-short-inside-zz", line: "The nightly job FAILED again.", hidden: false },
] };

// The same in the log of an open agent that started an excluded one.
const OPENER_PLACES = [
    ["assistant message.content[].input.prompt (Agent)", "prompt", "toolUseId"],
    ["assistant message.content[].input.description (Agent)", "description", "toolUseId"],
    ["assistant wireToolInputs.<id>.prompt (Agent)", "prompt", "toolUseId"],
    ["user message.content[].content[].text (Agent result)", "report", "toolUseId"],
    ["user toolUseResult.prompt", "prompt", "id"],
    ["user toolUseResult.content[].text", "report", "id"],
    ["assistant message.content[].input.message (SendMessage)", "prompt", "id"],
    ["assistant wireToolInputs.<id>.message (SendMessage)", "prompt", "id"],
    ["user toolUseResult.message (SendMessage result)", "report", "id"],
    ["user message.content (agent-message)", "report", "id"],
    ["user origin.body", "report", "id"],
    ["attachment:queued_command attachment.prompt", "report", "id"],
    ["api-request-blob message.content (no ID)", "report", "line"],
];

// log: which log holds the place, main or the key of an agent.
const COPIES = [...PLACES.map((p) => ["main", ...p]), ...OPENER_PLACES.map((p) => ["b", ...p])]
    .map(([log, place, kind, by], i) => ({ log, place, kind, by, marker: `zz-copy-${String(i).padStart(2, "0")}-zz` }));
const byPlace = new Map(COPIES.map((c) => [`${c.log} ${c.place}`, c]));

// The excluded agent's line for this place, then the place's marker.
function copy(place, log = "main") {
    const { kind, marker } = byPlace.get(`${log} ${place}`);
    return `${LINES[kind]}\n${marker}`;
}

function notice({ taskId, toolUseId, status = "completed", summary, result }) {
    const tag = (name, value) => value === undefined ? "" : `<${name}>${value}</${name}>\n`;
    return `<task-notification>\n${tag("task-id", taskId)}${tag("tool-use-id", toolUseId)}`
        + `${tag("status", status)}${tag("summary", summary)}${tag("result", result)}</task-notification>`;
}

const reminder = (value) => [{ content: `<system-reminder>\n${value}\n</system-reminder>` }];

// id: the excluded agent. toolUseId: its Agent call in main. send, failed: two SendMessage call IDs.
function excludedRows({ id, toolUseId, send, failed }) {
    const names = { taskId: id, toolUseId };
    const summary = `Agent "${LINES.description}" finished`;
    const wire = (row, callId, input) => ({ ...row, wireToolInputs: { [callId]: input } });
    const call = (callId, name, input, wired) => wire(f.assistant([f.toolUse(callId, name, input)]), callId, wired);
    const peer = (fields) => ({ kind: "peer", from: id, senderTaskId: id, handback: true, ...fields });
    const note = (place) => notice({ ...names, summary, result: copy(place) });
    const queued = (fields) => ({ type: "queued_command", commandMode: "task-notification", ...fields });
    const message = (place) => `<agent-message from="${id}">\n${copy(place)}\n</agent-message>`;
    const messageInput = (field) => copy(`assistant message.content[].input.${field} (SendMessage)`);
    const wired = (field) => copy(`assistant wireToolInputs.<id>.${field} (SendMessage)`);
    // A stored copy only reaches a view through a request that lists it.
    const blobs = [];
    const blob = (content, role = "user") => {
        const stored = f.blob(role, content);
        blobs.push(stored.hash);
        return stored.row;
    };

    const rows = [
        call(toolUseId, "Agent",
            { subagent_type: "security-reviewer", prompt: copy("assistant message.content[].input.prompt (Agent)"),
                description: copy("assistant message.content[].input.description (Agent)") },
            { subagent_type: "security-reviewer", prompt: copy("assistant wireToolInputs.<id>.prompt (Agent)"),
                description: copy("assistant wireToolInputs.<id>.description (Agent)") }),
        // A command of main that quotes the report: the row names no agent.
        { type: "call-started", toolUseId: "toolu_01EchoCall000000000001", name: "Bash", lastRowUuid: "u1", promptUuid: "u2",
            sessionId: f.SESSION_ID, timestamp: new Date(0).toISOString(),
            input: { command: `echo "${copy("call-started input.command")}"`, description: "Print a line" } },
        f.toolResult(toolUseId, [f.text(copy("user message.content[].content[].text (Agent result)"))], {
            toolUseResult: { status: "completed", agentId: id, agentType: "security-reviewer",
                prompt: copy("user toolUseResult.prompt"), description: copy("user toolUseResult.description"),
                content: [f.text(copy("user toolUseResult.content[].text"))],
                handbackReport: { toolUseId, text: copy("user toolUseResult.handbackReport.text") },
                reportPointer: { flagged: false, note: copy("user toolUseResult.reportPointer.note") },
                adviceNotes: [copy("user toolUseResult.adviceNotes[]")] } }),
        call(send, "SendMessage",
            { to: id, recipient: id, type: "message", message: messageInput("message"), content: messageInput("content"),
                summary: messageInput("summary") },
            { to: id, message: wired("message"), summary: wired("summary") }),
        f.toolResult(send, [f.text(copy("user message.content[].content[].text (SendMessage result)"))], {
            toolUseResult: { success: true, message: copy("user toolUseResult.message (SendMessage result)"),
                resumedAgentId: id } }),
        // Called by name, so only revivedAgentId says whose text comes back.
        call("toolu_01ReviveCall000000000001", "SendMessage", { to: "auditor", message: "status?" },
            { to: "auditor", message: "status?" }),
        f.toolResult("toolu_01ReviveCall000000000001", [f.text("Agent revived.")], {
            toolUseResult: { success: true, message: copy("user toolUseResult.message (revived agent)"),
                revivedAgentId: id } }),
        f.user(notice({ ...names, summary, result: SHORT.report }),
            { promptSource: "system", origin: { kind: "task-notification", producer: "agent" } }),
        ...SHORT.quotes.flatMap(({ marker, line }, i) => {
            const quote = `toolu_01ShortQuoteCall00000${i}`;
            return [f.assistant([f.toolUse(quote, "Bash", { command: "cat notes.txt" })]),
                f.toolResult(quote, `${marker}\n${line}`)];
        }),
        // A failed call: its result names no agent, only the call that did.
        call(failed, "SendMessage", { to: id, message: "status?" }, { to: id, message: "status?" }),
        f.toolResult(failed, [f.text(copy("user message.content[].content[].text (failed SendMessage result)"))],
            { isError: true, toolUseResult: "Error: the message was not delivered" }),
        f.user(note("user message.content (task-notification)"), { promptSource: "system",
            origin: { kind: "task-notification", producer: "agent" },
            reportPointer: { flagged: false, note: copy("user reportPointer.note") } }),
        f.user(notice({ summary: "A background agent finished", result: copy("user message.content (notice naming no agent)") }),
            { promptSource: "system" }),
        f.user(message("user message.content (agent-message)"), { isMeta: true,
            origin: peer({ name: copy("user origin.name"), body: copy("user origin.body"),
                handbackReportText: copy("user origin.handbackReportText") }) }),
        f.user(notice({ ...names, status: "failed", summary }), { promptSource: "system",
            origin: { kind: "task-notification", producer: "agent",
                failure: { message: copy("user origin.failure.message"),
                    details: copy("user origin.failure.details") } } }),
        { type: "queue-operation", operation: "enqueue", content: note("queue-operation content") },
        f.attachment(queued({ prompt: note("attachment:queued_command attachment.prompt"),
            reportPointer: { flagged: false, note: copy("attachment:queued_command attachment.reportPointer.note") } })),
        f.attachment(queued({ commandMode: "prompt", prompt: `<agent-message from="${id}">\nsee report\n</agent-message>`,
            origin: peer({ name: copy("attachment:queued_command attachment.origin.name"),
                body: copy("attachment:queued_command attachment.origin.body"),
                handbackReportText: copy("attachment:queued_command attachment.origin.handbackReportText"),
                failure: { message: copy("attachment:queued_command attachment.origin.failure.message"),
                    details: copy("attachment:queued_command attachment.origin.failure.details") } }) })),
        { ...f.attachment(queued({ prompt: notice(names) })),
            rendered: reminder(note("attachment:queued_command rendered[].content")),
            renderedInHumanTurn: reminder(note("attachment:queued_command renderedInHumanTurn[].content")) },
        { ...f.attachment({ type: "critical_system_reminder", content: note("attachment:critical_system_reminder attachment.content") }),
            rendered: reminder(note("attachment:critical_system_reminder rendered[].content")) },
        { ...f.attachment({ type: "hook_additional_context", toolUseID: toolUseId, hookEvent: "PostToolUse",
            content: [copy("attachment:hook_additional_context attachment.content[]")] }),
        rendered: reminder(copy("attachment:hook_additional_context rendered[].content")) },
        { ...f.attachment({ type: "hook_success", toolUseID: toolUseId, hookEvent: "PostToolUse", exitCode: 0,
            content: copy("attachment:hook_success attachment.content"),
            stdout: copy("attachment:hook_success attachment.stdout") }),
        rendered: reminder(copy("attachment:hook_success rendered[].content")) },
        { ...f.attachment({ type: "task_status", taskId: id, taskType: "local_agent", status: "completed",
            description: copy("attachment:task_status attachment.description"),
            deltaSummary: copy("attachment:task_status attachment.deltaSummary") }),
        rendered: reminder(`Task ${id} finished.\n${copy("attachment:task_status rendered[].content")}`) },
        blob([f.toolUse(toolUseId, "Agent", { prompt: copy("api-request-blob message.content[].input.prompt") })], "assistant"),
        blob([f.toolResultBlock(toolUseId, [f.text(copy("api-request-blob message.content[].content[].text"))])]),
        blob([f.text(note("api-request-blob message.content[].text (notice)"))]),
        blob(copy("api-request-blob message.content (no ID)")),
        f.shape("shape-excluded", [copy("api-request-shape shape.system[].text")], []),
        f.attachment({ type: "prompt_snapshot", systemTurns: false,
            systemPrompt: [copy("attachment:prompt_snapshot attachment.systemPrompt[]")] }),
    ];
    const later = f.blob("user", [f.text(copy("api-request-blob message.content[].text (later request)"))]);
    return [...rows, f.request("req_excluded", blobs, { shapeHash: "shape-excluded" }),
        f.assistant([f.text("Noted.")], { requestRef: "req_excluded" }),
        // A later request: it keeps the copies above and adds one.
        later.row, f.request("req_later", [later.hash], { shapeHash: "shape-excluded" }),
        f.assistant([f.text("Noted again.")], { requestRef: "req_later" })];
}

// An Agent call whose agent has no log: only its subagent_type says it is excluded.
function ghostRows({ id, toolUseId }) {
    const input = (place) => ({ subagent_type: "security-reviewer", description: "Check the winch", prompt: copy(place) });
    return [
        { ...f.assistant([f.toolUse(toolUseId, "Agent",
            input("assistant message.content[].input.prompt (Agent without a log)"))]),
        wireToolInputs: { [toolUseId]: input("assistant wireToolInputs.<id>.prompt (Agent without a log)") } },
        f.toolResult(toolUseId, [f.text(copy("user message.content[].content[].text (result of an Agent without a log)"))], {
            toolUseResult: { status: "completed", agentId: id,
                prompt: copy("user toolUseResult.prompt (Agent without a log)"),
                content: [f.text(copy("user toolUseResult.content[].text (Agent without a log)"))] } }),
    ];
}

// id: an excluded agent. toolUseId: its Agent call in this log. send: a SendMessage call ID.
function openerRows({ id, toolUseId, send }) {
    const own = (place) => copy(place, "b");
    const call = (callId, name, input, wired) =>
        ({ ...f.assistant([f.toolUse(callId, name, input)]), wireToolInputs: { [callId]: wired } });
    const stored = f.blob("user", own("api-request-blob message.content (no ID)"));
    return [
        call(toolUseId, "Agent",
            { subagent_type: "security-reviewer", prompt: own("assistant message.content[].input.prompt (Agent)"),
                description: own("assistant message.content[].input.description (Agent)") },
            { subagent_type: "security-reviewer", prompt: own("assistant wireToolInputs.<id>.prompt (Agent)") }),
        f.toolResult(toolUseId, [f.text(own("user message.content[].content[].text (Agent result)"))], {
            toolUseResult: { status: "completed", agentId: id, prompt: own("user toolUseResult.prompt"),
                content: [f.text(own("user toolUseResult.content[].text"))] } }),
        call(send, "SendMessage", { to: id, message: own("assistant message.content[].input.message (SendMessage)") },
            { to: id, message: own("assistant wireToolInputs.<id>.message (SendMessage)") }),
        f.toolResult(send, [f.text("Message sent.")], { toolUseResult: { success: true, resumedAgentId: id,
            message: own("user toolUseResult.message (SendMessage result)") } }),
        f.user(`<agent-message from="${id}">\n${own("user message.content (agent-message)")}\n</agent-message>`, {
            isMeta: true, origin: { kind: "peer", from: id, senderTaskId: id, body: own("user origin.body") } }),
        f.attachment({ type: "queued_command", commandMode: "task-notification",
            prompt: notice({ taskId: id, toolUseId, result: own("attachment:queued_command attachment.prompt") }) }),
        stored.row,
        f.request("req_opener", [stored.hash], { querySource: "agent", shapeHash: "shape1" }),
        f.assistant([f.text("Noted.")], { requestRef: "req_opener" }),
    ];
}

module.exports = { COPIES, LINES, excludedRows, openerRows, ghostRows, notice, SHORT };
