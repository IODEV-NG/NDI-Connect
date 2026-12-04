#!/usr/bin/env node
/**
 * Verifies a packaged desktop app *without running it*: that the code the
 * installer will ship is complete and self-contained.
 *
 *   node scripts/verify-package.mjs --resources <dir containing app.asar>
 *   node scripts/verify-package.mjs --resources <dir> --zip <distribution.zip>
 *
 * With no --resources it looks for apps/desktop/release/win-unpacked/resources.
 * Exits non-zero if any check fails. Needs no dependencies.
 */
import { builtinModules } from "node:module";
import { existsSync, openSync, readSync, closeSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const resources = resolve(arg("--resources") ?? join(root, "apps", "desktop", "release", "win-unpacked", "resources"));
const zipFile = arg("--zip");

let failed = false;
const check = (ok, message, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${message}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failed = true;
};

/** Lists every file inside an .asar archive (header parse only; nothing is extracted). */
function readAsar(file) {
  const fd = openSync(file, "r");
  try {
    const prefix = Buffer.alloc(16);
    readSync(fd, prefix, 0, 16, 0);
    const jsonLength = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonLength);
    readSync(fd, json, 0, jsonLength, 16);
    const header = JSON.parse(json.toString("utf8"));
    const dataStart = 8 + prefix.readUInt32LE(4);
    const files = new Map();
    const walk = (node, base) => {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        const path = base ? `${base}/${name}` : name;
        if (entry.files) walk(entry, path);
        else files.set(path, { size: entry.size, offset: Number(entry.offset ?? 0), unpacked: Boolean(entry.unpacked) });
      }
    };
    walk(header, "");
    const read = (path) => {
      const entry = files.get(path);
      if (!entry || entry.unpacked) return null;
      const buf = Buffer.alloc(entry.size);
      readSync(fd, buf, 0, entry.size, dataStart + entry.offset);
      return buf;
    };
    return { files, read, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Lists entry names of a .zip by reading its central directory (no external tools). */
function listZip(file) {
  const fd = openSync(file, "r");
  try {
    const size = statSync(file).size;
    const tailLength = Math.min(size, 0x10000 + 22);
    const tail = Buffer.alloc(tailLength);
    readSync(fd, tail, 0, tailLength, size - tailLength);
    let eocd = -1;
    for (let i = tailLength - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("not a zip file (no end-of-central-directory record)");
    const total = tail.readUInt16LE(eocd + 10);
    const dirSize = tail.readUInt32LE(eocd + 12);
    const dirOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || dirOffset === 0xffffffff) throw new Error("zip64 archives are not supported by this check");
    const dir = Buffer.alloc(dirSize);
    readSync(fd, dir, 0, dirSize, dirOffset);
    const names = [];
    let pos = 0;
    while (pos + 46 <= dir.length && dir.readUInt32LE(pos) === 0x02014b50) {
      const nameLength = dir.readUInt16LE(pos + 28);
      const extraLength = dir.readUInt16LE(pos + 30);
      const commentLength = dir.readUInt16LE(pos + 32);
      names.push(dir.toString("utf8", pos + 46, pos + 46 + nameLength));
      pos += 46 + nameLength + extraLength + commentLength;
    }
    if (names.length !== total) throw new Error(`expected ${total} entries, read ${names.length}`);
    return names;
  } finally {
    closeSync(fd);
  }
}

function listDir(dir, base = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...listDir(full, rel));
    else out.push(rel);
  }
  return out;
}

const FORBIDDEN = /(^|\/)(\.env(\..*)?|desktop-secret|[^/]*\.(pem|key|crt|pfx|p12|cer|jks|keystore|map))$/i;
const asarPath = join(resources, "app.asar");
check(existsSync(asarPath), `app.asar exists (${asarPath})`);

if (existsSync(asarPath)) {
  const asar = readAsar(asarPath);
  const names = [...asar.files.keys()];

  // dist-vs-out: package.json must point at a file that is really inside the archive.
  const pkg = JSON.parse(asar.read("package.json")?.toString("utf8") ?? "{}");
  check(typeof pkg.main === "string" && asar.files.has(pkg.main), `package.json "main" (${pkg.main}) exists in the archive`);
  for (const required of ["out/main/index.js", "out/preload/preload.js", "out/renderer/index.html"]) {
    check(asar.files.has(required), `archive contains ${required}`);
  }
  check(!names.some((n) => n.startsWith("dist/")), "no stale dist/ folder in the archive");

  // Self-contained: nothing is require()d at run time except Node built-ins and electron.
  const mainJs = asar.read("out/main/index.js")?.toString("utf8") ?? "";
  const builtin = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`), "electron"]);
  const required = new Set([...mainJs.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  const imported = new Set([...mainJs.matchAll(/^\s*import[^"']*from\s*["']([^"']+)["']/gm)].map((m) => m[1]));
  const external = [...required, ...imported].filter((m) => !builtin.has(m) && !m.startsWith("."));
  check(external.length === 0, "main process needs no packages beyond Node built-ins and electron", external.join(", "));
  check(!names.some((n) => n.startsWith("node_modules/")), "archive contains no node_modules (everything is bundled)");
  check(!names.some((n) => /node-pty/.test(n)), "no native node-pty module is shipped");
  check(mainJs.includes("Desktop registration rejected"), "signaling server code is bundled in the main process");
  check(mainJs.includes("resourcesPath"), "main process resolves the mobile app from the resources folder");

  const bad = names.filter((n) => FORBIDDEN.test(n));
  check(bad.length === 0, "no keys, certificates, .env or source maps in the archive", bad.join(", "));
  asar.close();
}

// A Windows unpacked build has the executable beside the resources folder.
if (resources.includes("win-unpacked")) {
  check(existsSync(join(resources, "..", "IODEV NDI Connect.exe")), "IODEV NDI Connect.exe sits beside resources/");
}

// Mobile app: plain files next to the archive, served to phones.
const mobile = join(resources, "mobile");
check(existsSync(join(mobile, "index.html")), "resources/mobile/index.html exists");
check(existsSync(join(mobile, "sw.js")), "resources/mobile/sw.js (service worker) exists");
check(existsSync(join(mobile, "manifest.webmanifest")), "resources/mobile/manifest.webmanifest exists");
if (existsSync(join(mobile, "index.html"))) {
  const html = readFileSync(join(mobile, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]).filter((r) => r.startsWith("/assets/"));
  check(refs.length > 0, "index.html references built assets");
  const missing = refs.filter((r) => !existsSync(join(mobile, r)));
  check(missing.length === 0, "every asset referenced by index.html is present", missing.join(", "));
  const badMobile = listDir(mobile).filter((n) => FORBIDDEN.test(n));
  check(badMobile.length === 0, "no keys, certificates, .env or source maps in the mobile app", badMobile.join(", "));
}

if (zipFile) {
  let entries = [];
  let listError = "";
  try {
    entries = listZip(resolve(zipFile)).map((e) => e.replace(/\\/g, "/"));
  } catch (error) {
    listError = error.message;
  }
  check(entries.length > 0, "ZIP distribution can be read", listError);
  const has = (re) => entries.some((e) => re.test(e));
  check(has(/(^|\/)IODEV NDI Connect\.exe$/), "ZIP contains the application executable");
  check(has(/resources\/app\.asar$/), "ZIP contains resources/app.asar");
  check(has(/resources\/mobile\/index\.html$/), "ZIP contains resources/mobile/index.html");
  check(has(/resources\/mobile\/sw\.js$/), "ZIP contains resources/mobile/sw.js");
  check(!has(/node-pty/), "ZIP contains no node-pty");
  const badZip = entries.filter((e) => FORBIDDEN.test(e));
  check(badZip.length === 0, "ZIP contains no keys, certificates, .env or source maps", badZip.join(", "));
}

console.log(failed ? "\nPACKAGE VERIFICATION FAILED" : "\nPackage verification passed");
process.exit(failed ? 1 : 0);
