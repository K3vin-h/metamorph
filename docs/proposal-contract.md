# Proposal contract

Single source of truth for how a model proposes a change. Enforced by `applyPatch` in `dist/improve/improver.js`.

## Flow and artifacts

1. **Record** (nothing creates new ones at the moment; a later release will): `suggestions/<suggestionId>.record.json` holds `{suggestionId, target, host, targetPath, baseHash, createdAt, ...}`. `targetPath` is absolute and confined; `baseHash` is the sha256 of the raw target bytes. `suggestionId` is `<runId>-<target>`.
2. **Propose**: the model writes the patch to `data/patch-<suggestionId>.json`.
3. **Review** (`improve-review <suggestionId>`): metamorph re-reads the target, applies the patch in memory, builds the unified-style diff itself, and stores it as `suggestions/<suggestionId>.diff` with `# base-hash` and `# proposed-hash` headers (also saved in the record). The model's text is never shown as the diff.
4. **Approve** (`improve-approve <suggestionId>`): re-derives the target from `analysis.json` (the record's paths are never trusted), re-reads the target and rejects if its sha256 differs from `baseHash` ("target changed since the suggestion was prepared"), re-applies the patch and rejects if the result hash differs from the reviewed `proposedHash` ("patch changed since review"), regenerates the diff and requires it to equal the stored `.diff`, then writes through `writeWithBackup` (with `expectedSha` = `baseHash`, so a change between the check and the write also aborts) (path confinement, write permission, content validation, backup, atomic rename).

## Patch format

```json
{
  "suggestionId": "<id from the record>",
  "target": "<target id from the record>",
  "rationale": "why, one or two sentences",
  "edits": [
    { "old": "<exact text from the ORIGINAL file>", "new": "<replacement>" }
  ]
}
```

Rules:

- `suggestionId` and `target` must match the record; `rationale` is a string; `edits` is an array of at most 20.
- `old` is a non-empty string that occurs **exactly once** in the untouched original file on disk (zero or multiple matches are rejected). Read the original only to copy exact `old` text; never rewrite the whole file.
- Edits must not overlap.
- `old` and `new` must not contain sanitization markers (`[REDACTED]`, `[DIRECTIVE-STRIPPED:`, `[UNTRUSTED DATA`, `[... truncated`). In a later release a model is shown a sanitized and truncated view (no code does that now), so these markers normally come from sanitization, not from the file. A file may legitimately contain one; the check fails closed and such an edit is rejected anyway.
- `new` must not introduce bidi controls, zero-width characters or C0/C1 control characters (other than tab, newline and CR) that `old` does not already contain. The diff shown at review renders any such characters as visible escapes (`\u{202E}`, `\x1b`).
- The result must pass the writer's validation (valid frontmatter with `name` and `description`, balanced code fences, size cap).
- Only the body and the frontmatter keys `description`, `when_to_use`, `argument-hint`, `color`, `version` and `license` may change; see [security-review.md](security-review.md#frontmatter-that-grants-or-limits-power). A `name` is chosen only in a new file. Quote a new value that contains `: `.
- `"edits": []` (or edits that leave the file unchanged) is a valid no-op; approval rejects it as "nothing to apply".
- Patch files over 256 KB are rejected.

## CLAUDE.md

metamorph never edits CLAUDE.md. A version 1 suggestion for it (target `global`, `local` or `claudemd`) cannot be reviewed or approved, only rejected.

## Hosts

The target path comes from the entry in `data/analysis.json` (`absPath`, `host`: `claude`, `cursor` or `codex`). Writes are authorized only by the existing write-permission check; targets outside the allowed roots (for example Cursor and Codex skill files) are refused with a clear message, never silently allowed.
