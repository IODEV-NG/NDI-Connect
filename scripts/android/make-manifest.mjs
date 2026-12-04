#!/usr/bin/env node
/**
 * Fingerprints an evidence folder so results cannot be silently edited later.
 *
 *   node scripts/android/make-manifest.mjs evidence/2026-12-01          # writes MANIFEST.sha256.json
 *   node scripts/android/make-manifest.mjs evidence/2026-12-01 --verify # checks it; exit 1 on any difference
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const MANIFEST = "MANIFEST.sha256.json";

export function listFiles(dir, base = dir) {
  const files = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...listFiles(full, base));
    else if (name !== MANIFEST) files.push(relative(base, full).split("\\").join("/"));
  }
  return files;
}

export function build(dir) {
  const entries = {};
  for (const file of listFiles(dir)) {
    const bytes = readFileSync(join(dir, file));
    entries[file] = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  }
  return { createdAt: new Date().toISOString(), files: entries };
}

export function verify(dir, manifest) {
  const current = build(dir).files;
  const problems = [];
  for (const [file, meta] of Object.entries(manifest.files)) {
    if (!current[file]) problems.push(`missing: ${file}`);
    else if (current[file].sha256 !== meta.sha256) problems.push(`modified: ${file}`);
  }
  for (const file of Object.keys(current)) if (!manifest.files[file]) problems.push(`added after manifest: ${file}`);
  return problems;
}

if (process.argv[1]?.endsWith("make-manifest.mjs")) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: make-manifest.mjs <evidence-folder> [--verify]");
    process.exit(2);
  }
  if (process.argv.includes("--verify")) {
    const problems = verify(dir, JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")));
    problems.forEach((p) => console.log(p));
    console.log(problems.length ? `FAIL: ${problems.length} difference(s)` : "PASS: evidence matches its manifest");
    process.exit(problems.length ? 1 : 0);
  }
  const manifest = build(dir);
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2));
  console.log(`Wrote ${join(dir, MANIFEST)} (${Object.keys(manifest.files).length} files)`);
}
