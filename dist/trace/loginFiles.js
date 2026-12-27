"use strict";
// Login files of container tools, package registries and clusters, for the built-in deny list in sensitive.js:
// their names, the commands that print them without naming a file, and what their content looks like.
// Every pattern has bounded gaps, so the time grows in line with the text.

const MANIFEST = ["yaml", "yml", "json"];
// Files that a project has too, with harmless settings: only the ones in a home folder. In a project their content tells.
const inHome = (...names) => ["~", "$HOME", "root", "home/*", "Users/*"].flatMap((home) => names.map((name) => `**/${home}/${name}`));
// At most two wildcards after "**/": the built-in list is compiled as one expression. A name that an ordinary project
// could use stands with the vendor's folder.
const LOGIN_GLOBS = [
    // Docker, Podman, kubelet and rpm-ostree share one format. The home folder's .docker itself too, so "grep -r . ~/.docker" is caught.
    ...inHome(".docker", ".yarnrc*", ".bunfig.toml"), ".docker", "**/.docker/config.json*", "**/.docker/contexts/**", "**/.dockercfg*", "**/*.dockerconfigjson*",
    "**/.config/containers/auth.json*", "**/run/containers/*/auth.json*", "**/run/user/*/containers/auth.json*", "**/lib/kubelet/config.json", "**/ostree/auth.json",
    // npm (project and user, then global and built-in), pnpm, Bun
    "**/*.npmrc*", "**/npmrc", "**/pnpm/rc", "**/pnpm/config/rc", "**/pnpm/auth.ini", "**/pnpm/config/auth.ini",
    "**/.config/.bunfig.toml",
    // other package registries
    "**/.pypirc", "**/pypoetry/auth.toml", "**/.m2/settings*.xml", "**/composer/auth.json", "**/.composer/auth.json",
    // Kubernetes and its small distributions
    "**/kubeconfig", "**/bootstrap-kubeconfig", "**/*.kubeconfig*", ...[...MANIFEST, "conf", "txt", "bak"].map((ext) => `**/*kubeconfig*.${ext}`),
    "**/etc/kubernetes/*.conf", "**/kubelet.conf", "**/bootstrap-kubelet.conf", "**/lib/k0s/pki/*.conf",
    "**/rancher/k3s/k3s.yaml", "**/rancher/rke2/rke2.yaml", "**/rancher/*/server/*token", "**/rancher/*/server/cred/**", "**/rancher/node/password",
    "**/etc/k0s/*token*", "**/lib/k0s/*token*", "**/.minikube", "**/.minikube/**", "**/.k3d", "**/.k3d/**",
    "**/.talos", "**/.talos/**", "**/talosconfig", "**/etc/rancher/*/registries.yaml",
    // NuGet, Maven's master password, rclone
    "**/nuget/nuget.config", "**/settings-security.xml", "**/*rclone.conf",
    // a Secret under its usual names; under any other name its content tells
    ...MANIFEST.flatMap((ext) => [`**/*secret.${ext}`, `**/*secrets.${ext}`]),
    ...["registry/config.json*", "registry.json", "repositories.yaml*"].flatMap((name) => [".config", "Preferences", "Roaming"].map((dir) => `**/${dir}/helm/${name}`)),
    "**/.helm/repository/repositories.yaml*",
];
// Every glob above needs one of these in the path. Go packages and branches are called "internal/kubeconfig" or
// "feat/kubeconfig"; a sealed or external secret, a workflow and a translation hold no secret value.
const LOGIN_HINT = new RegExp(["\\.docker|npmrc|yarnrc|pnpm\\/|bunfig|auth\\.(?:json|toml)|pypirc|\\.m2\\/|settings-security|nuget|talos|\\/helm\\/|\\.helm|rancher|k0s",
    "\\.kube|\\.minikube|\\.k3d|lib\\/kubelet\\/|kubernetes\\/[^/]*\\.conf|(?:kubelet|rclone)\\.conf|(?:bootstrap-|\\.)kubeconfig|kubeconfig[^/]*\\.",
    "(?<!(?:^|[\\/ :=])(?:pkg|internal|cmd|src|lib|docs|tests?|feat|feature|fix|hotfix|bugfix|chore|refactor)\\/)kubeconfig$",
    "(?<!(?:sealed|external)[-_.]?|(?:workflows|locales?|i18n)\\/(?:[\\w-]{1,20}\\/)?[\\w-]{0,40})secret\\."].join("|"), "i");

// What a shell glob is tried against: names, names only for a glob that starts with a letter, and whole path ends.
const LOGIN_SAMPLES = {
    // no .dockerconfigjson: a search for ".*\\n" would match it, and .dockercfg stands for both
    names: [".dockercfg", ".pypirc"],
    data: ["npmrc", "kubeconfig", "kubeconfig.yaml", "kubelet.conf", "secret.yaml", "talosconfig", "rclone.conf"],
    paths: [".config/containers/auth.json", ".config/pnpm/rc", ".config/pnpm/auth.ini", ".config/helm/repositories.yaml",
        "~/.yarnrc.yml", "$HOME/.yarnrc.yml", "~/.bunfig.toml", ".config/helm/registry/config.json", "etc/kubernetes/admin.conf", "etc/rancher/k3s/k3s.yaml", ".m2/settings.xml", ".composer/auth.json", ".talos/config", ".config/rclone/rclone.conf"],
};

// ---------------------------------------------------------------- commands

const SECRET = /^secrets?(?:\.v1\.?)?(?:\/.*)?$/i;
const KUBE_VERB = /^(?:get|create|apply|patch|replace|label|annotate)$/;

// Is words[i] an output option that prints more than names? The value may be glued on, or be a variable.
function printsFields(words, i) {
    if (/^--template(?:=|$)/.test(words[i]))
        return true;
    const flag = /^(?:-[A-Za-z]{0,6}?o|--output)(?:=|$|(?=[^-]))(.*)$/.exec(words[i]);
    return flag !== null && !/^(?:name|wide)?$/.test(flag[1] || words[i + 1] || "");
}

// "kubectl get secret x -o yaml" under any name of kubectl. The option may follow a "$(... | ...)".
function printsSecret(words) {
    let verb = false;
    let armed = false;
    let fields = false;
    for (let i = 0; i < words.length; i++) {
        const word = words[i];
        if (word === "|")
            verb = fields = false;
        else if (KUBE_VERB.test(word))
            verb = true;
        else if (verb && (SECRET.test(word) || (words[i - 1] === "get" && word.startsWith("$"))))
            armed = true;
        fields ||= printsFields(words, i);
        if (armed && fields)
            return true;
    }
    return false;
}

// Commands whose purpose is to print a secret, a token or an app's settings: "tool word word", with "|" between
// alternatives. The words follow each other, with only options between them; one marked "~" may stand anywhere later.
// END: the command stops here. After " ! ": words that make it harmless. Names are from the vendors' documentation.
const KUBE = "kubectl|oc|k|kc|kube|kubecolor|k3s|microk8s|microk8s.kubectl|minikube";
const RUNNERS = "docker|docker-compose|podman|nerdctl|kubectl|oc|k|kc|kubecolor|microk8s.kubectl|fly|flyctl|heroku|railway|doppler|infisical|aws-vault|chamber|dotenvx|sops|cf|nomad exec|run|exec-env|ssh|debug|rsh|alloc";
const PRINTERS = [
    // clusters and registries; where the tool may have any name, its command stands first
    `${KUBE} create secret|token`, "create secret generic|docker-registry|tls", `${KUBE} edit|extract secrets?(\\.v1\\.?)?(/.*)?`, `${KUBE} (view|modify)[-_]secrets?`,
    "kubectl-view_secret|kubectl-view-secret|kubectl-modify_secret|kubectl-modify-secret", "config view ~--raw|--flatten", "kubeadm|k3s|k0s|rke2 token", "oc whoami ~-t|--show-token",
    "docker-credential get|store", "docker-credential-$", "docker|podman|nerdctl config inspect", "docker|podman|nerdctl secret inspect ~--showsecret", "docker|podman|nerdctl context export",
    "docker|podman|nerdctl|skopeo|buildah login ~-p.*|--password", "ecr|ecr-public|codeartifact get-login.*|get-authorization-token", "eks get-token", "acr login ~--expose-token", "crane auth get",
    "npm|pnpm|yarn|bun config|c list|ls", "npm|pnpm|yarn|bun token list|ls|create|END",
    "npm|pnpm|yarn|bun config|c|get|set ~.*_(auth|password).*|npm(Auth|Registries|Scopes).*|.*:(username|email|keyfile|certfile)",
    "helm|helm3 get values|all|manifest|hooks", "helm|helm3 registry log(in|out)", "helm|helm3 status|install|upgrade ~-o.*|--output", "$ get values|manifest",
    // clouds: secrets, tokens and keys, then settings
    "aws secretsmanager get-secret-value|batch-get-secret-value|get-random-password", "aws ssm get-parameter(s|s-by-path|-history)? ~--with-decryption",
    "aws kms decrypt|generate-data-key|generate-data-key-pair", "aws sts get-session-token|get-federation-token|assume-role.*", "aws iam create-access-key",
    "aws configure export-credentials", "aws configure get ~.*(secret_access_key|session_token)", "aws sso get-role-credentials", "aws rds generate-db-auth-token",
    "aws redshift get-cluster-credentials", "aws lambda get-function|get-function-configuration", "aws ecs describe-task-definition",
    "aws elasticbeanstalk describe-configuration-settings", "eb printenv",
    "gcloud secrets versions access", "gcloud auth print-(access|identity)-token", "gcloud auth application-default print-access-token", "gcloud kms decrypt",
    "gcloud sql generate-login-token", "gcloud services api-keys get-key-string", "gcloud run services describe ! status\\..*", "gcloud functions describe",
    "az keyvault secret show|download|set", "az account get-access-token", "az storage account show-connection-string", "az storage account keys list",
    "az cosmosdb|functionapp keys list", "az redis list-keys", "az acr credential show", "az ad sp create-for-rbac", "az ad app|sp credential reset", "az search admin-key show",
    "az servicebus|eventhubs namespace authorization-rule keys list", "az iot hub connection-string show", "az webapp deployment list-publishing-(credentials|profiles)",
    "az webapp|functionapp config appsettings list", "az webapp config connection-string list", "az staticwebapp secrets|appsettings list",
    "az containerapp secret show", "az containerapp secret list ~--show-values", "azd env get-values?", "azd auth token",
    "ibmcloud iam oauth-tokens", "oci secrets secret-bundle get", "scw secret version access", "doctl auth token", "doctl databases connection", "doctl registry docker-config",
    "databricks auth token", "databricks secrets get-secret",
    // infrastructure
    "vault read|unwrap|login", "vault kv get", "vault print token", "vault token create|lookup|renew", "vault operator init|rekey|generate-root",
    "vault write ~([^=]*/)?(login|secret-id|issue|creds|decrypt|export)(/.*)?", "consul kv get", "consul acl token create|read", "nomad var get",
    "terraform|tofu|terragrunt output ~-raw|-json", "terraform|tofu|terragrunt output [a-z_].*", "terraform|tofu|terragrunt show ~-json", "terraform|tofu|terragrunt state pull",
    "pulumi config get", "pulumi ~--show-secrets", "argocd account generate-token", "argocd admin initial-password",
    // password managers
    "op read|inject", "op item|document get", "op run ~--no-masking", "op signin ~--raw", "op service-account create",
    "bw get password|item|totp|notes|attachment", "bw list items", "bw export|unlock|login|generate", "bws secret get|list",
    "pass|gopass show|cat|grep|otp|generate", "lpass show|export|generate", "keepassxc-cli show|export|attachment-export|generate", "dcli password|note|secret|read|inject", "rbw get|code",
    "security find-(generic|internet)-password ~-[a-z]*[wg][a-z]*", "security dump-keychain ~-d", "secret-tool lookup|search", "kwallet-query ~-r|--read-password", "keyring get",
    // encrypted files
    "sops|age|rage ~-d|--decrypt", "sops decrypt", "ansible-vault view|decrypt", "gpg|gpg2 ~-[a-z]*d[a-z]*|--decrypt|--export-secret-(sub)?keys", "openssl ~-d|-decrypt", "eyaml decrypt",
    "git secret cat", "blackbox_cat", "helm secrets decrypt", "dotenvx get|decrypt|keypair", "kubeseal ~--recovery-unseal", "rails credentials:show",
    // secret stores of teams
    "doppler secrets ! --only-names|delete|upload|notes", "doppler configs tokens create", "doppler configure get ~token", "infisical secrets ! delete|folders|generate-example-env",
    "infisical export", "infisical user get token", "infisical login ~--plain", "akeyless get-secret-value", "conjur variable get", "chamber read|export|env", "credstash get|getall",
    "aws-vault export", "berglas access", "teller show|env|export|sh", "kamal secrets fetch|print|extract",
    // code hosting
    "gh auth token", "gh|glab auth status ~-t|--show-token", "gh auth git-credential get", "glab variable get|export", "glab variable list ~(-F|--output=)?json", "glab config get ~.*token",
    "git credential fill", "git credential-.* get", "git-credential-manager|git-credential-osxkeychain|git-credential-store|git-credential-libsecret get", "git config ~.*\\.(token|password|oauthtoken|extraheader)", "hf auth token",
    // settings of an app
    "docker|podman|nerdctl compose config|convert ! -q|--quiet|--(services|images|volumes|profiles|networks|models|hash)",
    "docker-compose|podman-compose config|convert ! -q|--quiet|--(services|images|volumes|profiles|networks|models|hash)",
    `${RUNNERS} ~(/usr/bin/)?env END`, `${RUNNERS} ~(/usr/bin/)?printenv`, "vercel env run ~env END", "vercel env run ~printenv", "kubectl|oc|k|kc|kubecolor|microk8s.kubectl set env ~--list",
    "heroku config|config:get|config:set|auth:token|pg:credentials:url|redis:credentials|authorizations:create", "netlify|ntl env:get|env:list",
    "fly|flyctl auth token", "fly|flyctl tokens create", "railway variables", "railway variable list|END", "wrangler auth token", "supabase status", "supabase projects api-keys",
    "firebase functions:config:get|functions:secrets:access|login:ci", "stripe listen ~--print-secret", "stripe config ~--list", "cf env|oauth-token|service-key",
    "dokku config|config:show|config:get|config:export", "rclone config show|dump", "rclone reveal", "pm2 env|jlist|prettylist",
];
const REACH = 40; // words read after the tool, so the time stays in line with the text
const MAX_WORK = 3e6; // words compared per command: far above any real one

// tool name -> its rules
const byTool = new Map();
const whole = (text) => new RegExp(`^(?:${text.replace(/\bEND\b/, "|[|&]|-.*|\\d?[<>].*")})(?:=.*)?$`, "i");
for (const line of PRINTERS) {
    const [rule, unless] = line.split(" ! ");
    const [names, ...steps] = rule.split(" ");
    const parsed = { steps: steps.map((step) => ({ later: step[0] === "~", word: whole(step.replace(/^~/, "")) })), unless: unless && whole(unless) };
    for (const name of names.split("|"))
        byTool.set(name, [...(byTool.get(name) ?? []), parsed]);
}
// Words that may stand between a tool and its command.
const PASSED_OVER = /^(?:-.*|alpha|beta|preview|compose|container|image|service)$/;

function follows(words, at, { steps, unless }, work) {
    let i = at + 1;
    for (const { later, word } of steps) {
        // the end of the words counts as an empty word
        while (!word.test(words[i] ?? "")) {
            work.done += 1;
            if (i >= words.length || i - at > REACH || !(later || PASSED_OVER.test(words[i]) || (i - 1 > at && words[i - 1].startsWith("-"))))
                return false;
            i++;
        }
        i++;
    }
    return !(unless && words.slice(at + 1, at + REACH).some((word) => unless.test(word)));
}

// "docker inspect" prints the environment, unless a format picks other fields or the object has none.
function inspects(words, at) {
    let i = at + 1;
    while (i - at <= REACH && PASSED_OVER.test(words[i] ?? ""))
        i++;
    if (words[i] !== "inspect")
        return false;
    const rest = words.slice(i + 1, i + REACH);
    if (rest.some((word, n) => /^(?:--type=)?(?:network|volume|node|plugin)$/.test(word) && (word[0] === "-" || rest[n - 1] === "--type")))
        return false;
    return !rest.some((word) => /^(?:-f|--format)(?:=|$)/.test(word)) || rest.some((word, n) => /^\.$|\.(?:Config|Spec|TaskTemplate|ContainerSpec|Env)$/.test(word)
        || (/^(?:-f=|--format=)?json$/.test(word) && !/^\.\w/.test(rest[n + 1] ?? "")));
}
const INSPECTED = new Set(["docker", "podman", "nerdctl", "skopeo"]);
// "pass work/db" prints the entry. "pass" is also an ordinary word, so only as the command itself with one path after it.
const END = whole("END");
const printsEntry = (words, at) => (at === 0 || /^sudo$|\$$/.test(words[at - 1])) && /^\w[\w.@-]*\/[\w.@/-]*$/.test(words[at + 1] ?? "")
    && END.test(words[at + 2] ?? "");

function printsStored(words, work) {
    return words.some((word, at) => {
        if (work.done > MAX_WORK)
            return true; // too much to inspect: fail closed
        const name = word.slice(word.lastIndexOf("/") + 1, 200).toLowerCase().replace(/\.exe$|(?<!^)@[\w.-]{1,40}$/, "")
            .replace(/^(docker-credential)-[^$].*/, "$1");
        // $VAULT_BIN stands for vault
        return (name[0] === "$" ? ["$", ...name.slice(1).split("_")] : [name]).some((tool) =>
            (byTool.get(tool) ?? []).some((rule) => follows(words, at, rule, work)) || (INSPECTED.has(tool) && inspects(words, at))
            || ((tool === "pass" || tool === "gopass") && printsEntry(words, at)));
    });
}

// What the variables and aliases set in this command stand for, so "V=vault; $V read x" is read as vault.
const ASSIGNED = /(?:^|[\s;&|("'])(alias\s{1,9})?([A-Za-z_]\w{0,40})=(?:"([^"\n]{1,80})"|'([^'\n]{1,80})'|([^\s"';|&()]{1,80}))/g;
function assigned(command) {
    const values = new Map();
    for (const [, alias, name, ...texts] of command.matchAll(ASSIGNED))
        values.set(alias ? name : `$${name}`, texts.find(Boolean).split(/\s+/).filter(Boolean).slice(0, 5));
    return values;
}

// Text that is not run: a comment, a commit message or branch name, a search pattern, the text of a pull request.
const NOT_RUN = /^\s{0,99}(?:git\s{1,9}(?:-C\s{1,9}\S{1,200}\s{1,9})?(?:commit|checkout|switch|branch|tag|merge|log|add|mv|rm)|[ef]?grep|rg(?!.{0,2000}--pre)|gh\s{1,9}(?:pr|issue|release)\s{1,9}(?:create|edit|comment))\s/;
const running = (statement) => /^\s{0,99}#/.test(statement) ? "" : /[$<>]\(|`/.test(statement) ? statement
    : statement.split("|").filter((part) => !NOT_RUN.test(part)).join("|");

// Does this shell text print or carry a login without naming a file? Quotes are taken out and every command inside
// is read, so sudo, "ssh host '...'", "docker exec" and "bash -c" change nothing.
function printsLogins(command) {
    const values = assigned(command);
    const work = { done: 0 };
    const flat = command.replace(/\\\r?\n/g, " ").replace(/\d?>&\d?|&>/g, " ").replace(/["'\\]/g, "").replace(/\$\{(\w+)\}/g, "$$$1");
    return flat.split(/;|\n|&&|\|\|/).some((statement) => {
        const words = running(statement).replace(/\|/g, " | ").split(/[\s,[\](){}`]+/).filter(Boolean)
            .flatMap((word) => values.get(word) ?? word);
        if (printsSecret(words))
            return true;
        const from = [0, ...words.flatMap((word, i) => word === "|" ? [i + 1] : [])];
        return from.some((start, n) => {
            return printsStored(words.slice(start, from[n + 1]), work);
        });
    });
}

// Settings that name a login file, and a denied name that stands for each.
const POINTERS = { KUBECONFIG: "kubeconfig", DOCKER_CONFIG: ".docker", NPM_CONFIG_USERCONFIG: ".npmrc", NPM_CONFIG_GLOBALCONFIG: "npmrc",
    REGISTRY_AUTH_FILE: ".config/containers/auth.json", HELM_REGISTRY_CONFIG: ".config/helm/registry.json",
    HELM_REPOSITORY_CONFIG: ".config/helm/repositories.yaml",
    TALOSCONFIG: "talosconfig", RCLONE_CONFIG: "rclone.conf" };
const NAMES = Object.keys(POINTERS).join("|");
const SETTING = new RegExp(`(?:\\b(${NAMES})["'\\]]{0,3}\\s{0,3}=\\s{0,3}|\\b(docker\\s{1,9}--config)[=\\s]\\s{0,9}`
    + `|--(?:kubeconfig|talosconfig|userconfig|globalconfig|authfile|registry-config|repository-config)[=\\s]\\s{0,9})["']?([^\\s"';|&()<>]+)`, "gi");
const USE = new RegExp(`\\$\\{?(${NAMES})\\b`, "gi");

// files: what the settings in this command point to. rest: the command without them, where "$KUBECONFIG" reads as a
// denied name. Using such a file is ordinary work; naming it again elsewhere in the command is not.
function loginPointers(command) {
    const files = [];
    const rest = command.replace(SETTING, (_, name, docker, value) => {
        const folder = docker !== undefined || /^DOCKER_CONFIG$/i.test(name ?? "");
        for (const file of folder ? [`${value}/config.json`] : value.split(":").filter(Boolean))
            files.push(file);
        return " ";
    }).replace(USE, (_, name) => POINTERS[name.toUpperCase()]);
    return { files, rest };
}

// ---------------------------------------------------------------- content

const QUOTE = `(?:\\\\{0,6}["'])?`; // also escaped, as in a JSON log
// Between a key and its value: line breaks, with the line numbers and diff marks that tools add.
const GAP = "(?:[\\s\\d\u2192|:>+-]|\\\\[nrt]){0,60}";
// "-12-" is how grep marks a line around a match
const key = (names) => `(?:(?<![\\w.-])|(?<=\\\\[nrt])|(?<=-\\d{1,9}-))${QUOTE}(?:${names})${QUOTE}\\s{0,9}:`;
// A value that is there: not a variable, a placeholder or "(protected)".
const VALUE = `\\s{0,9}[=:]\\s{0,9}${QUOTE}(?![$<{(*[]|REDACTED)[^\\s"'\\\\]{6}`;
const LOGIN_TEXT = new RegExp([
    // the next key is a registry host, unlike in an app's own "auths"
    `["']auths\\\\{0,6}["']\\s{0,9}:${GAP}\\{${GAP}\\\\{0,6}["'][\\w-]{0,99}[.:/]`,
    `["'](?:identity|registry)token\\\\{0,6}["']${VALUE}`,
    `client-(?:key|certificate)-data${QUOTE}\\s{0,9}:${GAP}${QUOTE}[A-Za-z0-9+/=]{24}`,
    `(?::_(?:authToken|password|auth)|(?<![\\w.])_authToken|npmAuth(?:Token|Ident))${QUOTE}${VALUE}`,
    `_authToken\\\\{0,6}["']\\s{1,9}\\\\{0,6}["'](?![$<{(*[])[^\\s"'\\\\]{6}`, // .yarnrc of Yarn 1
    `key=\\\\{0,6}["']ClearTextPassword\\\\{0,6}["']\\s{1,9}value=\\\\{0,6}["'](?![%$])[^\\s"'\\\\]`, // NuGet
    "(?:USER-SUPPLIED|COMPUTED) VALUES:",
].join("|"));
const BASIC = /(?<![A-Za-z0-9])auth\\{0,6}["']?\s{0,9}[:=]\s{0,9}(?:\\{0,6}["'])?([A-Za-z0-9+/]{8,})/g;
const IS_SECRET = new RegExp(`${key("kind")}${GAP}${QUOTE}Secret(?:List)?(?![\\w-])`);
const HAS_DATA = new RegExp(key("data|stringData"));
const IS_CONFIG = new RegExp(`${key("kind")}${GAP}${QUOTE}Config(?![\\w-])`);
const HAS_LOGIN = new RegExp(`(?<![\\w.-])${QUOTE}(?:token|password|id-token|access-token|refresh-token|client-secret)${QUOTE}${VALUE}`);
const BUN_INSTALL = /\[install[.\]]/; // the part of a bunfig.toml that may hold a registry login
// kubectl describe prints this one kind of Secret in clear, and only sizes for the others.
const ACCOUNT_TOKEN = new RegExp(`${key("token")}\\s{0,9}eyJ`);
const NEXT_DOCUMENT = /(?:\n|\\n)(?:[ \d]{0,9}(?:[\t\u2192:|+-]|\\t))?---[ \t]{0,9}(?=\r?\n|\\[rn])/;

const COLOUR = /(?:\x1b|\\u001b)\[[\d;]{0,20}[A-Za-z]/gi;

// A Docker "auth" value is user:password in base64.
function isBasic(value) {
    const text = Buffer.from(value.slice(0, 400), "base64").toString("latin1");
    return /^[!-9;-~][ -9;-~]{0,300}:[ -~]*$/.test(text);
}

// Does this text hold a login file, whatever its name was? For a copy, a KUBECONFIG elsewhere, a heredoc or a pipe.
function holdsLogins(coloured) {
    const text = coloured.replace(COLOUR, "");
    if (LOGIN_TEXT.test(text) || (BUN_INSTALL.test(text) && HAS_LOGIN.test(text)) || (text.includes("kubernetes.io/service-account-token") && ACCOUNT_TOKEN.test(text)))
        return true;
    for (const [, value] of text.matchAll(BASIC)) {
        if (isBasic(value))
            return true;
    }
    if (!IS_SECRET.test(text) && !IS_CONFIG.test(text))
        return false;
    return text.split(NEXT_DOCUMENT).some((part) => (IS_SECRET.test(part) && HAS_DATA.test(part))
        || (IS_CONFIG.test(part) && HAS_LOGIN.test(part)));
}

module.exports = { LOGIN_GLOBS, LOGIN_HINT, LOGIN_SAMPLES, printsLogins, loginPointers, holdsLogins };
