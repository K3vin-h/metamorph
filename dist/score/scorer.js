"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scoreTarget = scoreTarget;
const security_js_1 = require("../security.js");
// Keywords that suggest a section's content is being exercised
const SECTION_KEYWORDS = {
    "security": ["security", "auth", "secret", "permission", "credential"],
    "testing": ["test", "spec", "coverage", "assert", "tdd"],
    "review": ["review", "lint", "check", "audit", "verify"],
    "rollback": ["rollback", "restore", "undo", "revert"],
    "setup": ["setup", "install", "configure", "init", "bootstrap"],
    "usage": ["when to use", "use when", "usage", "trigger", "invoke"],
    "output": ["output", "result", "response", "return", "format"],
    "steps": ["step", "process", "workflow", "procedure", "how"],
    "rules": ["rule", "must", "never", "always", "constraint", "guideline"],
};
// Canonical tool name for matching: case-insensitive, ignores permission-style arguments "Bash(git:*)".
const normTool = (t) => String(t).toLowerCase().replace(/\(.*$/, "").trim();
function computeSectionScore(sections, _rawContent, usedTools) {
    if (sections.length === 0)
        return { score: 100, deadSections: [] };
    const deadSections = [];
    const usedToolsLower = usedTools.map((t) => t.toLowerCase());
    let hitCount = 0;
    for (const section of sections) {
        const headingText = section.replace(/^#+\s*/, "").toLowerCase();
        let hit = false;
        // Check if any section keyword category matches used tools
        for (const [, keywords] of Object.entries(SECTION_KEYWORDS)) {
            if (keywords.some((kw) => headingText.includes(kw))) {
                if (usedToolsLower.some((t) => keywords.some((kw) => t.includes(kw)))) {
                    hit = true;
                    break;
                }
            }
        }
        if (hit) {
            hitCount++;
        }
        else {
            deadSections.push(section);
        }
    }
    const score = (hitCount / sections.length) * 100;
    return { score, deadSections };
}
function scoreTarget(data, totals, config, kind) {
    const { id, path, invocations, sections, rawContent, loads, applied, mistakePatterns } = data;
    // declaredTools === null: frontmatter had a tools key we could not parse (unknown, not "none").
    // usedTools null/undefined: no tool-call evidence exists for this target (e.g. skills).
    const declaredKnown = Array.isArray(data.declaredTools);
    const declaredTools = declaredKnown ? data.declaredTools : [];
    const toolEvidence = Array.isArray(data.usedTools);
    const usedTools = toolEvidence ? data.usedTools : [];
    const readMode = config.read.transcripts;
    // Invocation score (40%)
    // ?? 0 guards corrupted analysis input — Math.max(1, undefined) is NaN
    const totalRuns = kind === "agent" ? Math.max(1, totals.agentRuns ?? 0) : Math.max(1, totals.skillLoads ?? 0);
    const invocationScore = Math.min(100, (invocations / totalRuns) * 100 * 5); // *5 so ~20% usage = 100
    // Tool usage score (30%)
    // Unique intersection of declared and used, over unique declared; unrelated used tools never count.
    const declaredSet = new Set(declaredTools.map(normTool).filter(Boolean));
    const usedSet = new Set(usedTools.map(normTool));
    const toolScore = declaredSet.size === 0
        ? 100
        : Math.max(0, Math.min(100, ([...declaredSet].filter((t) => usedSet.has(t)).length / declaredSet.size) * 100));
    // Section coverage score (20%)
    const { score: sectionScore, deadSections } = computeSectionScore(sections, rawContent, usedTools);
    // Skill apply score (10%) — only meaningful for skills
    const skillApplyScore = kind === "skill" ? (loads === 0 ? 100 : (applied / loads) * 100) : 100;
    // Components we cannot evaluate (unknown declared tools, no tool evidence) are left out and
    // the remaining weights renormalized, instead of being awarded a free 100.
    const parts = [[invocationScore, 0.4], [skillApplyScore, 0.1]];
    if (declaredKnown && toolEvidence)
        parts.push([toolScore, 0.3]);
    if (toolEvidence)
        parts.push([sectionScore, 0.2]);
    const weightSum = parts.reduce((s, [, w]) => s + w, 0);
    const combined = Math.round(parts.reduce((s, [v, w]) => s + v * w, 0) / weightSum);
    // Generate flags
    const flags = [];
    if (invocations === 0) {
        flags.push({ type: kind === "skill" ? "never-applied-skill" : "never-invoked-agent", confidence: "high" });
    }
    else if (combined < config.flagThreshold) {
        flags.push({ type: "rarely-used-agent", confidence: "low" });
    }
    else if (combined >= 80) {
        flags.push({ type: "hot-path", confidence: "high" });
    }
    for (const tool of toolEvidence ? declaredTools : []) {
        if (!usedSet.has(normTool(tool))) {
            // In redacted/off mode we can't see subagent tool calls, so tool-usage flags are uncertain
            const toolConfidence = readMode === "full" ? "high" : "low";
            flags.push({
                type: "unused-tool",
                target: tool,
                confidence: toolConfidence,
                evidence: readMode === "full" ? "observed-non-use" : "no-evidence",
            });
        }
    }
    // Only flag dead sections when we have enough invocations to be confident.
    // With fewer invocations the section keyword matching produces too many false positives.
    if (invocations >= 5 && toolEvidence) {
        for (const section of deadSections) {
            // "dead-section" (high confidence) only in full mode where we can see tool call content.
            // In redacted/off mode, section coverage is a heuristic — always low confidence.
            const type = readMode === "full" ? "dead-section" : "low-confidence-dead-section";
            // Section activity is a keyword heuristic over tool names: never better than low confidence,
            // and a miss means "no evidence of use", not observed non-use.
            flags.push({ type, section, confidence: "low", evidence: "no-evidence" });
        }
    }
    if (kind === "skill" && loads > 0 && applied === 0) {
        flags.push({ type: "never-applied-skill", confidence: "high" });
    }
    const mistakeCount = (mistakePatterns ?? []).reduce((s, p) => s + p.count, 0);
    if (mistakeCount >= 2) {
        flags.push({ type: "recurring-mistakes", confidence: mistakeCount >= 4 ? "high" : "low" });
    }
    // Build flagged section text (only for flagged sections, to keep analysis.json compact)
    const flaggedSectionText = {};
    for (const flag of flags) {
        if (flag.section) {
            const sectionContent = extractSectionContent(rawContent, flag.section);
            if (sectionContent) {
                flaggedSectionText[flag.section] = (0, security_js_1.scrubSecrets)(sectionContent);
            }
        }
    }
    return {
        id,
        path,
        score: Math.max(0, Math.min(100, combined)),
        invocations,
        declaredTools,
        usedTools,
        ...(declaredKnown ? {} : { declaredToolsKnown: false }),
        ...(toolEvidence ? {} : { toolEvidence: false }),
        flags,
        ...(Object.keys(flaggedSectionText).length > 0 ? { flaggedSectionText } : {}),
    };
}
function extractSectionContent(content, sectionHeading) {
    const lines = content.split("\n");
    const headingLevel = (sectionHeading.match(/^#+/) ?? [""])[0].length;
    let inSection = false;
    const sectionLines = [];
    for (const line of lines) {
        if (line.trim() === sectionHeading.trim()) {
            inSection = true;
            sectionLines.push(line);
            continue;
        }
        if (inSection) {
            const level = (line.match(/^#+/) ?? [""])[0].length;
            if (level > 0 && level <= headingLevel)
                break;
            sectionLines.push(line);
        }
    }
    return sectionLines.join("\n").trim();
}
//# sourceMappingURL=scorer.js.map