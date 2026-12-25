"use strict";
// Logs repeat themselves: most texts of a session arrive more than once, and the scrub depends on the text alone.
// What is kept is where it hid something, under a salted hash of the text: never the text itself.
const { createHash, randomBytes } = require("node:crypto");

const SALT = randomBytes(32);
const MARKED = "[REDACTED]";
const CAP = 300000; // entries and places together
const LONGEST = 1e6;

const rebuild = (text, places) => {
    let out = "";
    let done = 0;
    for (let i = 0; i < places.length; i += 2) {
        out += text.slice(done, places[i]) + MARKED;
        done = places[i + 1];
    }
    return out + text.slice(done);
};

// the places of the text that the output replaced; null when they cannot be told
function placesOf(text, out) {
    const parts = out.split(MARKED);
    if (parts.length < 2 || !text.startsWith(parts[0]))
        return null;
    const places = [];
    let at = parts[0].length;
    for (let i = 1; i < parts.length; i++) {
        const last = i === parts.length - 1;
        const next = last ? text.length - parts[i].length : parts[i] === "" ? at : text.indexOf(parts[i], at + 1);
        if (next < at || !text.startsWith(parts[i], next))
            return null;
        places.splice(places.length, 0, at, next);
        at = next + parts[i].length;
    }
    return rebuild(text, places) === out ? places : null;
}

function remember(scrub) {
    const kept = new Map();
    let size = 0;
    return (text) => {
        if (text.length > LONGEST)
            return scrub(text);
        // utf16le: two texts that differ only in half a character stay two
        const key = createHash("sha256").update(SALT).update(text, "utf16le").digest("base64");
        const known = kept.get(key);
        if (known !== undefined)
            return known === 0 ? text : rebuild(text, known);
        const out = scrub(text);
        const places = out === text ? 0 : placesOf(text, out);
        if (places !== null) {
            size += 1 + (places === 0 ? 0 : places.length);
            if (size > CAP) {
                kept.clear();
                size = 0;
            }
            kept.set(key, places);
        }
        return out;
    };
}

module.exports = { remember };
