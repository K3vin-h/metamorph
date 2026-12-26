"use strict";
// Motion shows where a click took you. Only opacity, transform and clip-path; none for what a key or a rebuild
// caused, and only fades with reduced motion.
(() => {
    const page = globalThis.tracePage;
    const OUT = "cubic-bezier(.23,1,.32,1)", IN_OUT = "cubic-bezier(.77,0,.175,1)";
    const ROWS = 14; // rows that come in one after another; the rest are off the screen or come with the last
    const FADE_MS = 150;
    const less = matchMedia("(prefers-reduced-motion: reduce)");
    let byKey = false; // the last thing used was a key
    let isStill = false;
    let until = 0; // when the last zoom ends

    const used = (isKey) => () => {
        byKey = isKey;
        document.body.classList.toggle("key", isKey);
    };
    addEventListener("keydown", used(true), true);
    addEventListener("pointerdown", used(false), true);

    function move(node, from, to, duration, { easing = OUT, delay = 0, fill = "backwards" } = {}) {
        if (isStill || !node)
            return null;
        if (!less.matches)
            return node.animate([from, to], { duration, easing, delay, fill });
        if (from.opacity === undefined)
            return null;
        return node.animate([{ opacity: from.opacity }, { opacity: to.opacity }], { duration: FADE_MS, easing, fill });
    }

    const rise = (nodes) => nodes.slice(0, ROWS).forEach((node, i) =>
        move(node, { opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }, 180, { delay: i * 30 }));
    const wipe = (node) => move(node, { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }, 280, { easing: IN_OUT });

    // New rows on the left: they fade in one after another, and their bars grow.
    function enter(info) {
        rise([...info.querySelectorAll(".r")]);
        [...info.querySelectorAll(".fill")].forEach((node, i) =>
            move(node, { transform: "scaleX(0)" }, { transform: "none" }, 260, { delay: 60 + Math.min(i, ROWS) * 30 }));
        wipe(info.querySelector(".line"));
    }

    // Draws without any motion.
    function still(run) {
        isStill = true;
        try {
            run();
        }
        finally {
            isStill = false;
        }
    }
    // A rebuild waits for a zoom to end, so it doesn't cut it off.
    const zooms = (ms) => { until = isStill ? 0 : performance.now() + ms; };
    async function zoomed() {
        for (let left; (left = until - performance.now()) > 0;)
            await new Promise((resolve) => { setTimeout(resolve, left); });
    }

    page.motion = { IN_OUT, less, move, rise, wipe, enter, still, zooms, zoomed, isByKey: () => byKey };
})();
