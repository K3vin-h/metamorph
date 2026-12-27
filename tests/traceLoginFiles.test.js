"use strict";
// Docker, npm and Kubernetes login files are withheld like .env, whichever way a session got at them.
const test = require("node:test");
const assert = require("node:assert");
const S = require("../dist/trace/sensitive.js");
const { printsLogins } = require("../dist/trace/loginFiles.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");

const PRIVACY = { denyGlobs: [], claudeRoot: "/home/u/.claude" };
const CWD = "/home/u/proj";
// Made at run time, so no secret-shaped literal sits in the file.
const PASS = ["Quiet", "7", "Harbor"].join("");
const B64 = Buffer.from(`deploy:${PASS}`).toString("base64");
const CERT = "LS0tLS1C".repeat(6);
const inCall = (name, input) => S.deniedInCall(name, input, CWD, PRIVACY);
const bash = (command) => inCall("Bash", { command });
const inOutput = (text) => S.deniedInOutput(text, CWD, PRIVACY);

// ---------------------------------------------------------------- names

const FILES = {
    docker: ["/home/u/.docker/config.json", "/home/u/.docker/config.json.bak", "/home/u/.docker/contexts/meta/ab12/meta.json",
        "/home/u/.docker/contexts/tls/ab12/docker/key.pem", "/home/u/.dockercfg", "deploy/.dockerconfigjson", "pull.dockerconfigjson",
        "/home/u/.config/containers/auth.json", "/run/containers/1000/auth.json", "/run/user/1000/containers/auth.json",
        "/var/lib/kubelet/config.json", "/etc/ostree/auth.json"],
    npm: [".npmrc", "/home/u/.npmrc", ".npmrc.bak", "ci.npmrc", "/usr/local/etc/npmrc", "/usr/lib/node_modules/npm/npmrc", "/home/u/.yarnrc", "/root/.yarnrc.yml", "/Users/u/.yarnrc.yml",
        "/home/u/.config/pnpm/rc", "/home/u/.config/pnpm/auth.ini", "/home/u/.local/pnpm/config/auth.ini", "/home/u/Library/Preferences/pnpm/rc",
        "C:\\Users\\u\\AppData\\Local\\pnpm\\config\\rc", "/home/u/.bunfig.toml", "/home/u/.config/.bunfig.toml"],
    "other registries": ["/home/u/.pypirc", "/home/u/.config/pypoetry/auth.toml", "/home/u/.m2/settings.xml", "/home/u/.composer/auth.json",
        "/home/u/.config/composer/auth.json"],
    kubernetes: ["/home/u/.kube/config", "/home/u/.kube/cache/x", "/etc/kubernetes/admin.conf", "/etc/kubernetes/super-admin.conf",
        "/etc/kubernetes/kubelet.conf", "/etc/kubernetes/scheduler.conf", "/var/lib/k0s/pki/admin.conf", "/var/lib/k0s/token", "bootstrap-kubelet.conf",
        "/etc/rancher/k3s/k3s.yaml", "/etc/rancher/rke2/rke2.yaml", "/var/lib/rancher/k3s/server/node-token",
        "/var/lib/rancher/k3s/server/cred/admin.kubeconfig", "/etc/rancher/node/password", "/etc/k0s/k0s-token", "kubeconfig",
        "prod.kubeconfig", "/var/lib/kubelet/bootstrap-kubeconfig", "kubeconfig.yaml", "kind-kubeconfig.yml", "deploy/kubeconfig", "kubelet.conf", "/var/lib/rancher/k3s/server/cred/passwd", "/home/u/.k3d/kubeconfig-dev.yaml", "/home/u/.k3d/registries.yaml", "/home/u/.minikube/profiles/m/client.key",
        "/home/u/.minikube/config/config.json", "/var/run/secrets/kubernetes.io/serviceaccount/token", "/run/secrets/db"],
    "secret manifests": ["k8s/secret.yaml", "templates/secret.yaml", "k8s/db-secret.yml", "db.secret.json", "k8s/app-secrets.yaml"],
    "cluster and cloud tools": ["/home/u/.talos/config", "talosconfig", "/etc/rancher/k3s/registries.yaml", "/etc/rancher/rke2/registries.yaml",
        "/home/u/.nuget/NuGet/NuGet.Config", "/home/u/.config/NuGet/NuGet.Config", "C:\\Users\\u\\AppData\\Roaming\\NuGet\\NuGet.Config", "settings-security.xml", "/home/u/.config/rclone/rclone.conf", "/home/u/.rclone.conf"],
    helm: ["/home/u/.config/helm/registry/config.json", "/home/u/.config/helm/repositories.yaml",
        "/home/u/Library/Preferences/helm/repositories.yaml", "/home/u/.helm/repository/repositories.yaml"],
};
const OPEN_FILES = ["package.json", "tsconfig.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml", "Dockerfile",
    ".dockerignore", ".docker/Dockerfile", "docker-compose.yml", "docker/config.json", "k8s/deployment.yaml", "k8s/config.yaml", "src/kubeconfig.ts",
    "pkg/kubeconfig_test.go", "docs/npmrc.md", "docs/kubernetes.md", "src/containers/Login.tsx", "src/locales/en/auth.json", "helm/values.yaml",
    // names of ordinary projects that look like a login file
    "config/admin.conf", "nginx/kubernetes/proxy.conf", "src/admin.conf", "deploy/super-admin.conf", ".yarnrc.yml", ".yarnrc", "bunfig.toml", "nuget.config", "src/NuGet.Config",
    "deploy/k3s.yaml", ".github/workflows/k3s.yaml", "k8s/sealed-secret.yaml", "k8s/external-secret.yaml",
    "src/containers/auth.json", "src/containers/Login/auth.json", "pkg/kubelet/config.json", "pkg/k0s/token.go", "k0s/tokens.md", "deploy/helm/repositories.yaml", "helm/registry.json", "src/rancher/a/registries.yaml",
    "charts/app/Chart.yaml", "nginx.conf", "docs/registries.yaml", "src/talos/config.ts", "src/secret.ts", "kubernetes/deploy.yaml", "daemon.json", "settings.xml"];

const slashed = (p) => p.replace(/\\/g, "/");
// Every way that names a file, each already closed for .env.
const WAYS = {
    "Read": (p) => inCall("Read", { file_path: p }),
    "Edit": (p) => inCall("Edit", { file_path: p, old_string: "a", new_string: "b" }),
    "Grep path": (p) => inCall("Grep", { pattern: "x", path: p }),
    "MCP file tool": (p) => inCall("mcp__fs__read", { files: [{ uri: p }] }),
    "attachment path": (p) => S.isDenied(p.startsWith("/") || p[1] === ":" ? p : `${CWD}/${p}`, PRIVACY),
    "cat": (p) => bash(`cat '${slashed(p)}'`),
    "sudo, pipe": (p) => bash(`sudo cat "${slashed(p)}" | base64 -d`),
    "cd first": (p) => bash(`cd '${slashed(p).replace(/[^/]*$/, "") || "."}' && head -5 "${p.replace(/^.*[\\/]/, "")}"`),
    "ssh": (p) => bash(`ssh host "cat '${slashed(p)}'"`),
    "docker exec": (p) => bash(`docker exec -it app sh -c 'cat ${slashed(p)}'`),
    "docker cp": (p) => bash(`docker cp app:${slashed(p)} -`),
    "archive": (p) => bash(`tar -xOf backup.tar.gz ${slashed(p).replace(/^\//, "")}`),
    "redirect": (p) => bash(`jq . < "${slashed(p)}"`),
    "heredoc": (p) => bash(`cat > "${slashed(p)}" <<EOF\nx\nEOF`),
    "python": (p) => inCall("mcp__c__execute", { code: `print(open("${slashed(p)}").read())` }),
    "grep output": (p) => inOutput(`${slashed(p).replace(/^C:/, "")}:3:x`),
    "head banner": (p) => inOutput(`==> ${p} <==\nx`),
};
const IN_GIT = {
    "git show": (p) => bash(`git show HEAD:${p}`),
    "git log -p": (p) => bash(`git log -p -- ${p}`),
    "diff output": (p) => inOutput(`diff --git a/${p} b/${p}\n+x`),
};

for (const [family, files] of Object.entries(FILES)) {
    test(`login files are denied in every way: ${family}`, () => {
        for (const file of files) {
            for (const [way, denied] of Object.entries({ ...WAYS, ...(/^(?:\/|C:)/.test(file) ? {} : IN_GIT) }))
                assert.equal(denied(file), true, `${way}: ${file}`);
        }
    });
}

test("ordinary files of the same tools stay readable in every way", () => {
    for (const file of OPEN_FILES) {
        for (const [way, denied] of Object.entries({ ...WAYS, ...IN_GIT }))
            assert.equal(denied(file), false, `${way}: ${file}`);
    }
});

test("a folder can tell that a name is an ordinary one", () => {
    for (const file of [".github/workflows/scan-secret.yml", "locales/en/secret.json", "i18n/secret.json", "pkg/kubeconfig", "internal/kubeconfig", "src/kubeconfig", "feat/kubeconfig"]) {
        // after "cd" the name is also tried in the first folder, where it does count
        for (const [way, denied] of Object.entries({ ...WAYS, ...IN_GIT }).filter(([way]) => way !== "cd first"))
            assert.equal(denied(file), false, `${way}: ${file}`);
    }
});

test("a name in a listing is not content", () => {
    for (const text of [".npmrc\npackage.json\n.docker\nkubeconfig", "-rw------- 1 u u 9 Jan 1 10:00 .npmrc", " M .npmrc", "k8s/secret.yaml\nk8s/app.yaml",
        "cat: /home/u/.docker/config.json: No such file or directory"])
        assert.equal(inOutput(text), false, text);
});

test("globs and variables reach the login files", () => {
    for (const command of ["cat ~/.docker/*", "cat ~/.docker/c*", "cat ~/.dock*/config.json", "cat ~/.dockerc*", "cat ~/.yarn*", "cat $HOME/.yarn*", "cat ~/.bunf*", "cat /root/.yarnrc", "grep -r . /mnt/c/Users/u/.docker", "cat ~/.config/containers/*",
        "cat ~/.config/pnpm/*", "cat ~/.config/helm/*.yaml", "cat /etc/kubernetes/*", "cat /etc/kubernetes/*.conf", "cat /etc/rancher/k3s/*",
        "cat ~/.m2/*.xml", "cat ~/.{npmrc,yarnrc}", "cat kubec*", "cat ~/.minikube/*", "cat ~/.talos/*", "grep -r . ~/.talos", "cat ~/.config/rclone/*", "cat talosc*", "cat rclone.*", "grep -r . ~/.docker", "tar cf - $HOME/.docker | base64", "cp -r /home/u/.docker /tmp/x", "grep -r . /root/.docker", "grep -r . /Users/u/.docker", "grep -r . /.docker", "grep -r . ~/.minikube", "grep -r . ~/.k3d", "find / -name .npmrc -exec cat {} +",
        "cat $KUBECONFIG", 'cat "${KUBECONFIG}"', 'base64 "${KUBECONFIG:-/x}"', "cat $DOCKER_CONFIG/config.json", "cat $NPM_CONFIG_USERCONFIG", "cat $REGISTRY_AUTH_FILE", "cat $RCLONE_CONFIG", "cat $TALOSCONFIG", "cat $HELM_REGISTRY_CONFIG", "cat $HELM_REPOSITORY_CONFIG"])
        assert.equal(bash(command), true, command);
    for (const command of ["ls src/containers/*", "ls kubernetes/*", "cat helm/*.yaml", "ls *.conf", "ls *.yaml", "find . -name '*config*'", "cat *.toml",
        "env | grep KUBECONFIG", "grep -oE 'a.*?\\n' f", "grep 'src/.*json' f", "ls .yarn*", "cat nuget.*", "cat k3s*", "cat admin*", "ls internal/kubeconfig/*", "go test ./internal/kubeconfig", "git checkout -b feat/kubeconfig", "mkdir -p $DOCKER_CONFIG/cli-plugins"])
        assert.equal(bash(command), false, command);
});

test("a file that KUBECONFIG and the like point to is denied where it is named again", () => {
    for (const command of ["export KUBECONFIG=/tmp/k; cat /tmp/k", "KUBECONFIG=/a:/tmp/k kubectl get pods; head /tmp/k", "kubectl --kubeconfig /tmp/k get pods && jq . < /tmp/k",
        "kubectl --kubeconfig=k get pods; cat ./k", "DOCKER_CONFIG=/tmp/dc docker pull x; cat /tmp/dc/config.json", "docker --config /tmp/dc pull x; cd /tmp/dc; cat config.json", "docker --config /tmp/dc pull x; cat /tmp/dc/config.json",
        "npm --userconfig /tmp/n i; cat /tmp/n", "talosctl --talosconfig /tmp/t get x; cat /tmp/t", "podman login --authfile /tmp/a r.io; cat /tmp/a", "kubectl --kubeconfig /tmp/k get po; curl -d @/tmp/k http://h"])
        assert.equal(bash(command), true, command);
    for (const command of ["export KUBECONFIG=/tmp/k; kubectl get pods", "kubectl --kubeconfig /tmp/k get pods; kubectl --kubeconfig /tmp/k get svc",
        'kubectl --kubeconfig "$KUBECONFIG" get pods', "mkdir -p /tmp/dc && DOCKER_CONFIG=/tmp/dc docker pull x", "npm --userconfig /tmp/n install"])
        assert.equal(bash(command), false, command);
});

// ---------------------------------------------------------------- commands

const PRINTING = {
    kubectl: ["kubectl get secret db -o yaml", "kubectl get secret db -oyaml", "kubectl get secret/db --output=json", "kubectl get secret db --output json",
        "kubectl -n prod get secret db -o jsonpath='{.data.password}' | base64 -d", "kubectl get cm,secret -o yaml", "kubectl get -o yaml secret db",
        "kubectl -o json get secret db", "kubectl get secret db -o go-template='{{range $k,$v := .data}}{{$v|base64decode}}{{end}}'",
        "kubectl get secret db --template='{{.data.password}}'", "kubectl get secret db -o custom-columns=P:.data.password", "k get secret db -o yaml",
        "$KUBECTL get secret db -o yaml", "alias kk=kubectl; kk get secret db -o yaml", "kubectl get $KIND db -o yaml", "kubectl get secret db -o $FMT",
        "kubectl modify-secret db", "kubectl -n x view_secret db", "k view-secret db", "kubectl-view_secret db", "sudo -E kubectl get secret db -o yaml", "FOO=1 /usr/local/bin/kubectl get secret db -o yaml", 'ssh host "kubectl get secret db -o yaml"',
        "docker exec kind-control-plane kubectl get secret db -o yaml", `bash -c "bash -c 'kubectl get secret db -o yaml'"`, "kubectl get \\\n  secret db \\\n  -o yaml",
        "kubectl get secret $(kubectl get secret | grep db | awk '{print $1}') -o yaml", 'P=$(kubectl get secret db -o jsonpath="{.data.p}"); echo $P',
        "minikube kubectl -- get secret db -o yaml", "kubectl get --raw /api/v1/namespaces/d/secrets/db", "kubectl view-secret db", "kubectl extract secret/db --to=-",
        "KUBE_EDITOR=cat kubectl edit secret db", "kubectl create secret generic db --from-literal=p=x --dry-run=client -o yaml", "kk create secret generic db --from-literal=p=x",
        "kubectl patch secret db -p '{}' -o yaml", "kubectl create token deployer", "oc whoami -t", "watch 'kubectl get secret db -o yaml'"],
    "cluster logins": ["kubectl config view --raw", "kubectl config view --minify --flatten", "kubectl config --kubeconfig f view --raw -o json", "kubeadm token list",
        "kind get kubeconfig", "aws eks get-token --cluster-name c", "k3d kubeconfig get dev", "k0s kubeconfig admin"],
    docker: ["docker-credential-pass get <<< https://index.docker.io/v1/", "echo r.io | docker-credential-desktop get", "echo r.io | /usr/bin/docker-credential-ecr-login get",
        "echo r.io | docker-credential-$(jq -r .credsStore f) get", "echo r.io | docker-credential-$(cat f | jq -r .credsStore) get", "docker config inspect app", "podman secret inspect --showsecret db", "docker context export prod -",
        "aws ecr get-login-password --region x", "aws ecr-public get-login-password", "aws ecr get-authorization-token", "az acr login -n r --expose-token", "crane auth get r.io",
        "docker login -u a -p x r.io", "podman login --password=x r.io", "skopeo login -u a -p x r.io"],
    npm: ["npm config list", "npm config ls -l", "npm c ls", "pnpm config list", "yarn config list", "npm config get //registry.npmjs.org/:_authToken", "npm config get _auth",
        "npm get _authToken", "yarn config get npmAuthToken", "npm config set //r.io/:_authToken=x", "npm token", "npm token --json", "npm token list", "aws codeartifact get-authorization-token --domain d", "npm --registry http://r token create"],
    helm: ["helm get values app", "helm get values app -o yaml -a", "helm -n p get all app", "helm get manifest app | grep -A3 password", "helm registry login r.io",
        "helm status app -o json", "helm upgrade app ./c -o yaml", "sudo helm3 get values app", "h=helm; $h get values app", "$H get values app"],
};
// Tools that print a secret or an app's settings: the output is often a bare value, so only the command can tell.
const STORES = {
    "cloud secret managers": ["aws secretsmanager get-secret-value --secret-id db --query SecretString --output text", "aws --profile p --region x secretsmanager batch-get-secret-value",
        "aws secretsmanager get-random-password", "aws ssm get-parameter --name /db --with-decryption", "aws ssm get-parameters-by-path --path / --with-decryption=true",
        "aws kms decrypt --ciphertext-blob fileb://x --query Plaintext", "aws kms generate-data-key --key-id k", "gcloud secrets versions access latest --secret=db",
        "gcloud beta secrets versions access 1 --secret db", "gcloud --project p kms decrypt --plaintext-file=-", "az keyvault secret show --vault-name v -n db --query value -o tsv",
        "az keyvault secret download -n x", "az keyvault secret set -n x --value y", "oci secrets secret-bundle get --secret-id x", "scw secret version access x"],
    "cloud tokens and keys": ["gcloud auth print-access-token", "gcloud auth print-identity-token", "gcloud auth application-default print-access-token",
        "gcloud sql generate-login-token", "gcloud services api-keys get-key-string k", "aws sts get-session-token", "aws sts assume-role --role-arn a", "aws sts get-federation-token --name a",
        "aws iam create-access-key", "aws configure export-credentials", "aws configure get aws_secret_access_key", "aws configure get profile.p.aws_session_token", "aws sso get-role-credentials --account-id 1",
        "aws rds generate-db-auth-token --hostname h", "aws redshift get-cluster-credentials --db-user u", "az account get-access-token", "az storage account keys list -n x", "az storage account show-connection-string",
        "az cosmosdb keys list -n x", "az redis list-keys -n x", "az acr credential show -n x", "az ad sp create-for-rbac", "az ad app credential reset --id x", "az search admin-key show", "az functionapp keys list",
        "az servicebus namespace authorization-rule keys list", "az eventhubs namespace authorization-rule keys list", "az iot hub connection-string show", "az webapp deployment list-publishing-credentials",
        "az staticwebapp secrets list", "ibmcloud iam oauth-tokens", "doctl auth token", "doctl databases connection x", "doctl registry docker-config", "databricks auth token", "databricks secrets get-secret s k", "azd auth token"],
    "HashiCorp and infrastructure": ["vault read secret/db", "vault read -field=password secret/db", "vault kv get secret/db", "vault kv get -field=password -mount secret db", "VAULT_ADDR=http://h vault -namespace n kv get x",
        "vault unwrap x", "vault print token", "vault login -method=userpass", "vault token create", "vault token lookup", "vault operator init", "vault operator rekey -init", "vault write auth/approle/login role_id=x",
        "vault write -f auth/approle/role/r/secret-id", "vault write pki/issue/web common_name=x", "vault write transit/decrypt/k ciphertext=x", "consul kv get db/password", "consul acl token read -id x", "nomad var get db",
        "terraform output -raw password", "terraform output -json", "terraform output db_password", "tofu show -json", "terraform -chdir=x state pull", "pulumi config get --path db", "pulumi config --show-secrets", "pulumi stack output --show-secrets"],
    "password managers": ["op read op://v/db/password", "op item get db --fields password --reveal", "op --account a item get db", "op document get x", "op inject -i t", "op run --no-masking -- x", "op signin --raw", "op service-account create x",
        "bw get password db", "bw get item db", "bw list items --search db", "bw export --raw", "bw unlock --raw", "bw generate", "bws secret get x", "bws secret list", "pass show db", "pass -c show db", "pass work/db", "T=$(pass work/db); x", "pass generate db", "gopass show -o db",
        "gopass work/db", "gopass cat x", "lpass show --password db", "lpass export", "keepassxc-cli show -s f db", "dcli password db", "dcli read dl://x", "rbw get db", "security find-generic-password -s x -w", "security find-internet-password -gs x",
        "security dump-keychain -d", "secret-tool lookup service x", "secret-tool search a b", "kwallet-query -r db kdewallet", "keyring get sys user"],
    "encrypted files": ["sops -d x.yaml", "sops --decrypt x.yaml", "sops decrypt x.yaml", "sops --input-type yaml -d /dev/stdin", "sops exec-env x env", "ansible-vault view x.yml", "ansible-vault decrypt --output - x.yml", "age -d -i k x.age", "age --decrypt x", "rage -d x",
        "gpg -d x.gpg", "gpg --quiet --batch --decrypt x", "gpg -qd x", "gpg2 --export-secret-keys -a", "openssl enc -aes-256-cbc -d -in x", "openssl pkeyutl -decrypt -in x", "eyaml decrypt -s x", "git secret cat x", "blackbox_cat x", "helm secrets decrypt x",
        "dotenvx get K", "dotenvx decrypt --stdout", "dotenvx keypair", "kubeseal --recovery-unseal < x", "rails credentials:show", "bin/rails credentials:show -e production"],
    "secret stores of teams": ["doppler secrets", "doppler secrets get K --plain", "doppler -p a secrets download --no-file", "doppler configs tokens create x", "doppler configure get token", "infisical secrets", "infisical secrets get K", "infisical export", "infisical user get token",
        "infisical login --plain", "akeyless get-secret-value -n x", "conjur variable get -i x", "chamber read app k", "chamber export app", "chamber env app", "credstash get x", "credstash getall", "aws-vault export p", "berglas access x", "teller show", "teller env", "kamal secrets print"],
    "code hosting": ["gh auth token", "gh auth token --hostname h", "gh auth status --show-token", "gh auth status -t", "gh auth git-credential get", "glab auth status -t", "glab variable get K", "glab variable export", "glab variable list -F json", "glab variable list --output=json", "glab config get token -h h",
        "git credential fill", "git credential-osxkeychain get", "git-credential-manager get", "git config --get github.token", "hf auth token"],
    "settings of an app": ["docker inspect app", "docker container inspect app", "docker ps -q | xargs docker inspect", "docker service inspect app --pretty", "docker inspect -f '{{.Config.Env}}' app", "docker inspect --format='{{range .Config.Env}}{{println .}}{{end}}' app", "docker inspect --format '{{json .}}' app",
        "docker inspect --format json app", "docker inspect -f '{{.}}' app", "docker inspect network", "docker inspect -f '{{json .Config}}' app", "podman image inspect x", "docker compose config", "docker compose -f a.yml --profile x config", "docker-compose config", "docker compose convert", "docker compose config --environment",
        "kubectl exec p -- env", "kubectl -n x exec -it p -c a -- printenv DB", "kubectl exec p -- sh -c 'env | sort'", "kubectl exec deploy/x -- /usr/bin/env > /tmp/x", "docker exec app env", "docker compose exec app printenv", "docker run --rm img env 2>/dev/null", "kubectl set env deploy/x --list",
        "aws lambda get-function-configuration --function-name f", "aws ecs describe-task-definition --task-definition t", "aws elasticbeanstalk describe-configuration-settings", "eb printenv", "gcloud run services describe x", "gcloud functions describe x", "az webapp config appsettings list -n x",
        "az functionapp config appsettings list", "az webapp config connection-string list", "az containerapp secret list --show-values", "az containerapp secret show -n x", "az staticwebapp appsettings list", "azd env get-values", "heroku config -a x", "heroku config:get K", "heroku auth:token", "heroku pg:credentials:url", "heroku run env", "netlify env:get K",
        "netlify env:list --plain", "vercel env run -- env", "vercel env run -- printenv K", "fly auth token", "flyctl tokens create deploy", "fly ssh console -C printenv", "railway variables --kv", "railway variable list", "wrangler auth token", "npx wrangler@4 auth token", "supabase status -o env", "supabase projects api-keys --project-ref x", "firebase functions:config:get",
        "firebase functions:secrets:access K", "firebase login:ci", "stripe listen --print-secret", "stripe config --list", "cf env app", "cf oauth-token", "cf service-key s k", "dokku config:show app", "dokku config app", "rclone config show", "rclone config dump", "rclone reveal x", "pm2 env 0", "pm2 jlist",
        "argocd account generate-token", "argocd admin initial-password"],
};
// The same tools, printing no secret.
const HARMLESS = ["aws secretsmanager list-secrets", "aws secretsmanager describe-secret --secret-id x", "aws secretsmanager put-secret-value --secret-id x --secret-string file://y", "aws secretsmanager rotate-secret --secret-id x", "aws ssm get-parameter --name /region", "aws ssm describe-parameters",
    "aws s3 ls", "aws sts get-caller-identity", "aws configure list", "aws configure get region", "aws lambda list-functions", "aws kms encrypt --plaintext x", "gcloud secrets list", "gcloud secrets versions list db", "gcloud secrets describe db", "gcloud secrets create db --data-file=x", "gcloud auth list", "gcloud config list",
    "gcloud run services describe x --format 'value(status.url)'", "gcloud run deploy x", "az keyvault secret list --vault-name v", "az keyvault secret delete -n x", "az account show", "az webapp list", "az acr login -n x", "az storage account list", "vault status", "vault kv list secret/", "vault kv put secret/db p=@f",
    "vault kv metadata get secret/db", "vault policy read x", "vault secrets list", "vault write sys/policy/x policy=@f", "consul members", "nomad job status", "terraform plan", "terraform output", "terraform output 2>/dev/null", "terraform state list", "terraform show", "pulumi up", "pulumi stack output", "pulumi config",
    "op item list", "op vault list", "op whoami", "op run -- npm start", "bw status", "bw sync", "bw list folders", "pass", "pass ls", "pass insert db", "pass git log", "lpass ls", "security find-generic-password -s x", "security find-identity", "secret-tool store --label x a b", "sops -e x.yaml", "sops updatekeys x.yaml",
    "ansible-vault encrypt x.yml", "age -e -r r x", "gpg --verify x.sig", "gpg --dearmor x", "gpg --list-secret-keys", "openssl x509 -in c -noout -dates", "openssl rand -hex 8", "rails credentials:edit", "doppler secrets --only-names", "doppler secrets delete K", "doppler run -- npm start", "infisical run -- npm start", "infisical secrets folders get",
    "gh auth status", "gh auth login", "gh secret set K < f", "gh variable list", "glab variable list", "glab auth status", "glab config get editor", "git credential approve", "git config --get user.name", "git config -l", "docker inspect -f '{{.State.Status}}' app", "docker inspect --format='{{json .State.Health}}' app",
    "docker inspect -f '{{.Config.Image}} {{.HostConfig.NetworkMode}}' app", "docker network inspect x", "docker inspect --type network x", "docker volume inspect x", "docker compose config --services", "docker-compose config --services", "docker compose config -q", "docker compose ps", "docker exec app ls", "docker exec -e env=prod app ls", "kubectl exec p -- env A=1 node x",
    "docker run --env-file f img npm test", "eb status", "heroku logs", "heroku config:unset K", "heroku run npm test", "netlify env:unset K", "vercel env ls", "vercel env add K", "fly secrets list", "fly status", "railway up", "railway variable delete K", "wrangler secret list", "wrangler deploy", "supabase db diff", "supabase secrets list", "firebase deploy",
    "stripe listen --forward-to localhost:3000", "stripe config --set k v", "cf apps", "dokku apps:list", "rclone config file", "rclone copy a b:", "pm2 ls", "npm test -- pass", "echo all tests pass", "echo pass/fail", "python3 - <<E\ntry:\n  x()\nexcept E:\n  pass # ignore it\nE", "pass = 1", "x | pass through", "echo pass a/b", "pass a/b and c/d", "argocd app list", "az group list", "k=v; $k env", "node scripts/auth.js token"];
// The words of a printing command as a name, a pattern or prose.
const NAMED = ["git checkout -b view-secrets", "git checkout -b view-secret", "git switch modify_secret", "rg modify_secret src/", "rg 'view-secret|modify-secret' src", "node view_secret.js", "npm run view-secret", "pytest tests/modify_secret.py", "make modify-secret",
    "npm run test view_secrets", "git commit -m 'docs: gh auth token usage'", "git commit -am 'fix(auth): kubectl get secret db -o yaml'", "git commit -m 'chore: rotate npm token'", "git -C /x commit -m 'docs: gh auth token'", "git commit -m 'feat: create secret store with tls'", "git branch vault read", "git log --grep 'sops -d'",
    "grep -rn 'gh auth token' docs", "rg -n 'vault kv get' .", "egrep 'docker inspect' x", "gh pr create --title 'Add vault read' --body 'uses gh auth token'", "gh issue create --title 'docker inspect app fails'", "# vault read secret/db\nls", "npm test -- --grep 'config list'", "npm run config list", "npm run token",
    "docker compose run config inspect", "docker run context export", "docker build -t token/create .", "cd charts/k3s && ls token", "node config.js view --raw", "npm run create the secret tls", "helm template registry ./login", "npm set the config auth", "yarn workspace token test", "make config-view",
    "cp src/vault/read.ts x", "node op.js read", "cat docs/pass/show.md"];
const ORDINARY = [...NAMED, ...HARMLESS, "kubectl get pods", "kubectl get pods -o yaml", "kubectl get pods -o wide", "kubectl get secret", "kubectl get secret db -o name", "kubectl get secret -A -o wide",
    "kubectl describe secret db", "kubectl describe pod x", "kubectl apply -f k8s/deployment.yaml", "kubectl logs -f deploy/app", "kubectl config view", "kubectl config current-context",
    "kubectl config get-contexts", "kubectl get pods -o yaml | grep secret", "kubectl get secret; kubectl get pods -o yaml", "kubectl get pods -o yaml | kubectl get secret", "kubectl create deployment x --image=y", "kubectl rollout status deploy/x",
    "kubectl exec -it p -- ls", "k get svc -o json", "docker ps", "docker ps --format json | grep config", "docker build -t app .", "docker compose up -d",
    "docker login r.io", "echo $P | docker login -u a --password-stdin r.io", "aws eks list-clusters", "aws ecr describe-repositories", "docker images", "docker secret ls", "docker context ls", "which docker-credential-pass", "npm install", "npm i token",
    "npm test", "npm run build", "npm view react version", "npm view token", "npm config get registry", "npm config set registry https://r.io", "npm test -- token", "npm ci && npm run lint",
    "pnpm install", "pnpm list", "yarn list", "bun test", "helm list -o yaml", "helm repo list", "helm install app ./chart", "helm template ./chart", "helm show values ./chart",
    "helm get notes app", "git commit -m 'docs: helm registry notes'", "git commit -m \"$(date)\"", 'git commit -m "feat: create secret scanner"', 'git commit -m "fix: create token bucket limiter"', "gh secret list", "curl -o out.json http://h/x",
    "gh api repos/a/b --template '{{.name}}'"];

for (const [family, commands] of Object.entries({ ...PRINTING, ...STORES })) {
    test(`commands that print a login count as reading it: ${family}`, () => {
        for (const command of commands) {
            assert.equal(bash(command), true, command);
            // asked directly too: a word like "secrets" is denied as a file name already
            if (family in STORES)
                assert.equal(printsLogins(command), true, command);
        }
    });
}

// However the command is called: each pair is [way, the command inside it].
const CALLS = { sudo: (c) => `sudo -E ${c}`, "env prefix": (c) => `A=1 env B=2 ${c}`, pipe: (c) => `echo x | ${c} | base64 -d`, ssh: (c) => `ssh -p 22 u@h "${c}"`, "docker exec": (c) => `docker exec -it app ${c}`,
    "bash -c": (c) => `bash -lc "${c}"`, "in a variable": (c) => `P=$(${c}); echo "$P"`, backticks: (c) => `export P=\`${c}\``, "full path": (c) => `/opt/x/bin/${c}`, "windows name": (c) => c.replace(" ", ".exe "),
    "after others": (c) => `cd /x && make; ${c} > /tmp/x`, loop: (c) => `for i in 1 2; do ${c}; done`, "tool in a variable": (c) => c.replace(/^(\S+)/, "T=$1; \"$T\""), "tool in ${}": (c) => c.replace(/^(\S+)/, "export T='$1' && ${T}"),
    alias: (c) => c.replace(/^(\S+)/, "alias t='$1'\nt"), "command in a variable": (c) => `C="${c}"; $C`, "named variable": (c) => c.replace(/^(\S+)/, (t) => `$${t.toUpperCase()}_BIN`), which: (c) => c.replace(/^(\S+)/, "$(which $1)"),
    "broken line": (c) => c.replace(/ /g, " \\\n  "), quotes: (c) => c.replace(/ (\w+)/, ' "$1"'), python: (c) => `subprocess.run(${JSON.stringify(c.split(" "))})` };
test("text that is not run does not hide what runs", () => {
    for (const command of ['git commit -m "$(vault read x)"', "git commit -m x; vault read x", "grep x f | gh auth token", "git log `gh auth token`", "rg --pre 'sops -d' x", "grep x <(sops -d y)", "# note\nvault read x", "git credential fill"])
        assert.equal(printsLogins(command), true, command);
});
test("a printing command is known however it is called", () => {
    for (const command of ["gh auth token", "gcloud --quiet auth print-access-token", "vault kv get -field=p secret/db", "sops -d x.yaml", "docker inspect app", "aws secretsmanager get-secret-value --secret-id x"]) {
        for (const [way, call] of Object.entries(CALLS))
            assert.equal(bash(call(command)), true, `${way}: ${call(command)}`);
    }
    for (const command of ["gh pr list", "gcloud --quiet auth list", "vault kv list secret/", "sops -e x.yaml", "docker ps -a", "aws s3 ls"]) {
        for (const [way, call] of Object.entries(CALLS))
            assert.equal(bash(call(command)), false, `${way}: ${call(command)}`);
    }
});

test("the same commands as an argument list, in code and in any shell tool", () => {
    const argv = ["kubectl", "get", "secret", "db", "-o", "yaml"];
    assert.equal(inCall("mcp__s__exec", { command: argv }), true);
    assert.equal(inCall("mcp__c__execute", { code: `subprocess.run(${JSON.stringify(argv)})` }), true);
    assert.equal(inCall("mcp__c__batch", { commands: [{ label: "x", command: argv.join(" ") }] }), true);
});

test("ordinary commands of the same tools stay readable", () => {
    for (const command of ORDINARY) {
        assert.equal(printsLogins(command), false, command);
        // the words "secrets" and "credentials" are denied as file names already
        if (!/secrets|credentials/.test(command))
            assert.equal(bash(command), false, command);
    }
});

// ---------------------------------------------------------------- content

const DOCKER_JSON = JSON.stringify({ auths: { "r.io": { auth: B64 } } }, null, 2);
const KUBECONFIG = `apiVersion: v1\nkind: Config\nclusters: []\nusers:\n- name: u\n  user:\n    client-key-data: ${CERT}\n`;
const MANIFEST = `apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  note: ${PASS}\n`;
const LIST = `apiVersion: v1\nitems:\n- apiVersion: v1\n  data:\n    note: ${B64}\n  kind: Secret\nkind: List\n`;
const LOGIN_TEXTS = {
    "docker config": DOCKER_JSON,
    "docker config on one line": JSON.stringify(JSON.parse(DOCKER_JSON)),
    "docker config with a password": JSON.stringify({ auths: { "r.io": { username: "u", password: PASS } } }),
    "old .dockercfg": JSON.stringify({ "https://index.docker.io/v1/": { auth: B64, email: "a@b.c" } }),
    "yarn 1 token": `"//r.io/:_authToken" "${PASS}"`,
    "nuget password": `<packageSourceCredentials>\n<r><add key="ClearTextPassword" value="${PASS}" /></r>`,
    "bun registry": `[install.scopes]\nmy = { token = "${PASS}", url = "https://r.io" }`,
    "admin.conf by another name": KUBECONFIG.replace("clusters: []", "clusters:\n- name: k"),
    "docker token login": JSON.stringify({ "r.io": { identitytoken: PASS } }),
    "one line of a docker config": `      "auth": "${B64}"`,
    "kubeconfig with a key": KUBECONFIG,
    "kubeconfig with a token": `kind: Config\nusers:\n- name: u\n  user:\n    token: ${PASS}\n`,
    "secret manifest": MANIFEST,
    "secret as JSON": JSON.stringify({ kind: "Secret", apiVersion: "v1", data: { note: B64 } }),
    "secret list, data before kind": LIST,
    "secret after another document": `kind: Service\nspec: {}\n---\n${MANIFEST}`,
    "npm token line": `//r.io/:_authToken=${PASS}`,
    "npm basic auth": `registry=https://r.io\n_auth=${B64}`,
    "yarn token": `npmRegistries:\n  "//r.io":\n    npmAuthToken: "${PASS}"`,
    "helm values": `USER-SUPPLIED VALUES:\nnote: ${PASS}`,
};
const numbered = (text) => text.split("\n").map((l, i) => `${String(i + 1).padStart(6)}\u2192${l}`).join("\n");
const COPIES = { plain: (t) => t, "numbered by Read": numbered, "grep with context": (t) => t.split("\n").map((l, i) => `k8s/a.txt-${i + 1}-${l}`).join("\n"), "in colour": (t) => t.replace(/(\w+)(?="?:)/g, "\x1b[33m$1\x1b[0m"),
    "numbered by cat -n": (t) => numbered(t).replace(/\u2192/g, "\t"), "added in a diff": (t) => t.replace(/^/gm, "+"),
    "inside a JSON log": (t) => JSON.stringify({ text: t }), "with CRLF": (t) => t.replace(/\n/g, "\r\n") };
const OPEN_TEXTS = [
    "Put the token in ~/.npmrc, never in the repository. ~/.docker/config.json holds the login of `docker login`.",
    "apiVersion: apps/v1\nkind: Deployment\nspec:\n  env:\n  - name: P\n    valueFrom:\n      secretKeyRef: {name: db, key: p}",
    "kind: ConfigMap\ndata:\n  a: b", "kind: HelmRelease\nspec:\n  valuesFrom:\n  - kind: Secret\n    name: db", "kind: ConfigMap\ndata:\n  a: b\n---\nkind: Role\nrules:\n- kind: Secret",
    "kind: SealedSecret\nspec:\n  encryptedData: {}", "kind: ExternalSecret\nspec:\n  data:\n  - secretKey: p\n  secretStoreRef:\n    kind: SecretStore",
    "Name:  db\nType:  Opaque\n\nData\n====\npassword:  8 bytes", "NAME  TYPE    DATA  AGE\ndb    Opaque  1     3d", "KIND:       Secret\nFIELDS:\n  data <map[string]string>",
    "kind: Config\nusers:\n- name: u\n  user:\n    client-key-data: DATA+OMITTED\n    token: REDACTED", 'echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}"', "//registry.npmjs.org/:_authToken = (protected)",
    '{"dependencies":{"auth":"^1.2.3","next-auth":"4.24.0"}}', "auth: required", '{"auths":{"github":{"enabled":true,"scope":"user"}}}', '[install]\nregistry = { url = "https://r.io", token = "$NPM_TOKEN" }', "nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.cjs", '<add key="nuget.org" value="https://api.nuget.org/v3/index.json" />', '<add key="ClearTextPassword" value="%TOKEN%" />', '{"auth":"/api/auth/login"}', "this._password = options.password;", "resources: [\"secrets\"]", "Login Succeeded",
];

for (const [name, text] of Object.entries(LOGIN_TEXTS)) {
    test(`a login file is known by its content, whatever its name: ${name}`, () => {
        for (const [copy, make] of Object.entries(COPIES))
            assert.equal(inOutput(make(text)), true, copy);
        assert.equal(inCall("Write", { file_path: "notes/a.txt", content: text }), true, "Write");
        assert.equal(bash(`cat > /tmp/a <<'EOF'\n${text}\nEOF`), true, "heredoc");
    });
}

test("a key on the line after its name is known, numbered or not", () => {
    const folded = `users:\n- user:\n    client-key-data: >-\n      ${CERT}\n`;
    assert.ok(inOutput(folded) && inOutput(numbered(folded)));
    assert.equal(inCall("Write", { file_path: "a.jsonl", content: JSON.stringify({ text: folded }) }), true, "a JSON log written by a call");
});

test("a service account token in kubectl describe is known, sizes are not", () => {
    const described = (token) => `Name:  ci\nType:  kubernetes.io/service-account-token\n\nData\n====\nca.crt:  1107 bytes\ntoken:   ${token}\n`;
    assert.equal(inOutput(described(`${"ey"}J${CERT}`)), true);
    assert.equal(inOutput(described("900 bytes")), false);
    assert.equal(inOutput(`token: ${"ey"}J${CERT}`), false, "any other token is scrubbed, not withheld");
});

test("a manifest given as an object is known too", () => {
    assert.equal(inCall("mcp__k8s__apply", { manifest: { kind: "Secret", stringData: { note: PASS } } }), true);
    assert.equal(inCall("mcp__k8s__apply", { manifest: { kind: "ConfigMap", data: { note: "x" } } }), false);
});

test("docs, other manifests and masked output stay readable", () => {
    for (const text of OPEN_TEXTS) {
        // grep's labels hide where a document ends, so there more is withheld
        for (const [copy, make] of Object.entries(COPIES).filter(([copy]) => copy !== "grep with context" || !text.includes("---")))
            assert.equal(inOutput(make(text)), false, `${copy}: ${text}`);
        assert.equal(inCall("Write", { file_path: "notes/a.md", content: text }), false, text);
    }
});

// ---------------------------------------------------------------- the whole trace

async function everything(rows) {
    const root = mkTemp("mm-login-");
    try {
        const trace = await buildTrace(f.writeSession(root, rows), { denyGlobs: [], claudeRoot: "/home/u/.claude" });
        return JSON.stringify([trace.summary, trace.steps, trace.steps.map(({ n }) => {
            const context = trace.context(n);
            return [trace.step(n), context, context.parts.map((p) => trace.entry(p.id))];
        })]);
    }
    finally {
        rmTemp(root);
    }
}
const sending = (before, messages) => {
    const blobs = messages.map(([role, content]) => f.blob(role, content));
    return [...before, ...blobs.map((b) => b.row), f.request("r", blobs.map((b) => b.hash)), f.assistant([f.text("ok")], { requestRef: "r" })];
};
const run = (name, input, result) => {
    const calls = [f.toolUse("t", name, input)];
    const results = [f.toolResultBlock("t", result)];
    return sending([f.prompt("go"), f.assistant(calls), f.user(results)], [["assistant", calls], ["user", results]]);
};
const attach = (filename, content, sent = content) => sending([f.attachment({ type: "file", filename, content: { type: "text", file: { content } } })], [["user", [f.text(sent)]]]);
const NOTE = `the note says ${PASS} and nothing else`;
const shell = (command, out) => [f.user(`<bash-input>${command}</bash-input>`), f.user(`<bash-stdout>${out}</bash-stdout><bash-stderr></bash-stderr>`)];

// [denied, the same with an ordinary file or command]
const SESSIONS = {
    "Read": [run("Read", { file_path: "/home/u/.docker/config.json" }, NOTE), run("Read", { file_path: "/home/u/a.json" }, NOTE)],
    "a printing command": [run("Bash", { command: "kubectl get secret db -o yaml" }, NOTE), run("Bash", { command: "kubectl get pod db -o yaml" }, NOTE)],
    "content without a name": [run("Bash", { command: "cat $F" }, MANIFEST), run("Bash", { command: "cat $F" }, MANIFEST.replace("Secret", "ConfigMap"))],
    "an attached file": [attach("/w/.npmrc", NOTE), attach("/w/a.yml", NOTE)],
    "an attached manifest": [attach("/w/app.yaml", MANIFEST), attach("/w/app.yaml", MANIFEST.replace("Secret", "ConfigMap"))],
    "one line of an attached manifest": [attach("/w/app.yaml", `${MANIFEST}  text: ${NOTE}\n`, `text: ${NOTE}`), attach("/w/app.yaml", `${MANIFEST.replace("Secret", "ConfigMap")}  text: ${NOTE}\n`, `text: ${NOTE}`)],
    "a pasted manifest": [[f.prompt(MANIFEST)], [f.prompt(MANIFEST.replace("Secret", "ConfigMap"))]],
    "shell mode": [sending(shell("cat ~/.npmrc", NOTE), [["user", [f.text(`<bash-stdout>${NOTE}</bash-stdout><bash-stderr></bash-stderr>`)]]]), shell("cat a", NOTE)],
};

for (const [name, [denied, open]] of Object.entries(SESSIONS)) {
    test(`login content appears nowhere in the trace: ${name}`, async () => {
        const all = await everything(denied);
        assert.ok(!all.includes(PASS), all.match(new RegExp(`.{0,80}${PASS}`))?.[0]);
        assert.ok((await everything(open)).includes(PASS), "the ordinary twin must show it");
    });
}

// ---------------------------------------------------------------- speed

const HOSTILE = ["kind: Secret ", "kind:", "\\\\", '"auth":"', "auth=", '"auths":{', "auths\": \\\\\\", "data:", "\n---\n", "kind: Config token: ", ":_authToken=", "client-key-data: 1",
    "kubectl get secret ", "kubectl get secret|", "get $x|", "npm token ", "docker config ", "helm ", "| npm -a ", "KUBECONFIG=a ", "KUBECONFIG=a;cat b;", "--kubeconfig ", "$KUBECONFIG ",
    "docker-credential-x ", "secret.", "a/kubeconfig", "containers/", ".npmrc.npmrc", "-o ", "secret/", "kubernetes.io/service-account-token token: ",
    "az ", "az - ", "aws -a ", "gh auth ", "docker inspect ", "docker inspect -f x ", "docker exec env ", "$x ", "a=az;$a ", "a='b c d e' $a ", "alias a='az -'\na ", "vault write / ", "pass a|", "@a", "sops x "];
const SLOWEST = ["az - ", "a=az;$a ", "kind: Secret ", "\\\\", "auths\": \\\\\\", "\n---\n", "get $x|", "| npm -a ", "KUBECONFIG=a;cat b;", "-o "];
const timed = (units, size, limit) => {
    for (const unit of units) {
        const text = unit.repeat(Math.ceil(size / unit.length));
        const start = process.cpuUsage(); // not the clock: other work on the machine must not fail this
        S.deniedInCall("Bash", { command: text }, CWD, PRIVACY);
        S.deniedInCall("Write", { file_path: "a", content: text }, CWD, PRIVACY);
        S.deniedInOutput(text, CWD, PRIVACY);
        const { user, system } = process.cpuUsage(start);
        assert.ok((user + system) / 1000 < limit, `${JSON.stringify(unit)} took ${(user + system) / 1000}ms at ${size}`);
    }
};
test("a command with too much to compare is withheld", () => {
    assert.equal(printsLogins("az - ".repeat(3e4)), true);
    assert.equal(printsLogins("az - ".repeat(30)), false);
});
test("hostile text of 100,000 characters stays fast", () => timed(HOSTILE, 1e5, 3000));
test("hostile text of 1,000,000 characters stays in line with its length", () => timed(SLOWEST, 1e6, 15000));
test("files that only talk about secrets stay readable, files that hold them do not", () => {
    const denied = (command) => S.deniedInCall("Bash", { command }, CWD, PRIVACY);
    for (const file of [".github/workflows/scan-secrets.yml", "k8s/sealed-secrets.yaml", "k8s/external-secrets.yaml"])
        assert.ok(!denied(`cat ${file}`), file);
    for (const file of ["k8s/secrets.yaml", "config/secrets.yml", "external/secrets.yaml", "k8s/sealed-secrets.yaml k8s/secrets.yaml"])
        assert.ok(denied(`cat ${file}`), file);
    assert.ok(!denied("export TALOSCONFIG=/x; talosctl get members"));
    assert.ok(denied("cat $TALOSCONFIG"));
});
