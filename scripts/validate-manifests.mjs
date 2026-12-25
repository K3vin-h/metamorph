#!/usr/bin/env node
// Validate: every JSON manifest and the JSONC config parse, versions agree, and referenced paths exist.
// Usage: validate-manifests.mjs [rootDir]  (defaults to the repo root)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));

const JSON_FILES = [
  "package.json",
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
  "hooks/hooks.json",
];

// Mirror of dist/config.js#stripJsoncComments — keep config.jsonc validatable without importing internals.
function stripJsoncComments(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (inString) {
      if (c === "\\" && i + 1 < text.length) { out += c + text[i + 1]; i += 2; continue; }
      if (c === '"') inString = false;
      out += c; i++; continue;
    }
    if (c === '"') { inString = true; out += c; i++; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i += 2; continue; }
    out += c; i++;
  }
  return out;
}

const errors = [];
for (const rel of JSON_FILES) {
  try {
    JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
  } catch (err) {
    errors.push(`${rel}: ${err.message}`);
  }
}
try {
  JSON.parse(stripJsoncComments(readFileSync(join(ROOT, "config.jsonc"), "utf8")));
} catch (err) {
  errors.push(`config.jsonc: ${err.message}`);
}

const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
try {
  const versions = {
    "package.json": readJson("package.json").version,
    ".claude-plugin/plugin.json": readJson(".claude-plugin/plugin.json").version,
    ".claude-plugin/marketplace.json": readJson(".claude-plugin/marketplace.json").plugins?.[0]?.version,
  };
  if (new Set(Object.values(versions)).size !== 1) {
    errors.push(`version mismatch: ${JSON.stringify(versions)}`);
  }
  for (const module of readJson("hooks/hooks.json").modules ?? []) {
    if (!existsSync(join(ROOT, "hooks", module))) {
      errors.push(`hooks/hooks.json: "modules" points to missing path ${module}`);
    }
  }
  for (const plugin of readJson(".claude-plugin/marketplace.json").plugins ?? []) {
    if (typeof plugin.source === "string" && !existsSync(join(ROOT, plugin.source))) {
      errors.push(`.claude-plugin/marketplace.json: source ${plugin.source} does not exist`);
    }
  }
} catch (err) {
  errors.push(`version/path checks could not run: ${err.message}`);
}

if (errors.length > 0) {
  console.error(`Manifest validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}
console.log(`Manifests OK: ${JSON_FILES.length + 1} file(s) parsed.`);
