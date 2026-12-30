"use strict";
// Passed or failed from the runner's own summary. A "passed" the output can't prove is the failure these tests are for.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { planOf, verdict } = require("../dist/trace/checkResult.js");
const { checksOf, readLog } = require("../dist/trace/factsLog.js");
const { cpuTimed } = require("./_setup.js");

const kindsOf = (text) => [...new Set(checksOf(text).map((c) => c.kind))];
// What the output says of the command's check of a kind.
const of = (command, output, { kind = "test", failed = false } = {}) =>
    verdict(planOf(command, kindsOf).get(kind)?.[0], output, failed);
const all = (cases, expected, options) => {
    for (const [command, output] of cases)
        assert.strictEqual(of(command, output, options), expected, `${command} -> ${JSON.stringify(output.slice(0, 200))}`);
};

const node = (pass, fail, cancelled = 0, mark = "ℹ") =>
    `${mark} tests ${pass + fail}\n${mark} pass ${pass}\n${mark} fail ${fail}\n${mark} cancelled ${cancelled}\n${mark} skipped 0\n`;
const OK = node(5, 0);
const PIPED = "cd /a && npm test 2>&1 | tail -25";
const vitest = (tests, files = "      Test Files  2 passed (2)\n") => `${files}      Tests  ${tests}\n   Duration  1.2s\n`;
const jest = (tests, suites = "1 passed, 1 total") => `Test Suites: ${suites}\nTests:       ${tests}\nTime: 1 s\n`;
const unit = (last, ran = 3) => `...\n----\nRan ${ran} tests in 0.001s\n\n${last}\n`;
const playwright = (running, lines) => `Running ${running} tests using 4 workers\n\n${lines}\n`;

const block = (pass, fail = 0, mark = "ℹ") => ["tests " + (pass + fail), "suites 0", "pass " + pass, "fail " + fail,
    "cancelled 0", "skipped 0", "todo 0", "duration_ms 41.5"].map((line) => `${mark} ${line}\n`).join("");
const FULL = block(5);
const counts = (...lines) => lines.map((line) => `ℹ ${line}\n`).join("");

test("a runner's own summary says that it passed", () => {
    all([
        [PIPED, OK],
        ["node --test tests/a.js 2>&1 | tail -8", block(5, 0, "#")],
        ["node --test tests/a.js | grep -E '^ℹ (pass|fail|cancelled)|^✖'", counts("pass 5", "fail 0", "cancelled 0")],
        // No "cancelled" line: every test is accounted for.
        ["npm test | grep -E '^(ℹ (tests|pass|fail)|✖)'", counts("tests 5", "pass 5", "fail 0")],
        ["npm test | grep -E '^(ℹ (tests|pass|fail|skipped|todo)|✖)' | head -5", counts("tests 8", "pass 5", "fail 0", "skipped 2", "todo 1")],
        ["node --test | head -30", OK],
        ["npm test -s | sort -u | cut -c1-200", OK],
        ["npm test 2>&1 | tail -8", "\x1b[34mℹ pass 3\x1b[39m\n\x1b[34mℹ fail 0\x1b[39m\nℹ cancelled 0\n"],
        ["npx vitest run | tail -5", vitest("11 passed | 1 skipped (12)")],
        ["npx jest | grep -E 'Tests|Suites'", jest("12 passed, 12 total")],
        ["pytest -q | tail -3", "....\n12 passed in 0.12s\n"],
        ["python3 -m pytest | tail -1", "=================== 12 passed, 2 warnings in 1.20s ===================\n"],
        ["python3 -m unittest discover 2>&1 | tail -5", unit("OK (skipped=1)")],
        ["npx playwright test | tail -20", playwright(12, "  1 skipped\n  11 passed (3.2s)")],
        ["bun test 2>&1 | tail -6", " 3 pass\n 1 skip\n 0 fail\nRan 4 tests across 1 file. [9.00ms]\n"],
        ["npm test > /tmp/t.log 2>&1; tail -25 /tmp/t.log", OK],
        ["npm test > t.log 2>&1; grep -E '^ℹ|^✖' t.log | tail -9", OK],
        ["cd a; npm test 2>&1 | tail -9; echo \"exit $\{PIPESTATUS[0]}\"; git status --short | head", OK],
        ["npm test 2>&1 | tail -9; npm run -s lint 2>&1 | tail -3", OK],
        ["python3 - <<'EOF'\nprint('npm test')\nEOF\nnpm test 2>&1 | tail -25", OK],
        ["cat > a.js <<-X\n\tnpm test || true\n\tX\nnode --test a.js | tail -8", OK],
        ["npm test 2>&1 | tail; git diff --stat; node make.js $(date); sed -i '' s/a/b/ a.md", OK],
        ["git status; for f in a b; do wc -l $f; done; cd docs && npm test | tail -20; npm run validate", OK],
        ["node --test a.js; grep -n x src/a.js; cat package.json; grep foo | head", OK],
        ["npm test > /tmp/t.log 2>&1; python3 fix.py; tail -20 /tmp/t.log", OK],
        ["node --test a.js &> out.txt\ncat out.txt | tail -30; npm run validate", OK],
        ["cd a && export CI=1 && npm test 2>&1 | tail -9 || echo no", OK],
        ["python3 x.py; node --test a.js 2>&1 | tee t.log | tail -9", OK],
        // Had the first command failed, there would be no summary to see.
        ["python3 x.py && npm test 2>&1 | tail -9", OK],
        ["python3 x.py || npm test | tail", OK],
        // Side by side, and in plain groups.
        ["(npm run lint 2>&1 | tail -4) & (npm test 2>&1 | grep -E '^(ℹ (tests|pass|fail)|✖)') & (npm run build | tail -1) & wait", counts("tests 5", "pass 5", "fail 0")],
        ["(cd a && npm test) | tail", OK], ["{ cd a; npm test 2>&1; } | tail -20; git status --short", OK],
        ["((cd a && npm test | tail -9); python3 x.py) | cat", OK], ["npm test | tail & python3 x.py", OK],
        ["git commit -qm x && wc -l a.js && npm test 2>&1 | grep -E '^(ℹ (tests|pass|fail)|✖)'", counts("tests 5", "pass 5", "fail 0")],
    ], true);
});

// As node 26 prints it when an after() of a describe() throws: exit status 1, and no count says so.
test("a failed hook of a suite, which node counts nowhere, is no pass", () => {
    const summary = (mark) => ["tests 1", "suites 1", "pass 1", "fail 0", "cancelled 0", "skipped 0", "todo 0"].map((l) => `${mark} ${l}\n`).join("");
    const spec = "▶ d\n  ✔ a (0.3ms)\n✖ d (0.7ms)\n" + summary("ℹ") + "\n✖ failing tests:\n\n✖ d (0.7ms)\n  Error: x\n";
    const only = (output, pattern) => output.split("\n").filter((line) => pattern.test(line)).join("\n");
    all([
        ["node --test a.js 2>&1 | grep -E '^ℹ (tests|pass|fail|cancelled)'", only(spec, /^ℹ (tests|pass|fail|cancelled)/)],
        ["npm test 2>&1 | grep '^ℹ'", only(spec, /^ℹ/)], ["npm test | grep -E '^(ℹ (tests|pass|fail)|✖)'", only(spec, /^(ℹ (tests|pass|fail)|✖)/)],
        ["npm test | grep -vE '✖|x'", only(spec, /^ℹ/)], ["npm test | sort | uniq -d | tail -9", summary("ℹ")],
        // These name the mark, and still drop its line.
        ["npm test | grep -E '^ℹ (tests|pass|fail|cancelled|✖)'", only(spec, /^ℹ (tests|pass|fail|cancelled)/)],
        ["npm test | grep -E '^(ℹ (pass|fail|cancelled)|✖) [0-9]'", only(spec, /^ℹ (pass|fail|cancelled)/)],
        ["npm test | grep -E '^ℹ|^✖$'", only(spec, /^ℹ/)], ["npm test | grep -E '^ℹ|(✖)(x)'", only(spec, /^ℹ/)], ["npm test | grep -E '^ℹ|^[✖|x]y'", only(spec, /^ℹ/)], ["npm test | head -10 | tail -7", summary("ℹ")],
        ["node --test a.js > t.log 2>&1; grep -E '^ℹ' t.log", only(spec, /^ℹ/)], ["node --test a.js | tail -20", spec],
        ["node --test --test-reporter=tap a.js | tail -n 8", summary("#")], ["node --test --test-reporter=tap a.js", "not ok 1 - d\n" + summary("#")],
    ], null);
    // It would show here, or there is no suite.
    all([["npm test | grep -E '^✖|^ℹ'", summary("ℹ")], ["npm test | grep -E '^(✖)|^ℹ|Error'", summary("ℹ")],
        ["npm test | grep -E '^(✖|ℹ (tests|pass|fail|cancelled))|Error'", summary("ℹ")], ["npm test | grep -E '(✖|^ℹ (tests|pass|fail|cancelled))'", summary("ℹ")],
        ["npm test | grep -E '^(ℹ (tests|pass|fail)|✖)'", counts("tests 5", "pass 5", "fail 0")], ["npm test | grep -E '^ℹ'", FULL],
        ["node --test --test-reporter=tap a.js | cat", summary("#")], ["npm test | tail -20", summary("ℹ")]], true);
});

test("a failure or a cancelled test says that it failed", () => {
    all([
        [PIPED, node(4, 1)],
        ["node --test | tail", node(5, 0, 2, "#")],
        ["npm test | grep -E '^ℹ (pass|fail)'", counts("pass 3", "fail 2")],
        ["python3 x.py; npm test | tail -20", block(3, 1)],
        ["npx vitest run | tail -5", vitest("1 failed | 11 passed (12)")],
        ["npx vitest run | tail -5", vitest("12 passed (12)", " Test Files  1 failed | 2 passed (3)\n")],
        ["npx jest | tail -5", jest("1 failed, 11 passed, 12 total")],
        ["npx jest | tail -5", jest("3 passed, 3 total", "1 failed, 1 passed, 2 total")],
        ["pytest | tail -1", "===== 1 failed, 11 passed in 1.20s =====\n"],
        ["pytest -q | tail -1", "3 passed, 1 error in 0.50s\n"],
        ["python3 -m unittest 2>&1 | tail -3", unit("FAILED (failures=1, skipped=1)")],
        ["npx playwright test | tail -20", "  1 failed\n    a.spec.ts:3 x\n  11 passed (3.2s)\n"],
        ["bun test | tail", " 1 pass\n 1 fail\nRan 2 tests across 1 file. [9.00ms]\n"],
    ], false);
});

test("a summary that is partial, unproven or doubled says nothing", () => {
    all([
        ["npm test | head -20", counts("tests 5", "pass 5")],
        ["npm test | grep pass", counts("pass 5")],
        ["npm test | grep fail", counts("fail 0")],
        ["npm test | grep -E '^ℹ (pass|fail)'", counts("pass 5", "fail 0")],
        ["npm test | grep -E '^ℹ (tests|pass|fail)'", counts("tests 6", "pass 5", "fail 0")],
        ["npm test | tail -1", "ℹ duration_ms 4\n"],
        ["node --test | tail", node(0, 0)],
        ["npm test | sort", counts("cancelled 0", "fail 0", "pass 5", "tests 5")],
        // A test's own output, at the start of a line, beside the real summary.
        ["node --test | tail -30", "# pass 5\nℹ pass 5\n# fail 0\n✔ x\n" + node(1, 0)],
        ["node --test | tail -30", "    # pass 5\n    # fail 0\n    # cancelled 0\n"],
        ["npm test | tail -40", OK + node(3, 0)],
        ["npm test | tail -40", node(3, 1) + OK],
        ["npx vitest run | tail -2", "      Tests  12 passed (12)\n   Duration 1s\n"],
        ["npx vitest run | grep -E 'Test|Tests'", vitest("12 passed (12)")],
        ["npx vitest run > t.log 2>&1; cat t.log | grep Test", vitest("12 passed (12)")],
        ["npx vitest run | tail", vitest("12 passed (12)") + "     Errors  1 error\n"],
        ["npx vitest run | tail", vitest("11 passed (12)")],
        ["npx jest | grep Tests:", "Tests:       12 passed, 12 total\n"],
        ["pytest | tail", "collected 12 items\n"],
        ["pytest | tail", "===== 3 skipped in 0.1s =====\n"],
        ["python3 -m unittest | grep OK", "OK\n"],
        ["python3 -m unittest | grep Ran; echo OK", "Ran 3 tests in 0.001s\nOK\n"],
        ["python3 -m unittest | tail", unit("OK (skipped=3)")],
        ["npx playwright test | tail -1", "  11 passed (3.2s)\n"],
        ["npx playwright test | grep passed", playwright(11, "  11 passed (3.2s)")],
        ["npx playwright test | tail", playwright(12, "  11 passed (3.2s)")],
        ["bun test | grep pass", " 3 pass\n"],
        ["bun test | tail", " 3 pass\n 0 fail\nRan 4 tests across 1 file. [9.00ms]\n"],
        [PIPED, OK + "npm error Lifecycle script failed with error:\n"],
        [PIPED, OK + " ELIFECYCLE  Test failed.\n"],
        [PIPED, "... [12000 characters truncated] ...\n" + OK],
        [PIPED, "<persisted-output>\nPreview (first 2KB):\n" + OK],
        [PIPED, OK + "x\n".repeat(600000)],
        ["node --test | tail", jest("3 passed, 3 total")],
        ["npm test | tail", OK + jest("3 passed, 3 total")],
        ["go test ./... | tail", OK],
        ["node --test --experimental-test-coverage | tail", OK],
        // What a later step printed counts against it, as do the lines around a failure.
        [PIPED, OK + "a.ts(1,2): error TS2304: x\n"],
        [PIPED, OK + "✖ 2 problems (1 error, 1 warning)\n"],
        [PIPED, OK + "start of coverage report\n"],
        [PIPED, OK + "✖ a test\n"],
        [PIPED, OK + "      at f (a.js:1:2)\n"],
        [PIPED, "(eval):cd:1: no such file or directory: docs\n" + OK],
    ], null);
});

test("a command that may show another run's summary, or none of its own, says nothing", () => {
    const refused = [
        // A saved output or history could be what shows, above all when the check ended before its summary.
        ...["cat old.log", "tail -50 other.log", "head -20 NOTES.md", "grep pass notes.txt", "sed -n 1,20p out",
            "awk /pass/ run.out", "git show HEAD~1", "git -C x log -3", "cat < old.log", "echo \"$(cat old.log)\"",
            "cat $LOG", "grep -r pass .", "rg pass", "ls | xargs cat", "find . -name '*.log' -exec cat {} +",
            "for f in *.log; do cat $f; done", "diff a.log b.log", "<old.log cat", "timeout 5 cat old.log",
            "while read l; do echo \"$l\"; done < old.log", "gh run view 1 --log", "docker logs x", "ssh host cat old.log",
            "tmux capture-pane -p", "cd \"$(cat dir)\""].map((other) => other + "; npm test | tail -20"),
        // Something else than whole lines of the check's output would reach the result, or nothing of it.
        "npm test | tail -5 old.log", "npm test | grep -r pass .", "npm test | grep \"$PATTERN_AND_FILE\"",
        "npm test | sed 's/fail 1/fail 0/'", "npm test | tr 1 0", "npm test | cut -c3-", "npm test | tail -c 40",
        "npm test | grep -o 'pass.*'", "npm test | grep -c pass", "npm test | awk '{print}'", "npm test | wc -l",
        "npm test > t.log", "npm test >> t.log; tail t.log", "npm test > t.log; python3 x.py > t.log; tail t.log",
        "npm test > t.log && tail t.log", "npm test > t.log; cd b; tail t.log", "npm test > t.log; tail other.log",
        "cat t.log; npm test > t.log; tail t.log", "npm test 2>/dev/null | tail",
        // The check may not have run, or may still be running, or may be one of several.
        "python3 x.py && npm test > t.log; tail t.log",
        "set -e; python3 x.py; npm test > t.log; tail t.log",
        "grep -q x && npm test > t.log; tail t.log", "npm test > t.log & sleep 1; tail t.log", "(npm test > t.log); tail t.log",
        "npm test > t.log & wait; tail t.log", "python3 x.py || npm test > t.log; tail t.log",
        "(npm test) | wc -l", "(npm test; ls) > t.log", "(npm test | tail; cat old.log) & wait", "(npm test) | python3 x.py",
        "x=(npm test)", "(for d in a b; do npm test; done) | tail", "for d in a b; do npm test; done | tail", "while true; do npm test | tail; done",
        "if python3 x.py; then npm test; fi", "f() { npm test; }; python3 x.py", "npm test --workspaces | tail",
        "pnpm -r test | tail", "npm test | tail; npm test | tail", "node --test a.js | tail; node --test b.js | tail",
        "node --test a | tail; node --test b | tail; node --test c | tail", "python3 x.py; pytest | tail",
    ];
    for (const command of refused)
        assert.strictEqual(of(command, FULL), null, command);
    const own = "python3 x.py; npm test 2>&1 | tail -20";
    // ssh, a runner inside a script and a test's own printing each add a second summary.
    all([[own, FULL + block(9)], ["ssh host node --test; node --test | tail", block(2, 1) + FULL], [own, ""],
        [own, FULL + counts("fail 2")], [own, FULL + " Tests  3 passed (3)\n"]], null);
});

test("two test checks take two summaries in order", () => {
    const command = "node --test a.js | tail -9; node --test b.js | tail -9";
    const both = (output) => planOf(command, kindsOf).get("test").map((plan) => verdict(plan, output, false));
    assert.deepStrictEqual(both(block(5) + block(3)), [true, true]);
    assert.deepStrictEqual(both(block(5) + block(1, 2)), [true, false]);
    assert.deepStrictEqual(both(block(5)), [null, null]);
    assert.deepStrictEqual(both(block(5) + block(5) + block(5)), [null, null]);
    for (const other of ["node --test a.js | tail -9 || node --test b.js | tail -9",
        "node --test a.js | tail -9 & node --test b.js | tail -9; wait", "(node --test a.js | tail -9) & (node --test b.js | tail -9) & wait",
        "node --test a.js > 1.log; node --test b.js > 2.log; tail 2.log; tail 1.log",
        "node --test a.js | tail -9; node --test b.js | wc -l"])
        assert.strictEqual(planOf(other, kindsOf).get("test"), undefined, other);
});

test("a call that failed never says that a check passed", () => {
    for (const command of ["cd a && npm test", "set -o pipefail; npm test 2>&1 | tail -20", "set -eo pipefail; npm test 2>&1 | tail -20; echo done",
        "set -o pipefail; npm test 2>&1 | tail -20 && echo done", "node --test | tail; ls gone"]) {
        assert.strictEqual(of(command, "Exit code 1\n" + FULL, { failed: true }), null, command);
        assert.strictEqual(of(command, "Exit code 1\n" + block(1, 1), { failed: true }), false, command);
    }
});

test("a script that fails after its tests is no pass", () => {
    for (const line of ["ERROR: Coverage for lines (70%) does not meet global threshold (80%)", "[warn] Code style issues found in the above file. Run Prettier with --write to fix.",
        "Found 1 error.", "✗ Build failed in 12ms", "error during build:", "Failed to compile.", "Error: x"])
        assert.strictEqual(of("npm test 2>&1 | tail -15", `${FULL}\n${line}\n`), null, line);
    // However long the line is, and also after the first of two runs.
    assert.strictEqual(of("npm test | tail -20", `${FULL}Error: Invalid option. ${"Expected one of these. ".repeat(12)}\n`), null);
    assert.strictEqual(of("npm test; npm test | tail", `${FULL}Error: posttest failed\n${FULL}`), null);
    assert.strictEqual(of("npm test; npm test | tail", `${FULL}\n${FULL}`), true);
    // What another command prints is no word of the script's, but the lines of common tools may be.
    assert.strictEqual(of("npm test | tail; cat a.js", `${FULL}function onError(error) {\n`), true);
    assert.strictEqual(of("npm test | tail", `${FULL}something failed\n`), null);
    assert.strictEqual(of("npm test | tail; ls", `${FULL}[warn] Code style issues found in the above file.\n`), null);
    // Names of tests stand before the summary, and none is a failure of its own.
    for (const line of ["✔ a failed call throws an error (0.3ms)", "Found 0 errors.", "0 errors, 0 failures"])
        assert.strictEqual(of("npm test 2>&1 | tail -15", line.startsWith("✔") ? `${line}\n${FULL}` : `${FULL}${line}\n`), true, line);
});

test("lint and build need the tool's own words, and silence is no pass", () => {
    const lint = { kind: "lint" };
    const build = { kind: "build" };
    const warned = "✖ 2 problems (0 errors, 2 warnings)\n";
    all([["npm run lint | tail", "✖ 3 problems (1 error, 2 warnings)\n"], ["npx eslint . | tail", "✖ 1 problem (1 error, 0 warnings)\n"],
        ["npm run lint | tail", "src/a.ts(3,5): error TS2322: no\n"]], false, lint);
    all([["npx eslint . | tail", warned], ["python3 x.py; npx eslint . | tail", warned]], true, lint);
    // A script's next step may have failed, and npm 11 doesn't say so.
    all([["npm run lint | tail", ""], ["npm run lint | tail", warned], ["npm run lint | tail", warned + "[warn] Code style issues found in the above file.\n"], ["npx eslint . --max-warnings 0 | tail", warned],
        ["npm run lint | tail", warned + "ESLint found too many warnings (maximum: 0).\n"], ["npm run lint | grep problems", warned],
        ["npm run -s lint | tail", warned], ["ruff check | tail", "All checks passed!\n"],
        // The errors may be those of the other check.
        ["npm run lint | tail; npx tsc | head", "a.ts(1,2): error TS2304: x\n"]], null, lint);
    all([["npm run build | tail", "✓ 39 modules transformed.\n✓ built in 339ms\n"], ["npm run build | tail", "✓ built in 1.20s\ndone\n"]],
        true, build);
    all([["npm run build | tail", "error during build:\nx\n"], ["npx tsc --noEmit | head", "a.ts:1:2 - error TS2304: x\n"],
        ["npm run build | tail", "a.ts(1,2): error TS2304: x\n"]], false, build);
    all([["npm run build | tail", "✓ built in 339ms\nTypeError: x is not a function\n"],
        ["npm run build 2>/dev/null | tail", "✓ built in 339ms\n"], ["npm run build | grep built", "✓ built in 339ms\n"],
        ["npx tsc | head", ""]], null, build);
});

test("a command of thousands of parts, or of groups in groups, has no plan", () => cpuTimed(2000, () => {
    for (const command of ["npm test; " + "( ".repeat(2400) + "x" + " )".repeat(2400), "npm test; (" + "a|".repeat(3200) + "a)|" + "b|".repeat(1600) + "b",
        "a;".repeat(2400) + "jest " + ">b".repeat(2500), "npm test; " + "( ".repeat(1200) + "x" + " )|b".repeat(1200)])
        assert.strictEqual(planOf(command, () => ["test"]).size, 0);
}));

test("hostile output is read at once", () => cpuTimed(8000, () => {
    const pieces = [" ", "1", "=", "\n", "\x1b[", "1 passed, ", "Tests  ", "error TS", "cd: ", "OK (a=1, ", "= 1 passed in 1s ", "✖ 1"];
    for (const command of ["npm test > t.log; tail t.log", "npm run lint | tail", "npm run build | tail"]) {
        for (const piece of pieces) {
            for (const size of [1e5, 1e6]) {
                const text = piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
                for (const output of [text, `Tests  ${text}`, `${text}\n✓ built in 1s\n`])
                    for (const kind of ["test", "lint", "build"])
                        of(command, output, { kind });
            }
        }
    }
    // The command side: many parts, heredocs, substitutions and files to look at.
    for (const piece of ["| grep x ", "; cat a.js ", "; cat <<E\nx\nE\n", "$(", "`", "<<", "\"", "; grep -r ", "{ ", "do "])
        planOf(`npm test | tail; ${piece.repeat(Math.floor(9900 / piece.length))}`, kindsOf);
    of("node --test | tail", "ℹ tests 1\n".repeat(1e5));
    planOf(`npm test ${"| grep x ".repeat(1100)}`, kindsOf);
    planOf(`echo ${"-n ".repeat(3000)}; npm test`, kindsOf);
    // Many short lines cost more than the same length in long ones.
    assert.strictEqual(of("npm test | tail", `${"\n".repeat(20000)}${FULL}`), null);
    assert.strictEqual(of("npm test | tail", `${"\n".repeat(19000)}${FULL}`), true);
    assert.strictEqual(of("npm test | tail", `${FULL}${"\n".repeat(20000)}`), null);
}));

test("no failure line of a package manager is overlooked", () => {
    for (const line of ["npm ERR! code 1", "npm ERR! Test failed.  See above for more details.", "npm error code 1", " ELIFECYCLE  Test failed.", "error Command failed with exit code 1."])
        assert.strictEqual(of("npm test 2>&1 | tail", `${FULL}${line}\n`), null, line);
});

test("a file that a skipped check would have written may be an older run's", () => {
    const built = "✓ built in 1.20s\n";
    assert.strictEqual(of("npm run build > b.log; cat b.log", built, { kind: "build" }), true);
    assert.strictEqual(of("npm test && npm run build > b.log; cat b.log", built, { kind: "build" }), null);
    assert.strictEqual(of("npm run lint && npm test > t.log; cat t.log", FULL), null);
    assert.strictEqual(of("BASE=$(git merge-base HEAD x) && npm test > t.log; tail t.log", FULL), null);
    assert.strictEqual(of("CI=1 && npm test > t.log; tail t.log", FULL), true);
    // Nor is it the other check's.
    assert.strictEqual(of("false && npm run build > b; cat b; false && npm test | tail", FULL), null);
    for (const trouble of ["bash: t.log: cannot overwrite existing file", "zsh: file exists: t.log", "bash: t.log: Read-only file system"])
        assert.strictEqual(of("npm test > t.log; cat t.log", `${trouble}\n${FULL}`), null, trouble);
});

test("every way to print a saved log is seen", () => {
    for (const other of ["grep -e. old.log", "grep -n 42 old.log", "grep old.log -e pass", "grep --regexp=pass old.log", "grep -A 3 pass old.log",
        "grep -f words old.log", "sed -ne p old.log", "sed -e p old.log", "cat 2026", "tail -n 20 2026", "head -5 2026", "echo \"$(rg . old.log)\"",
        "echo `less old.log`", "echo $(cd a; cat old.log)", "echo $(ls && tail old.log)",
        "grep -e. -eTime old.log", "grep -ie pass old.log", "echo \"$(/bin/cat old.log)\"", "echo $(sudo cat old.log)", "env -i cat old.log", "sudo -u me tail old.log",
        "timeout -k 5 9 cat old.log", "zcat old.log.gz", "zgrep pass old.log.gz", "paste old.log", "fold old.log", "bash -c 'tail old.log'", "sh -c \"cat old.log\"",
        "/usr/bin/tail old.log", "npm run lint >> check.log 2>&1; tail check.log"])
        assert.strictEqual(of(`false && npm test | tail; ${other}`, FULL), null, other);
    for (const other of ["grep -n 42 a.js", "grep -A 3 pass a.js", "tail -n 20 a.js", "head -5 a.js", "sed -ne p a.js", "git diff | grep -e. | head -5", "echo $(date)"])
        assert.strictEqual(of(`npm test | tail; ${other}`, FULL), true, other);
});

test("test files that don't add up are no pass", () => {
    assert.strictEqual(of("npx jest | tail", jest("3 passed, 3 total", "1 passed, 2 total")), null);
    assert.strictEqual(of("npx jest | tail", jest("3 passed, 3 total", "1 skipped, 1 passed, 2 total")), true);
    assert.strictEqual(of("npx vitest run | tail", vitest("3 passed (3)", " Test Files  1 passed (2)\n")), null);
    assert.strictEqual(of("npx vitest run | tail", vitest("3 passed (3)", " Test Files  1 passed | 1 skipped (2)\n")), true);
});

// Each is refused by one guard alone.
test("what a filter or a group hides is no pass", () => {
    const hooked = "ℹ tests 1\nℹ suites 1\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\n";
    all([["npm test | grep -E '^ℹ|x\\|✖'", hooked], ["npm test | grep -E '^ℹ|(✖|a)(b)'", hooked], ["npm test | grep -e '^ℹ' -e 'x|✖'", hooked],
        ["(npm test; ls) | sed 's/fail 1/fail 0/'", FULL], ["((npm test; ls); ls) | wc -l", FULL],
        ["npm test | grep -E '^(ℹ (tests|pass|fail)|✖)'", counts("tests 6", "pass 5", "fail 0")]], null);
});

test("lines of a heredoc's body are no checks", () => {
    for (const delimiter of ["EOF", "'EOF'", "\"EOF\"", "\\EOF", "-EOF", "'E F'", "E\"O\"F"]) {
        const end = delimiter.replace(/[-'"\\]/g, "");
        const command = `cat <<${delimiter}\nnpm test\n${delimiter === "E\"O\"F" ? "EOF" : end}`;
        assert.deepStrictEqual(checksOf(command), [], command);
    }
    assert.deepStrictEqual(checksOf(`cat <<'E F'\nnpm test\n${"x ".repeat(6000)}\nE F\n`), [], "longer than what is read");
    // Quoted, it is no heredoc.
    for (const command of ["git commit -m \"use << here\" && npm test", "grep -n \"<<EOF\" a.sh; npm test", "grep '<<' a; npm test", "cat <<<\"x\"; npm test"])
        assert.deepStrictEqual(checksOf(command).map((c) => c.kind), ["test"], command);
});

// ---- through the reader --------------------------------------------------------------------------------------------

async function checksFrom(command, result, { contents = true, row = {}, input = {}, logs } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-check-"));
    try {
        const file = path.join(dir, "a.jsonl");
        const at = (s) => `2026-01-02T03:04:0${s}.000Z`;
        fs.writeFileSync(file, [
            { type: "assistant", uuid: "u1", timestamp: at(1), cwd: "/w", message: { id: "m1", model: "x", content: [
                { type: "tool_use", id: "t1", name: "Bash", input: { command, ...input } }] } },
            { type: "user", uuid: "u2", timestamp: at(2), message: { content: [
                { type: "tool_result", tool_use_id: "t1", content: result, ...row.block }] }, ...row.row },
        ].map((r) => JSON.stringify(r)).join("\n") + "\n");
        const read = async (withContents) => (await readLog(file, { contents: withContents, logs,
            names: { agents: new Set(), skills: new Set() } })).calls[0].checks;
        return { checks: await read(contents), read, dir };
    }
    finally {
        if (!logs)
            fs.rmSync(dir, { recursive: true, force: true });
    }
}

test("the reader takes a summary only from a command that ran to its end, and keeps none of it", async () => {
    const ok = async (...args) => (await checksFrom(...args)).checks.map((c) => c.ok);
    assert.deepStrictEqual(await ok(PIPED, OK), [true]);
    // A check in a group is none of the command's own parts, so neither summary can be told apart.
    assert.deepStrictEqual(await ok("(npm test); npm test | tail", OK), [null, null]);
    assert.deepStrictEqual(await ok(PIPED, node(1, 1)), [false]);
    assert.deepStrictEqual(await ok(PIPED, `Exit code 1\n${node(1, 1)}`, { row: { block: { is_error: true } } }), [false]);
    for (const options of [
        { contents: false },
        { input: { run_in_background: true } },
        { row: { row: { toolDenialKind: "user-rejected" } } },
        { row: { row: { toolUseResult: { interrupted: true } } } },
        { row: { row: { toolUseResult: { backgroundTaskId: "b1" } } } },
        { row: { block: { is_error: true } } },
    ])
        assert.deepStrictEqual((await ok(PIPED, node(1, 1), options)).filter((v) => v !== null), [], JSON.stringify(options));
    assert.deepStrictEqual(await ok(PIPED, `Command timed out after 2m\n${node(1, 1)}`, { row: { block: { is_error: true } } }),
        [null]);
    const { checks } = await checksFrom(PIPED, OK);
    assert.deepStrictEqual(Object.keys(checks[0]).sort(), ["fails", "kind", "ok", "passes", "same"]);
    // What was kept while contents could be read is not used once they can't. Only a log that has not changed for a while is kept.
    const logs = { before: new Map(), now: new Map() };
    const now = Date.now;
    Date.now = () => now() + 60000;
    try {
        const first = await checksFrom(PIPED, OK, { logs });
        assert.strictEqual(logs.now.size, 1, "the log was kept");
        logs.before = logs.now;
        logs.now = new Map();
        assert.deepStrictEqual((await first.read(false)).map((c) => c.ok), [null]);
        fs.rmSync(first.dir, { recursive: true, force: true });
    }
    finally {
        Date.now = now;
    }
});
