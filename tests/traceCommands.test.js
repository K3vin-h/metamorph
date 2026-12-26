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
        ["Set changes aside or undid them", ["git stash", "git restore a", "git reset", "git revert x", "git clean -n"]],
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
        "npm test | tail", "npm test; ls", "npm test || true", "npm test && ls", "npm test &", "(npm test)", "cat < a", "cat <<EOF\nx\nEOF",
        "npm test\nls", "npm test >", "npm test > ; ls", "cd a ; npm test", "cd && npm test",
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
    none(["npm test\r", "npm\rtest", "npm test\r; ls", "((i++)) npm test", "npm test ((x))", "echo a > ((b))"]);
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
    none(["echo $(printf $'a\\')') ; ls"]);
});

test("no text of a command reaches a result", () => {
    const planted = "sk-PLANTEDsecret0123456789abcdef";
    const templates = ["{}", "{} test", "npm {}", "npm run {}", "npx {}", "git {}", "git -C {} status", "cat {}", "curl -H 'Authorization: {}' u",
        "A={} npm test", "A='{}' npm test", "{}=1 npm test", "npm test --token={}", "cd {} && ls", "/home/{}/bin/tool", "./{}",
        "node {}", "bash -c '{}'", "python -c \"{}\"", "echo '{}'", "echo \"{}\"", "cat <<{}\n{}\n{}", "cat <<'EOF'\n{}\nEOF",
        "echo hi > {}", "docker {}", "grep {} a", "{} --help", "'{}' x", "$({}) x", "`{}`", "echo \"{}"];
    for (const template of templates) {
        for (const word of [planted, "hunter2hunter2"]) {
            const result = commandOf(template.replaceAll("{}", word));
            assert.ok(COMMANDS.has(result.command), template);
            assert.ok(result.program === null || PROGRAMS.has(result.program), template);
            assert.ok(!JSON.stringify(result).includes(word), template);
        }
    }
});
