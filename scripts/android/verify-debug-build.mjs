#!/usr/bin/env node
/**
 * Verifies and records the Android spike's debug build AFTER `./gradlew assembleDebug`
 * and `./gradlew lintDebug` have run. Read-only.
 *
 *   node scripts/android/verify-debug-build.mjs [--android-dir apps/android-spike/android] [--out evidence/build]
 *
 * Checks: the APK exists (size, SHA-256, SHA-1); the MERGED manifest (CAMERA, INTERNET, spike-only
 * cleartext, allowBackup off, no unexpected permissions); the APK's package contents (dex,
 * resources, the web bundle, the Capacitor config with the http scheme, no secrets, bundle equals
 * apps/android-spike/dist); and every Android lint finding. Writes build-evidence.json / .md.
 * Exit 0 = every hard check passed, 1 = a check failed, 2 = no build found.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

const ALLOWED_PERMISSIONS = new Set(["android.permission.INTERNET", "android.permission.CAMERA"]);
const FORBIDDEN = /(^|\/)(\.env(\..*)?|desktop-secret|[^/]*\.(pem|key|crt|pfx|p12|jks|keystore|map))$/i;

export const hash = (bytes, algorithm) => createHash(algorithm).update(bytes).digest("hex");

/** Parses the merged (plain XML) manifest with deliberately simple, well-defined patterns. */
export function analyseManifest(xml) {
  const permissions = [...xml.matchAll(/<uses-permission(?:-sdk-\d+)?\s[^>]*android:name="([^"]+)"/g)].map((m) => m[1]);
  const features = [...xml.matchAll(/<uses-feature\s[^>]*android:name="([^"]+)"[^>]*android:required="([^"]+)"/g)].map((m) => ({ name: m[1], required: m[2] }));
  const app = /<application\b[^>]*>/.exec(xml)?.[0] ?? "";
  const attr = (name) => new RegExp(`android:${name}="([^"]*)"`).exec(app)?.[1] ?? null;
  const pkg = /<manifest\b[^>]*\spackage="([^"]+)"/.exec(xml)?.[1] ?? null;
  const own = (p) => pkg !== null && p.startsWith(`${pkg}.`);
  return {
    package: pkg,
    permissions,
    unexpectedPermissions: permissions.filter((p) => !ALLOWED_PERMISSIONS.has(p) && !own(p)),
    features,
    usesCleartextTraffic: attr("usesCleartextTraffic"),
    allowBackup: attr("allowBackup"),
    debuggable: attr("debuggable"),
  };
}

export function manifestProblems(m) {
  const problems = [];
  if (!m.permissions.includes("android.permission.CAMERA")) problems.push("CAMERA permission missing from the merged manifest");
  if (!m.permissions.includes("android.permission.INTERNET")) problems.push("INTERNET permission missing from the merged manifest");
  if (m.usesCleartextTraffic !== "true") problems.push(`usesCleartextTraffic is ${m.usesCleartextTraffic} (the spike expects "true")`);
  if (m.allowBackup !== "false") problems.push(`allowBackup is ${m.allowBackup} (expected "false")`);
  for (const p of m.unexpectedPermissions) problems.push(`unexpected permission: ${p}`);
  return problems;
}

/** Reads a zip/APK through its central directory and inflates entries on demand. */
export function openZip(file) {
  const buf = readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 0x10022); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const total = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < total; n += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error("corrupt central directory");
    const method = buf.readUInt16LE(pos + 10);
    const compressed = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extra = buf.readUInt16LE(pos + 30);
    const comment = buf.readUInt16LE(pos + 32);
    const offset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLength);
    entries.set(name, { method, compressed, size, offset });
    pos += 46 + nameLength + extra + comment;
  }
  const read = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const dataStart = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(dataStart, dataStart + e.compressed);
    return e.method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
  };
  return { names: [...entries.keys()], entries, read };
}

/** Every <issue> in an Android lint XML report. */
export function parseLint(xml) {
  const issues = [];
  for (const m of xml.matchAll(/<issue\b([^>]*)>([\s\S]*?)<\/issue>/g)) {
    const attrs = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(m[1])?.[1] ?? "";
    const loc = /<location\b[^>]*\bfile="([^"]*)"(?:[^>]*\bline="(\d+)")?/.exec(m[2]);
    issues.push({
      id: attrs("id"),
      severity: attrs("severity"),
      message: attrs("message").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
      file: loc?.[1] ?? "",
      line: loc?.[2] ? Number(loc[2]) : null,
    });
  }
  return issues;
}

function findFiles(dir, predicate, found = []) {
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) findFiles(full, predicate, found);
    else if (predicate(full)) found.push(full);
  }
  return found;
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const androidDir = resolve(opt("--android-dir", "apps/android-spike/android"));
  const spikeDir = resolve(androidDir, "..");
  const outDir = resolve(opt("--out", join(spikeDir, "build-evidence")));
  const apk = join(androidDir, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
  if (!existsSync(apk)) {
    console.error(`No debug APK at ${apk}. Run the Gradle build first (docs/android-spike/GRADLE-BUILD-RUNBOOK.md).`);
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const checks = [];
  const check = (ok, message, detail) => {
    checks.push({ ok, message, detail: detail ?? null });
    console.log(`${ok ? "PASS" : "FAIL"}  ${message}${!ok && detail ? ` — ${detail}` : ""}`);
  };

  const bytes = readFileSync(apk);
  const record = { builtAt: statSync(apk).mtime.toISOString(), apk: { path: apk, bytes: bytes.length, sha256: hash(bytes, "sha256"), sha1: hash(bytes, "sha1") } };
  check(bytes.length > 100_000, `debug APK exists (${bytes.length} bytes)`);

  const manifestFile = findFiles(join(androidDir, "app", "build", "intermediates", "merged_manifests", "debug"), (f) => f.endsWith("AndroidManifest.xml"))[0];
  check(Boolean(manifestFile), "merged AndroidManifest.xml found");
  if (manifestFile) {
    const merged = analyseManifest(readFileSync(manifestFile, "utf8"));
    record.mergedManifest = { file: manifestFile, ...merged };
    const problems = manifestProblems(merged);
    check(problems.length === 0, "merged manifest: CAMERA + INTERNET present, cleartext=true (spike only), allowBackup=false, no unexpected permissions", problems.join("; "));
  }

  const zip = openZip(apk);
  const has = (re) => zip.names.some((n) => re.test(n));
  for (const required of ["classes.dex", "AndroidManifest.xml", "resources.arsc", "assets/public/index.html", "assets/capacitor.config.json"]) {
    check(zip.entries.has(required), `APK contains ${required}`);
  }
  check(has(/^assets\/public\/assets\/.+\.js$/), "APK contains the bundled web app (assets/public/assets/*.js)");
  const forbidden = zip.names.filter((n) => FORBIDDEN.test(n));
  check(forbidden.length === 0, "APK contains no keys, certificates, .env or source maps", forbidden.join(", "));
  check(!has(/^lib\//), "APK ships no native libraries (no lib/ folder)");
  const cap = zip.read("assets/capacitor.config.json");
  if (cap) {
    const config = JSON.parse(cap.toString("utf8"));
    record.capacitorConfig = config;
    check(config.server?.androidScheme === "http", `Capacitor origin scheme is "${config.server?.androidScheme}" (expected http)`);
    check(config.android?.allowMixedContent === false, "allowMixedContent is false");
  }
  const dist = join(spikeDir, "dist", "index.html");
  const bundled = zip.read("assets/public/index.html");
  if (bundled && existsSync(dist)) {
    check(hash(bundled, "sha256") === hash(readFileSync(dist), "sha256"), "APK web bundle index.html equals apps/android-spike/dist/index.html");
  }
  record.apkEntries = zip.names.length;
  record.apkTop = [...new Set(zip.names.map((n) => n.split("/")[0]))].sort();
  record.apkWebFiles = Object.fromEntries(zip.names.filter((n) => n.startsWith("assets/public/")).map((n) => [n, { bytes: zip.entries.get(n).size, sha256: hash(zip.read(n), "sha256") }]));

  const lintFile = join(androidDir, "app", "build", "reports", "lint-results-debug.xml");
  if (existsSync(lintFile)) {
    const issues = parseLint(readFileSync(lintFile, "utf8"));
    record.lint = { file: lintFile, total: issues.length, bySeverity: issues.reduce((a, i) => ((a[i.severity] = (a[i.severity] ?? 0) + 1), a), {}), issues };
    const blocking = issues.filter((i) => /fatal|error/i.test(i.severity));
    check(blocking.length === 0, `Android lint: ${issues.length} finding(s), ${blocking.length} error/fatal`, blocking.map((i) => i.id).join(", "));
  } else {
    check(false, "lint report found (run ./gradlew lintDebug first)", lintFile);
  }

  record.checks = checks;
  record.pass = checks.every((c) => c.ok);
  writeFileSync(join(outDir, "build-evidence.json"), JSON.stringify(record, null, 2));
  const md = [
    "# Android spike: debug build evidence",
    `- APK: \`${apk}\` (${record.apk.bytes} bytes)`,
    `- SHA-256: \`${record.apk.sha256}\``,
    `- SHA-1: \`${record.apk.sha1}\``,
    `- Built: ${record.builtAt}`,
    `- Result: **${record.pass ? "all hard checks passed" : "CHECKS FAILED"}**`,
    "",
    "## Checks",
    ...checks.map((c) => `- ${c.ok ? "PASS" : "FAIL"}: ${c.message}${c.ok || !c.detail ? "" : ` (${c.detail})`}`),
    "",
    "## Lint findings",
    ...(record.lint?.issues.length ? record.lint.issues.map((i) => `- [${i.severity}] ${i.id}: ${i.message} (${i.file}${i.line ? `:${i.line}` : ""})`) : ["- none, or lint was not run"]),
    "",
    "Not tested on any physical device. No Android compatibility is claimed.",
    "",
  ].join("\n");
  writeFileSync(join(outDir, "build-evidence.md"), md);
  console.log(`\nWrote ${join(outDir, "build-evidence.md")}`);
  process.exit(record.pass ? 0 : 1);
}

if (process.argv[1]?.endsWith("verify-debug-build.mjs")) main();
