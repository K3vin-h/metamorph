"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { cpuTimed } = require("./_setup.js");
const { commandOf, COMMANDS, PROGRAMS } = require("../dist/trace/commands.js");

const NONE = { command: "Ran a command", program: null };
const is = (texts, command, program) => {
    for (const text of texts)
        assert.deepEqual(commandOf(text), { command, program: program ?? text.split(" ")[0] }, text);
};
const none = (texts) => {
    for (const text of texts)
        assert.deepEqual(commandOf(text), NONE, JSON.stringify(text));
};

test("package managers", () => {
    for (const p of ["npm", "pnpm", "yarn", "bun"]) {
        is([`${p} test`, `${p} t`, `${p} run test`, `${p} -s test`, `${p} run -s test`, `${p} --silent run test`], "Ran the tests", p);
        is([`${p} run build`], "Ran the build", p);
        is([`${p} run lint`], "Ran lint", p);
        is([`${p} run typecheck`], "Checked types", p);
        is([`${p} install`, `${p} i`, `${p} ci`, `${p} add left-pad`], "Installed packages", p);
        is([`${p} uninstall x`, `${p} remove x`], "Removed packages", p);
        is([`${p} start`, `${p} run start`, `${p} run dev`], "Started the app", p);
        none([p, `${p} run`, `${p} run install`, `${p} run t`, `${p} run secret-name`, `${p} run run test`, `${p} publish`]);
    }
    is(["pnpm build"], "Ran the build");
    is(["yarn lint"], "Ran lint");
    is(["yarn dev"], "Started the app");
    none(["npm build", "npm lint", "npm typecheck", "npm dev"]);
});

test("the other rows", () => {
    for (const [command, texts] of [
        ["Ran the tests", ["npx jest", "npx vitest run", "npx mocha", "npx playwright test", "jest", "vitest a.js", "mocha", "pytest -q", "ctest",
            "node --test tests/a.test.js", "python -m pytest tests", "python3 -m unittest", "cargo test", "go test ./x", "make test"]],
        ["Ran lint", ["npx eslint .", "eslint .", "ruff check", "flake8", "cargo clippy", "make lint"]],
        ["Checked types", ["npx tsc", "tsc --noEmit", "mypy src"]],
        ["Ran a script", ["node a.js", "node -e 'x'", "node \"my file.js\"", "python -c 'x'", "python3 a.py", "ruby a.rb", "deno a.ts", "tsx a.ts",
            "bash a.sh", "sh -c 'ls'", "zsh a.zsh", "cargo run", "go run a.go"]],
        ["Worked with packages", ["python -m pip install x", "python3 -m pip list"]],
        ["Installed packages", ["pip install x", "pip3 install x", "brew install x", "apt install x", "apt-get install -y x"]],
        ["Removed packages", ["pip uninstall x", "brew uninstall x", "apt remove x", "apt-get remove x"]],
        ["Ran the build", ["cargo build", "go build", "make", "make build", "cmake --build out", "docker build ."]],
        ["Worked with containers", ["docker", "docker ps -a", "docker compose up"]],
        ["Checked changes", ["git status", "git diff", "git log --oneline", "git show HEAD", "git blame a", "git -C repo status", "git --no-pager log"]],
        ["Prepared changes", ["git add -A"]],
        ["Saved the work", ["git commit -m 'x'"]],
        ["Sent the work", ["git " + "push"]],
        ["Got changes", ["git pull", "git fetch", "git clone url"]],
        ["Worked with branches", ["git checkout x", "git switch x", "git branch", "git worktree list"]],
        ["Joined changes", ["git merge x", "git rebase x", "git cherry-pick x"]],
        ["Set changes aside or undid them", ["git stash", "git restore a", "git reset", "git revert x", "git clean -fd"]],
        ["Used GitHub", ["gh", "gh pr view"]],
        ["Searched text", ["grep -h x a", "rg x"]],
        ["Searched for files", ["find . -name '*.js'", "fd x"]],
        ["Listed files", ["ls", "ls -la", "tree"]],
        ["Read a file", ["cat a", "head -5 a", "tail -f a", "less a"]],
        ["Worked on text", ["sed -n 1p a", "awk '{print}' a", "sort a", "uniq a", "cut -f1 a", "jq . a", "wc -l a"]],
        ["Compared files", ["diff a b"]],
        ["Made a folder", ["mkdir -p a"]],
        ["Made a file", ["touch a"]],
        ["Removed files", ["rm -rf a", "rmdir a"]],
        ["Moved files", ["mv a b"]],
        ["Copied files", ["cp a b"]],
        ["Changed permissions", ["chmod +x a"]],
        ["Asked a web address", ["curl https://example.test", "wget https://example.test"]],
        ["Packed or unpacked files", ["tar xf a", "zip a b", "unzip a"]],
        ["Printed text", ["echo hi", "printf '%s' x"]],
        ["Waited", ["sleep 1"]],
        ["Worked with processes", ["ps aux", "kill 1", "pkill x"]],
    ]) {
        is(texts, command);
        assert.ok(COMMANDS.has(command), command);
        for (const text of texts)
            assert.ok(PROGRAMS.has(text.split(" ")[0]), text);
    }
    assert.ok(COMMANDS.has("Ran a command"));
});

test("cd, settings and output redirects are taken off", () => {
    is(["cd a && npm test", "cd 'a b' && cd c && npm test\n\n", "CI=1 NODE_ENV=test npm test", "cd a && CI=1 npm test > out.txt",
        "npm test 2>&1", "npm test &> log", "npm test >> log", "npm test >| log"], "Ran the tests", "npm");
});

test("anything else is just a command", () => {
    none([undefined, null, 5, "", "   ", `echo ${"a".repeat(10_000)}`,
        "npm test &", "(npm test)", "cat < a", "cat <<EOF\nx\nEOF", "npm test >",
        "'A=b' npm test", "A=\"x y\" npm test",
        "'npm' test", "\"git\" status", "$CMD test", "n*m test", "./deploy.sh", "/usr/bin/git status", "constructor", "toString x", "__proto__",
        "git 'status'", "git $X", "git", "git frobnicate", "npx secret-tool", "npx", "make deploy", "cmake .", "cargo fmt",
        "node", "node -v", "python", "python -m http.server", "python -i", "node $SCRIPT",
        "npm test --help", "git log --version", "ls --help", "npm test -h", "git commit -V", "node a.js -h", "ls -h", "grep -V"]);
});

test("a claim needs a form known to still do it", () => {
    none(["npx playwright install", "npx playwright show-report", "npx playwright codegen", "npx playwright test --list",
        "jest --listTests", "jest --clearCache", "npx jest --listTests", "vitest list", "npx vitest list", "pytest --collect-only", "pytest --co",
        "pytest --fixtures", "pytest -h", "python -m pytest --collect-only", "ctest -N", "mocha --dry-run", "make -n", "make test -n",
        "cargo test --no-run", "cargo test -- --list", "go test -list .", "go test -c", "go build -n", "npm test -- --listTests",
        "npm test -- --help", "ruff format", "ruff clean", "ruff .", "ruff check --show-files", "tsc --init", "tsc --build --clean", "tsc @args",
        "eslint --print-config a.js", "git push --dry-run", "git push -n", "git commit --dry-run", "git commit --short",
        "npm install --dry-run", "npm ci --dry-run", "pip install --dry-run x", "apt-get install -s x", "apt remove --simulate x",
        "docker build --check .", "cmake --build -x", "pytest $ARGS", "git push $(cat f)",
        "PYTEST_ADDOPTS=--collect-only pytest", "MAKEFLAGS=n make test", "npm_config_dry_run=true npm ci",
        "PIP_DRY_RUN=1 pip install x", "A=b npm test", "make -s test VERBOSE=1",
        "find . -delete", "find . -name a -exec rm {} +", "find . -execdir ls +", "fd -x rm", "fd a --exec-batch ls", "git checkout -- a.js"]);
});

test("the forms used every day keep their words", () => {
    for (const [command, texts] of [
        ["Ran the tests", ["npm test", "npm test -- tests/a.js", "npm test -- --coverage", "pytest -q tests/x.py", "pytest -k 'a b' -x --tb=short",
            "node --test tests/a.test.js", "node --test tests/*.test.js", "node --test --test-reporter=tap a.js", "npx playwright test --headed",
            "npx vitest run auth", "jest --ci auth", "go test -v -run TestA ./...", "cargo test -- --nocapture",
            "python -m unittest discover -s tests", "ctest -V --output-on-failure"]],
        ["Ran the build", ["npm run build", "docker build -t app:1 .", "cmake --build build -j 4", "cargo build --release"]],
        ["Ran lint", ["eslint . --fix", "ruff check src", "npm run -s lint", "npm run lint -s"]],
        ["Checked types", ["tsc --noEmit", "npx tsc --noEmit -p tsconfig.json", "mypy --strict src"]],
        ["Saved the work", ["git commit -m \"fix: a thing\"", "git commit -am 'x'", "git commit --amend --no-edit",
            "git commit -m \"$(cat msg)\""]],
        ["Sent the work", ["git push -u origin x", "git push --force-with-lease"]],
        ["Installed packages", ["npm install --save-dev x", "npm ci", "npm install -D @types/node", "pnpm add @scope/pkg", "pnpm add -D x", "pip install -r requirements.txt"]],
        ["Removed packages", ["npm uninstall -D x", "apt-get remove -y x"]],
        ["Worked with branches", ["git checkout -b x"]],
        ["Searched for files", ["find . -type f", "fd -e js"]],
    ]) {
        is(texts, command);
    }
});

test("a value is no option, and what deletes, cleans or aborts claims nothing", () => {
    none(["make test -j -n", "ctest -j -N", "jest -t --listTests", "git push -d origin x", "git push --delete origin x", "git push origin :x",
        "cmake --build build -t clean", "cmake --build build --target clean", "mocha init", "npx mocha init", "git merge --abort",
        "git rebase --quit", "git cherry-pick --abort", "yarn test list", "npm test -- list", "npm run build -- clean", "pnpm lint clean",
        "node -c a.js", "ruby -c a.rb", "pytest -xvh", "make -j4 -n", "make -n -j4"]);
});

test("common short forms keep their words", () => {
    is(["pytest -xvs", "pytest -qx tests/a.py"], "Ran the tests", "pytest");
    is(["python -m pytest -xvs"], "Ran the tests", "python");
    is(["make -j4", "make -j8 build"], "Ran the build", "make");
    is(["make test -j4", "make -j4 test"], "Ran the tests", "make");
    is(["cmake --build build -j8"], "Ran the build", "cmake");
    is(["mocha test/init.js", "mocha tests init"], "Ran the tests", "mocha");
    is(["git push origin main:main", "git push -u origin x"], "Sent the work", "git");
    is(["git merge x"], "Joined changes", "git");
    is(["yarn test tests/a.js"], "Ran the tests", "yarn");
});

test("carriage returns, (( and many newlines", () => {
    is(["npm test\r\n", "npm test\r\n\n"], "Ran the tests", "npm");
    none(["npm test\r", "npm\rtest", "((i++)) npm test", "npm test ((x))", "echo a > ((b))"]);
});

test("many newlines don't make it slow", () => {
    cpuTimed(200, () => {
        for (let i = 0; i < 5; i++)
            commandOf(`npm test${"\n".repeat(9900)}x`);
    }, "newlines");
});

test("tokenize: \\' does not end a $'...' quote", () => {
    const { tokenize } = require("../dist/trace/shellFiles.js");
    const words = (text) => tokenize(text).map((t) => t.op ?? t.word);
    assert.equal(words("echo $'a\\'; rm x; echo b' c").length, 3);
    assert.deepEqual(words("echo \\$'a\\' ; ls").slice(-2), [";", "ls"]);
    assert.equal(commandOf("echo $(printf $'a\\')') ; ls").command, "Listed files and more");
});

const CLAIM = /^(?:Ran the tests|Ran the build|Ran lint|Checked types|Installed packages|Removed packages|Sent the work|Saved the work)/;
const says = (rows) => {
    for (const [text, command, program, hasFailed] of rows) {
        assert.deepEqual(commandOf(text, hasFailed), { command, program }, `${JSON.stringify(text)} ${hasFailed === true}`);
        assert.ok(COMMANDS.has(command), command);
    }
};

// The forms an agent really writes: [command, words, program]
const REAL = [
    ["cd /x && npm test 2>&1 | tail -20", "Ran the tests", "npm"],
    ["git status --short; git diff --stat", "Checked changes", "git"],
    ["grep -rn a src | head; sed -n 1,20p f", "Searched text and more", "grep"],
    ["cd x; for f in *; do echo $f; done", "Ran a command", null],
    ["cat > f <<'EOF'\nconst a = ((1)); // npm test\nEOF\nnode f", "Ran a script and more", "node"],
    ["npm run lint && npm test", "Ran the tests and more", "npm"],
    ["timeout 60 node --test a.test.js", "Ran the tests", "node"],
    ["ls; echo done", "Listed files", "ls"],
    ["cd /x && git add -A && git commit -m 'fix: a; b' && git push -u origin x", "Sent the work and more", "git"],
    ["cd /x\nnpm run build 2>&1 | grep -E 'error|warn' | head -5", "Ran the build", "npm"],
    ["export CI=1; cd a && npx tsc --noEmit -p tsconfig.json 2>&1 | wc -l", "Checked types", "npx"],
    ["git log --oneline | head -3 && git status --short", "Checked changes", "git"],
    ["grep -rn x src | sort | uniq -c | sort -rn", "Searched text", "grep"],
    ["find . -name '*.js' | xargs grep -l x", "Searched for files", "find"],
    ["mkdir -p a && cp b a/ && ls a", "Made a folder and more", "mkdir"],
    ["set -e\nnpm ci\nnpm test", "Ran the tests and more", "npm"],
    ["cat a.js; echo ---; cat b.js", "Read a file", "cat"],
    ["for f in a b; do cat $f; done; git status", "Checked changes and more", "git"],
    ["sleep 30; tail -5 log", "Read a file", "tail"],
    ["npm test || echo failed", "Ran the tests", "npm"],
];

test("chains and pipes are described by their most telling part", () => {
    says(REAL);
    says([
        ["ls; grep x a", "Searched text and more", "grep"],
        ["grep x a; grep y b", "Searched text", "grep"],
        ["rg x; find . -type f", "Searched text and more", "rg"],
        ["git diff; node a.js", "Ran a script and more", "node"],
        ["ls | wc -l", "Listed files", "ls"],
        ["ls | xargs rm", "Listed files and more", "ls"],
        ["ls | xargs -n 1 echo", "Listed files", "ls"],
        ["cat a | python3 b.py", "Read a file and more", "cat"],
        ["ls | sed s/a/b/", "Listed files and more", "ls"],
        ["echo y | npx jest", "Printed text and more", "echo"],
        ["ls |& grep x", "Listed files", "ls"],
        ["ls &&\nnpm test", "Ran the tests and more", "npm"],
        ["./x.sh; ls", "Listed files and more", "ls"],
        ["FOO=\"a b\"; ls", "Listed files", "ls"],
        ["X=$(ls); git status", "Checked changes and more", "git"],
        ["git commit -m \"$(cat <<'EOF'\nfix: a thing; npm test\nEOF\n)\"", "Saved the work", "git"],
        ["echo a; sleep 1", "Printed text", "echo"],
        ["cd a; export B=1; set -x; true", "Ran a command", null],
        ["", "Ran a command", null],
        [";;;", "Ran a command", null],
    ]);
});

test("only what surely ran is claimed", () => {
    says([
        ["cd a && npm test", "Ran the tests", "npm", true],
        ["export A=1 && set -x && true && B=2 && npm test", "Ran the tests", "npm", true],
        ["npm test && git push", "Ran the tests and more", "npm"],
        ["npm test && git push", "Ran the tests and more", "npm", true],
        ["grep x a && npm test", "Ran the tests and more", "npm"],
        ["grep x a && npm test", "Searched text and more", "grep", true],
        ["false && npm test; ls", "Listed files and more", "ls"],
        ["false && npm test || true", "Ran a command", null],
        ["ls || npm test", "Listed files and more", "ls"],
        ["ls || cat a && npm test", "Listed files and more", "ls"],
        ["npm test &", "Ran a command", null],
        ["npm test & ls", "Listed files and more", "ls"],
        ["npm test &\nls", "Listed files and more", "ls"],
        ["npm test & # later\n\nls", "Listed files and more", "ls"],
        ["cd a && npm test & ls", "Listed files and more", "ls"],
        ["npm run dev & sleep 2; tail log", "Started the app and more", "npm"],
        ["ls; npm test", "Ran the tests and more", "npm", true],
        ["ls\nnpm test", "Ran the tests and more", "npm", true],
        ["set -e; ls; npm test", "Ran the tests and more", "npm"],
        ["set -e; ls; npm test", "Listed files and more", "ls", true],
        ["set -euo pipefail\ncd a\nnpm test", "Ran the tests", "npm", true],
        ["set -o errexit; ls; npm test", "Listed files and more", "ls", true],
        ["exit 0; npm test", "Ran a command", null],
        ["test -f x || exit 0; npm test", "Ran a command", null],
        ["if x; then return; fi; npm test", "Ran a command", null],
        ["exec ls; npm test", "Ran a command", null],
    ]);
});

test("what sits inside a construct, a quote, a comment or a heredoc is never claimed", () => {
    for (const text of ["echo 'a; npm test'", "echo \"a && npm test\"", "ls # ; npm test", "cat <<EOF\nnpm test\nEOF", "cat <<-EOF\n\tnpm test\n\tEOF",
        "cat <<\"E F\"\nnpm test\nE F", "cat <<E\"O\"F\nE\nnpm test\nEOF", "cat <<'E'F\nE\nnpm test\nEF", "echo $'a\\'; npm test; '",
        "echo $(ls; npm test)", "echo `; npm test`", "cat <(npm test)", "(ls; npm test)", "( (ls); npm test )", "{ ls; npm test; }",
        "for f in a; do npm test; done", "for f in done; do npm test; done", "for ((i=0;i<3;i++)); do npm test; done", "while false; do npm test; done",
        "until true; do npm test; done", "if false; then npm test; fi", "if a; then if b; then ls; fi; npm test; fi", "case a in b) npm test;; esac",
        "case a in (b) ls;; c) npm test;; esac", "select x in a; do npm test; done", "f() { npm test; }", "f () {\n npm test\n}", "f()\n{ npm test; }",
        "function f { npm test; }", "function f() { npm test; }", "[[ -n a || npm ]] && ls", "! { npm test; }", "time { npm test; }",
        "{ ls; } | cat; { npm test; }", "ls\r; npm\rtest", "((i++)) npm test", "if ((1)); then npm test; fi", "if true; then\nnpm test",
        "echo \"; npm test"]) {
        for (const hasFailed of [false, true]) {
            const { command } = commandOf(text, hasFailed);
            assert.ok(COMMANDS.has(command) && !CLAIM.test(command), `${JSON.stringify(text)}: ${command}`);
        }
    }
});

test("forms that claim nothing alone claim nothing inside a chain", () => {
    const attacks = ["npx playwright install", "jest --listTests", "vitest list", "pytest --collect-only", "ctest -N", "make -n", "make test -j -n",
        "cargo test --no-run", "go test -c", "ruff format", "tsc --init", "git push --dry-run", "git push -d origin x", "git commit --dry-run",
        "npm install --dry-run", "PIP_DRY_RUN=1 pip install x", "npm test -- --listTests", "yarn test list", "'A=b' npm test", "'npm' test",
        "$CMD test", "/usr/bin/git push", "npm test --help", "git commit -V", "npm\rtest", "((x)) npm test", "npm test ((x))", "mocha init"];
    for (const attack of attacks) {
        for (const text of [`ls; ${attack}`, `${attack}; ls`, `cd a && ${attack}`, `${attack} | tail`, `${attack} 2>&1 | tail -5; echo done`,
            `git status && ${attack}`, `ls\n${attack}\nls`]) {
            const { command } = commandOf(text);
            assert.ok(!CLAIM.test(command), `${JSON.stringify(text)}: ${command}`);
        }
    }
});

test("after set -e a failed \"a && b\" line does not stop the command", () => {
    says([
        ["set -e; test -f no && npm test; echo done", "Printed text and more", "echo"],
        ["set -e\nls && npm test\nls", "Listed files and more", "ls"],
        ["set -e; ls; npm test", "Ran the tests and more", "npm"],
        ["set -e; ls; npm test; echo done", "Listed files and more", "ls", true],
        ["set -e; npm test; ls", "Ran the tests and more", "npm", true],
    ]);
});

test("words that say it worked need the whole command to have worked", () => {
    says([
        ["git commit -m x 2>&1 | tail -3", "Tried to save the work", "git"],
        ["git commit -m x", "Saved the work", "git"],
        ["git commit -m x", "Tried to save the work", "git", true],
        ["git commit -m x\n", "Saved the work", "git"],
        ["cd a && git commit -m x && git status", "Saved the work and more", "git"],
        ["git commit -m x; git status", "Tried to save the work and more", "git"],
        ["git push || echo no", "Tried to send the work", "git"],
        ["git push; echo done", "Tried to send the work", "git"],
        ["npm ci 2>&1 | tail -3", "Tried to install packages", "npm"],
        ["npm uninstall x\nls", "Tried to remove packages and more", "npm"],
        ["pip install x && ls", "Installed packages and more", "pip"],
        ["npm test 2>&1 | tail -3", "Ran the tests", "npm"],
        ["npm run build; ls", "Ran the build and more", "npm"],
    ]);
});

test("a command ending in grep, rg, find, diff or test may have failed unreported", () => {
    for (const last of ["grep x f", "rg x", "find . -name a", "diff a b", "test -f x", "[ -f x ]", "ls | grep x", "timeout 5 grep x f"]) {
        assert.doesNotMatch(commandOf(`ls && npm test && ${last}`).command, CLAIM, last);
        assert.doesNotMatch(commandOf(`git push && ${last}`).command, CLAIM, last);
        assert.doesNotMatch(commandOf(`set -e; ls; npm test; ${last}`).command, CLAIM, last);
    }
    says([["cd a && npm test && grep x f", "Ran the tests and more", "npm"], ["grep x f", "Searched text", "grep"]]);
});

test("an unclosed quote or an empty heredoc delimiter is just a command", () => {
    none(["echo 'abc", "ls; echo \"abc", "npm test \"x", "ls \"$(x", "echo `ls", "echo $'a\\'", "npm test; echo '",
        "cat <<''\nnpm test\n\n", "cat <<\"\"\nnpm test\n\n"]);
    says([["ls # don't", "Listed files", "ls"], ["cat <<EOF\nit's\nEOF\nls", "Listed files and more", "ls"],
        ["echo \"a\n\"; ls \\\n -l", "Listed files", "ls"]]);
});

test("a helper that runs or writes something adds \"and more\"", () => {
    says([
        ["echo $(rm -rf x); ls", "Listed files and more", "ls"],
        ["echo \"at `date`\"; ls", "Listed files and more", "ls"],
        ["cd \"$(git rev-parse --show-toplevel)\" && npm test", "Ran the tests and more", "npm"],
        ["export A=$(x); ls", "Listed files and more", "ls"],
        ["echo x > f; ls", "Listed files and more", "ls"],
        ["echo x >> f; ls", "Listed files and more", "ls"],
        ["ls | sort > f", "Listed files and more", "ls"],
        ["ls | sed -n 'w out'", "Listed files and more", "ls"],
        ["ls | sed -n 's/a/b/w out'", "Listed files and more", "ls"],
        ["echo x > f", "Printed text and more", "echo"],
        ["echo hi >&2; echo $((1+1)) '$x' 2>/dev/null; cd a 2>&1; ls > /dev/null", "Listed files", "ls"],
        ["ls | sed -n '1,5p' | grep -w x", "Listed files", "ls"],
        ["ls $(x)", "Listed files", "ls"],
    ]);
});

test("long chains stay quick", () => {
    cpuTimed(500, () => {
        for (const piece of ["ls;", "a|", "{ ", "if ", "((", "<<A ", "\n", "x=1 ", "echo $(a) && "])
            commandOf(piece.repeat(Math.floor(9999 / piece.length)));
    }, "long chains");
});

test("thousands of parts stay quick", () => {
    cpuTimed(350, () => {
        for (let i = 0; i < 8; i++)
            commandOf("a&&".repeat(3333));
    }, "thousands of parts");
});

test("nothing after a plain exit or exec is told; after a conditional one only what changes nothing", () => {
    for (const leave of ["exit 0", "return", "exec ls", "cd a && exit 0", "echo a; exit"]) {
        for (const later of ["rm some-file", "npm start", "ls", "npm test", "node a.js"]) {
            const { command } = commandOf(`${leave}; ${later}`);
            assert.match(command, /^(?:Ran a command|Listed files and more|Printed text and more)$/, `${leave}; ${later}`);
        }
    }
    says([
        ["exit 0; rm some-file", "Ran a command", null],
        ["exit 0; npm start", "Ran a command", null],
        ["exit\nls", "Ran a command", null],
        ["cd x || exit 1; ls", "Listed files and more", "ls"],
        ["cd x || exit 1; git status; rm a", "Checked changes and more", "git"],
        ["cd x || exit 1; rm some-file", "Ran a command", null],
        ["cd x || exit 1; npm start", "Ran a command", null],
        ["if a; then exit; fi; mkdir d; grep x f", "Searched text and more", "grep"],
        ["exec 2>&1; npm test", "Ran the tests and more", "npm"],
    ]);
});

test("an unbalanced construct runs nothing", () => {
    none(["npm test; (", "npm test; {", "ls; { npm test", "npm test\nif x; then", "npm test; for f in a; do ls", "npm test; while x; do",
        "npm test; case a in", "npm test; fi", "npm test; done", "npm test; esac", "npm test; }", "npm test; )", "npm test; then ls",
        "npm test; do ls; done", "{ ls; fi; npm test", "ls; [[ -n a"]);
    says([["echo } done fi; ls", "Listed files", "ls"], ["x=(a b); ls", "Listed files and more", "ls"],
        ["case $x in a) ls;; *) ls;; esac; git status", "Checked changes and more", "git"]]);
});

test("no text of a command reaches a result", () => {
    const planted = "sk-PLANTEDsecret0123456789abcdef";
    const templates = ["{}", "{} test", "npm {}", "npm run {}", "npx {}", "git {}", "git -C {} status", "cat {}", "curl -H 'Authorization: {}' u",
        "A={} npm test", "A='{}' npm test", "{}=1 npm test", "npm test --token={}", "cd {} && ls", "/home/{}/bin/tool", "./{}",
        "node {}", "bash -c '{}'", "python -c \"{}\"", "echo '{}'", "echo \"{}\"", "cat <<{}\n{}\n{}", "cat <<'EOF'\n{}\nEOF",
        "ls; {}", "{} | tail", "ls && {} a", "{}() { ls; }", "for {} in {}; do {}; done; ls", "cat > {} <<'{}'\n{}\n{}\nnode {}", "echo hi > {}", "docker {}", "grep {} a", "{} --help", "'{}' x", "$({}) x", "`{}`", "echo \"{}"];
    for (const template of templates) {
        for (const word of [planted, "hunter2hunter2"]) {
            const result = commandOf(template.replaceAll("{}", word));
            assert.ok(COMMANDS.has(result.command), template);
            assert.ok(result.program === null || PROGRAMS.has(result.program), template);
            assert.ok(!JSON.stringify(result).includes(word), template);
        }
    }
});

test("what only looks or only tries claims nothing", () => {
    none(["git stash list", "git stash show -p", "git -C repo stash list", "git clean -n", "git clean -nd", "git clean -fdn",
        "git clean --dry-run", "git add -n .", "git add --dry-run -A", "git add -An", "cmake --build", "cmake --build --verbose",
        "cmake --build -j4 out"]);
    is(["git stash", "git stash pop", "git clean -fd", "git clean -fd -- -n", "git -C repo clean -fd -- -n"], "Set changes aside or undid them", "git");
    is(["git add -N a", "git add -- -n"], "Prepared changes", "git");
});
