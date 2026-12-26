"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.logHookError = logHookError;
exports.isNodeError = isNodeError;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const security_js_1 = require("./security.js");
const MAX_LOG_BYTES = 256 * 1024;
const KEEP_LINES = 100;
// Forms that scrubSecrets does not know. For this log only: here hiding too much costs little, and the parked text
// filter shares scrubSecrets. Every repeat that can fail is bounded, so a long message takes no longer per character.
const LABEL = String.raw`(?:passw(?:or)?d|pwd(?!["'\\]{0,4}\s{0,3}=\s{0,3}\/)|passphrase|(?<![a-z])pass|secret(?:[ _-]?access)?(?:[ _-]?key)?|token`
    + String.raw`|(?:api|access|account|private)[ _-]?key|_auth|(?<![a-z])sig(?:nature)?)`;
const VALUE = String.raw`(?:(?:bearer|basic)[ \t]{1,10})?(?:\\{0,3}"(?:[^"\\\n]|\\.)+"?|\\{0,3}'(?:[^'\\\n]|\\.)+'?|\S{4,})`;
const LOG_PATTERNS = [
    // The user and password of an address, up to the last "@"; a port and a path are not one
    [/(?<=:\/\/)(?:[^\s\/:@"']{20,200}|[^\s\/:@]{0,200}:(?!\d{1,5}(?:[\/?#]|$))\S{1,500})(?=@)/g, "[REDACTED]"],
    // Headers, to the end of the line
    [/((?:authorization|cookie)["'\\]{0,4}\s{0,3}[:=])[^\r\n]+/gi, "$1[REDACTED]"],
    [/\b((?:[Bb]asic|BASIC)[ \t]{1,10})(?=[A-Za-z0-9+\/]{1,400}[A-Z0-9=])[A-Za-z0-9+\/]{12,}={0,2}/g, "$1[REDACTED]"],
    // A name that says secret, then "=" or ":", then its value. Before ":" only the bare name counts, as in a sentence.
    [new RegExp(String.raw`(${LABEL}(?:[\w-]{0,40}["'\\]{0,4}\s{0,3}=|s?["'\\]{0,4}\s{0,3}:)\s{0,3})${VALUE}`, "gi"), "$1[REDACTED]"],
    // How tokens begin. With a digit, or names like "xai-helper-for-big-projects" go too.
    [/(?<![A-Za-z0-9_-])(?:gsk_|xai-|pplx-|r8_|sb_secret_|pypi-|do[opr]_v1_|dp\.[a-z]{2,5}\.|gl(?:rt|dt|ptt|cbt|ft|soat|agent)-|ya29\.|shp(?:at|ss|ca|pa)_|sntry[su]_|hv[sbr]\.|ntn_|ATATT|ATCTT|xoxe[.-]|dckr_pat_|ABSK|dapi(?=[a-f0-9]{32}))(?=[A-Za-z_.-]{0,60}\d)[A-Za-z0-9._+\/=-]{20,}/g, "[REDACTED]"],
    // Telegram bots, Azure apps
    [/(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])|(?<![\w.~-])[\w.~-]{3}\dQ~[\w.~-]{31,34}/g, "[REDACTED]"],
];
// First what these would cut in two. Then these: scrubSecrets can take the end of a name for a key, and then the value
// after it stays.
const scrub = (text) => (0, security_js_1.scrubSecrets)(LOG_PATTERNS.reduce((t, [pattern, to]) => t.replace(pattern, to), (0, security_js_1.scrubWhole)(text)));
function logHookError(pluginRoot, context, err) {
    const msg = `[${new Date().toISOString()}] ${context}: ${scrub(err instanceof Error ? err.message : String(err))}\n`;
    try {
        const logPath = path.join(pluginRoot, "data", "hook-errors.log");
        fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
        try {
            const { mode, size } = fs.statSync(logPath);
            // Older versions made it readable by other accounts
            if (mode & 0o077) {
                try {
                    fs.chmodSync(logPath, 0o600);
                }
                catch {
                    // Another account's file, or a disk without modes: it is still trimmed.
                }
            }
            if (size > MAX_LOG_BYTES) {
                const tail = fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).slice(-KEEP_LINES);
                fs.writeFileSync(logPath, tail.join("\n") + "\n", "utf8");
            }
        }
        catch {
            // No log yet (or unreadable) — append below.
        }
        fs.appendFileSync(logPath, msg, { encoding: "utf8", mode: 0o600 });
    }
    catch {
        try {
            process.stderr.write(`[metamorph] ${msg}`);
        }
        catch {
            // Last resort — hooks must never throw
        }
    }
}
function isNodeError(err, code) {
    return typeof err === "object" && err !== null && "code" in err && err.code === code;
}
//# sourceMappingURL=hookErrors.js.map