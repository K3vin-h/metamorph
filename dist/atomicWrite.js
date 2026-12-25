"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.atomicWrite = atomicWrite;
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// Write to a random sibling temp opened with "wx" (never follows or truncates a pre-planted
// file/symlink), fsync, then rename over the target. An existing target's mode is preserved and
// opts.mode overrides; a brand-new file gets 0o666 filtered by the umask.
function atomicWrite(targetPath, content, opts = {}) {
    let mode = opts.mode;
    if (mode === undefined) {
        try {
            mode = fs.statSync(targetPath).mode & 0o7777;
        }
        catch { /* new file: umask decides */ }
    }
    const tmp = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${crypto.randomBytes(8).toString("hex")}.tmp`);
    let fd;
    try {
        fd = fs.openSync(tmp, "wx", mode === undefined ? 0o666 : mode);
        if (mode !== undefined)
            fs.fchmodSync(fd, mode); // open() mode is masked by umask
        fs.writeFileSync(fd, content, "utf8"); // loops on short writes
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        opts.beforeRename?.(); // may throw to leave the target as it is
        fs.renameSync(tmp, targetPath);
    }
    catch (err) {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            }
            catch { /* ignore */ }
        }
        try {
            fs.unlinkSync(tmp);
        }
        catch { /* ignore */ }
        throw err;
    }
    // Best-effort: persist the rename itself (unsupported on some platforms)
    try {
        const dfd = fs.openSync(path.dirname(targetPath), "r");
        try {
            fs.fsyncSync(dfd);
        }
        finally {
            fs.closeSync(dfd);
        }
    }
    catch { /* ignore */ }
}
//# sourceMappingURL=atomicWrite.js.map
