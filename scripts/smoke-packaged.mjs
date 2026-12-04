#!/usr/bin/env node
/**
 * Launches a PACKAGED desktop app (installed, unpacked or extracted from the ZIP)
 * and checks that it works on its own, then shuts it down the way a user would.
 *
 *   node scripts/smoke-packaged.mjs --exe "<path to IODEV NDI Connect(.exe)>" [--resources <dir>]
 *
 * It uses a throwaway user-data folder and a stripped PATH (so a Node.js or pnpm
 * on the machine cannot be what makes it work). Needs no dependencies; uses
 * Node's built-in fetch and WebSocket (Node 22+). Exits non-zero on any failure.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const exe = arg("--exe") ? resolve(arg("--exe")) : null;
if (!exe || !existsSync(exe)) {
  console.error(`--exe is required and must exist (got ${exe})`);
  process.exit(2);
}
const isWindows = process.platform === "win32";
const resources =
  arg("--resources") ??
  (process.platform === "darwin" ? join(dirname(exe), "..", "Resources") : join(dirname(exe), "resources"));

let failed = false;
const check = (ok, message, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${message}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failed = true;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = "http://127.0.0.1:8080";

const portOpen = (port) =>
  new Promise((res) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), res(true)));
    socket.once("error", () => res(false));
  });

async function until(fn, timeoutMs, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      // keep waiting
    }
    await sleep(stepMs);
  }
  return null;
}

// Both default ports must be free, or the result would be about someone else's server.
for (const port of [8080, 8787]) {
  if (await portOpen(port)) {
    console.error(`Port ${port} is already in use; stop the other program first.`);
    process.exit(2);
  }
}

const work = mkdtempSync(join(os.tmpdir(), "iodev-smoke-app-"));
const logFile = join(work, "desktop.log");
const strippedPath = isWindows
  ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32;${process.env.SystemRoot ?? "C:\\Windows"}`
  : "/usr/bin:/bin";

const child = spawn(exe, [`--user-data-dir=${join(work, "userdata")}`], {
  env: { ...process.env, PATH: strippedPath, DIAG_LOG: logFile },
  stdio: "ignore",
});
let exitCode = null;
child.once("exit", (code, signal) => (exitCode = code ?? signal ?? "signal"));
console.log(`Launched ${exe} (pid ${child.pid})`);

try {
  const healthy = await until(async () => (await fetch(`${BASE}/health`)).ok, 90_000);
  check(Boolean(healthy), "desktop HTTP server answers /health without any terminal or Node.js on PATH");

  if (healthy) {
    const indexFile = join(resources, "mobile", "index.html");
    const index = await fetch(`${BASE}/`);
    const served = Buffer.from(await index.arrayBuffer());
    check(index.ok && existsSync(indexFile) && served.equals(readFileSync(indexFile)), "/ serves resources/mobile/index.html from the packaged files");
    for (const path of ["/sw.js", "/manifest.webmanifest", "/ice-config"]) {
      check((await fetch(`${BASE}${path}`)).ok, `${path} is served`);
    }
    const icon = await fetch(`${BASE}/pwa-192x192.png`);
    const iconBytes = Buffer.from(await icon.arrayBuffer());
    check(
      icon.ok && icon.headers.get("content-type") === "image/png" && iconBytes.subarray(1, 4).toString() === "PNG",
      "PWA icon is served as a real image/png"
    );
    const traversal = await fetch(`${BASE}/..%2f..%2fpackage.json`);
    check(traversal.status === 403 || traversal.status === 404, "path traversal is refused", `status ${traversal.status}`);

    // The bundled signaling server is up and enforces the desktop credential.
    const reply = await new Promise((res) => {
      const ws = new WebSocket("ws://127.0.0.1:8787/signaling");
      const timer = setTimeout(() => res(null), 8000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "register-desktop", desktopId: "x", registrationKey: "wrong" }));
      ws.onmessage = (event) => (clearTimeout(timer), res(JSON.parse(String(event.data))));
      ws.onerror = () => (clearTimeout(timer), res(null));
    });
    check(reply?.message === "Desktop registration rejected", "bundled signaling server is listening and rejects a wrong credential", JSON.stringify(reply));

    const registered = await until(() => existsSync(logFile) && readFileSync(logFile, "utf8").includes("recv desktop-registered"), 30_000);
    check(Boolean(registered), "the desktop registered itself with its bundled signaling server");
  }
} finally {
  // Shut down the way a user does: a normal close request, never a hard kill.
  if (exitCode === null) {
    if (isWindows) spawnSync("taskkill", ["/PID", String(child.pid), "/T"], { stdio: "ignore" });
    else child.kill("SIGTERM");
  }
  const exited = await until(() => exitCode !== null, 20_000);
  check(Boolean(exited), "the app exits on a normal close request within 20 s", exited ? "" : "forced kill needed");
  if (!exited) {
    if (isWindows) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  }
  await sleep(500);
  const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
  check(log.includes("shutdown complete"), "the log records an orderly shutdown");
  check(!(await portOpen(8080)) && !(await portOpen(8787)), "ports 8080 and 8787 are released after exit");
  // Best effort: on Windows a helper process can hold a file a moment longer, and
  // that must not turn a passing run into a failure.
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    // leave it for the runner to clean up
  }
}

console.log(failed ? "\nPACKAGED SMOKE TEST FAILED" : "\nPackaged smoke test passed");
process.exit(failed ? 1 : 0);
