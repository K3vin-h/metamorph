"use strict";
/** Normalize Claude Code transcript JSONL lines (legacy + nested message format). */
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeTranscriptLine = normalizeTranscriptLine;
exports.contentBlocks = contentBlocks;
function isRecord(v) {
    return typeof v === "object" && v !== null;
}
// Codex sends tool arguments as a JSON string; anything that is not a JSON object becomes {}
function parseArguments(args) {
    if (isRecord(args) && !Array.isArray(args))
        return args;
    if (typeof args !== "string")
        return {};
    try {
        const v = JSON.parse(args);
        return isRecord(v) && !Array.isArray(v) ? v : {};
    }
    catch {
        return {};
    }
}
function normalizeTranscriptLine(raw) {
    if (!isRecord(raw))
        return null;
    const timestamp = typeof raw.timestamp === "string" ? raw.timestamp : new Date().toISOString();
    if (raw.type === "user" && isRecord(raw.message)) {
        const msg = raw.message;
        return {
            lineType: "user",
            role: typeof msg.role === "string" ? msg.role : "user",
            content: msg.content,
            timestamp,
        };
    }
    if (raw.type === "assistant" && isRecord(raw.message)) {
        const msg = raw.message;
        return {
            lineType: "assistant",
            role: typeof msg.role === "string" ? msg.role : "assistant",
            content: msg.content,
            timestamp,
        };
    }
    // Codex: { timestamp, type: "response_item", payload: { role, content } }
    if (raw.type === "response_item" && isRecord(raw.payload)) {
        const p = raw.payload;
        if ((p.role === "user" || p.role === "assistant") && typeof p.role === "string") {
            return { lineType: p.role, role: p.role, content: p.content, timestamp };
        }
        // Codex native tool calls become the canonical Claude tool_use / tool_result blocks
        if (p.type === "function_call" && typeof p.name === "string") {
            return {
                lineType: "assistant",
                role: "assistant",
                content: [{ type: "tool_use", id: typeof p.call_id === "string" ? p.call_id : undefined, name: p.name, input: parseArguments(p.arguments) }],
                timestamp,
            };
        }
        // Newer Codex builds send apply_patch as a custom tool call with the patch text as `input`
        if (p.type === "custom_tool_call" && p.name === "apply_patch" && typeof p.input === "string") {
            return {
                lineType: "assistant",
                role: "assistant",
                content: [{ type: "tool_use", id: typeof p.call_id === "string" ? p.call_id : undefined, name: "apply_patch", input: { input: p.input } }],
                timestamp,
            };
        }
        if (p.type === "function_call_output") {
            const out = typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? "");
            return {
                lineType: "user",
                role: "user",
                content: [{ type: "tool_result", tool_use_id: typeof p.call_id === "string" ? p.call_id : undefined, content: out }],
                timestamp,
            };
        }
    }
    if (typeof raw.role === "string") {
        // Cursor format: { role, message: { content } } — fall back to message.content
        const content = isRecord(raw.message) ? raw.message.content : raw.content;
        return {
            lineType: raw.role,
            role: raw.role,
            content,
            timestamp,
        };
    }
    return null;
}
function contentBlocks(content) {
    if (!Array.isArray(content))
        return [];
    return content.filter(isRecord);
}
//# sourceMappingURL=transcriptLine.js.map