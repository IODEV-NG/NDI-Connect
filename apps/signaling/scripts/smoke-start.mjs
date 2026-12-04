// Starts the signaling server the two supported ways (dev via tsx, production
// via dist/) and proves each one listens, rejects an unauthenticated desktop
// registration, never prints the secret, and leaves no .js beside the sources.
// Run through `pnpm verify:start` (which builds first).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modes = [
  { name: "dev (tsx)", args: ["--import", "tsx", "src/index.ts"] },
  { name: "production (dist)", args: ["--conditions=iodev-node", "dist/index.js"] },
];
let failed = false;
const check = (ok, message) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${message}`);
  if (!ok) failed = true;
};

for (const mode of modes) {
  const dir = mkdtempSync(join(tmpdir(), "iodev-smoke-"));
  const secretFile = join(dir, "secret");
  const child = spawn(process.execPath, mode.args, {
    cwd: root,
    env: { ...process.env, PORT: "0", WSS_PORT: "0", HOST: "127.0.0.1", DESKTOP_SECRET_FILE: secretFile, TLS_CERT_FILE: join(dir, "none.pem"), TLS_KEY_FILE: join(dir, "none-key.pem") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));

  const port = await new Promise((resolvePort) => {
    const timer = setTimeout(() => resolvePort(null), 15000);
    const tick = setInterval(() => {
      const m = output.match(/listening on [^:\s]+:(\d+)/);
      if (m) { clearInterval(tick); clearTimeout(timer); resolvePort(Number(m[1])); }
    }, 50);
  });
  check(port !== null, `${mode.name}: starts and listens`);

  if (port) {
    const reply = await new Promise((resolveReply) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/signaling`);
      const result = { message: null, code: null };
      ws.on("open", () => ws.send(JSON.stringify({ type: "register-desktop", desktopId: "x", registrationKey: "wrong" })));
      ws.on("message", (d) => (result.message = JSON.parse(String(d)).message));
      ws.on("close", (code) => { result.code = code; resolveReply(result); });
      setTimeout(() => resolveReply(result), 5000);
    });
    check(reply.message === "Desktop registration rejected" && reply.code === 4003, `${mode.name}: unauthenticated registration rejected`);
  }

  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
  let secret = "";
  try { secret = readFileSync(secretFile, "utf8").trim(); } catch {}
  check(secret.length > 0 && !output.includes(secret), `${mode.name}: secret created and never printed`);
  rmSync(dir, { recursive: true, force: true });
}

// A compiled .js next to its .ts silently shadows the source in bundlers
// (Vite resolves .js first), so look across the whole workspace.
const workspace = resolve(root, "..", "..");
const stray = [];
for (const base of ["apps", "packages"]) {
  for (const entry of readdirSync(join(workspace, base))) {
    const src = join(workspace, base, entry, "src");
    let files = [];
    try { files = readdirSync(src, { recursive: true }).map(String); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".js")) continue;
      const twin = [".ts", ".tsx"].some((ext) => files.includes(f.slice(0, -3) + ext));
      if (twin) stray.push(join(base, entry, "src", f));
    }
  }
}
check(stray.length === 0, `no generated .js shadowing a .ts source anywhere in the workspace (${stray.join(", ") || "none"})`);
process.exit(failed ? 1 : 0);
