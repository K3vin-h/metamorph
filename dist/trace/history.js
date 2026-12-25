"use strict";

// Which saved sessions loaded each skill and called each tool. null: no history.
// Nothing is saved yet; the run records of a later release will be read here.
function loadHistory() {
    return null;
}

module.exports = { loadHistory };
