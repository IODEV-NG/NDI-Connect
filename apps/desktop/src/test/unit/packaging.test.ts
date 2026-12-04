/**
 * Packaging rules that, if wrong, produce an installer that launches to a blank
 * screen: where the mobile app lives, and that package.json agrees with what
 * the build really emits.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveMobileDir } from "../../main/paths";
import { startEmbeddedSignaling } from "../../main/embedded-signaling";
import { WebSocket } from "ws";

const desktopRoot = path.resolve(__dirname, "..", "..", "..");

test("packaged builds serve the mobile app from <resources>/mobile", () => {
  const dir = resolveMobileDir({
    isPackaged: true,
    resourcesPath: path.join("C:", "Program Files", "NDI", "resources"),
    mainDir: "ignored",
  });
  assert.equal(dir, path.join("C:", "Program Files", "NDI", "resources", "mobile"));
});

test("development serves the synced copy beside the built main bundle", () => {
  const dir = resolveMobileDir({
    isPackaged: false,
    resourcesPath: "ignored",
    mainDir: path.join(desktopRoot, "out", "main"),
  });
  assert.equal(dir, path.join(desktopRoot, "mobile", "dist"));
});

test("package.json main and the electron-builder config agree with the build output", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
  const viteConfig = fs.readFileSync(path.join(desktopRoot, "electron.vite.config.ts"), "utf8");
  assert.equal(pkg.main, "out/main/index.js");
  assert.match(viteConfig, /outDir: "out\/main"/);

  // The old config packaged dist/**, which the build never creates.
  const files: string[] = pkg.build.files;
  assert.ok(files.includes("out/**/*"), "build.files must include out/**/*");
  assert.ok(!files.some((f) => f.startsWith("dist")), "build.files must not reference dist");

  const mobile = pkg.build.extraResources.find((r: { to: string }) => r.to === "mobile");
  assert.ok(mobile, "the mobile app must be an extraResource");
  assert.equal(mobile.from, "../mobile/dist", "build from the mobile build output, not a stale copy");

  assert.equal(pkg.build.directories.output, "release");
  assert.ok(fs.existsSync(path.join(desktopRoot, pkg.build.win.icon)), "Windows icon must exist");
  assert.ok(pkg.build.win.target.some((t: { target: string }) => t.target === "nsis"));
  assert.ok(pkg.build.win.target.some((t: { target: string }) => t.target === "zip"));
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false, "uninstall must not delete user data");
});

test("embedded signaling starts on a free port, authenticates the desktop, and stops cleanly", async (t) => {
  const embedded = await startEmbeddedSignaling({
    port: 0,
    host: "127.0.0.1",
    wssPort: 0,
    maxCameras: 5,
    tls: null,
  });
  t.after(() => embedded.stop());
  assert.ok(embedded.port > 0);
  assert.ok(embedded.secret.length >= 40);

  const open = (): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${embedded.port}/signaling`);
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });
  const next = (ws: WebSocket): Promise<Record<string, unknown>> =>
    new Promise((resolve) => ws.once("message", (d) => resolve(JSON.parse(String(d)))));

  // Wrong credential: rejected.
  const intruder = await open();
  const rejected = next(intruder);
  intruder.send(JSON.stringify({ type: "register-desktop", desktopId: "d", registrationKey: "nope" }));
  assert.equal((await rejected).message, "Desktop registration rejected");

  // The in-memory secret works.
  const desktop = await open();
  const registered = next(desktop);
  desktop.send(
    JSON.stringify({ type: "register-desktop", desktopId: "d", registrationKey: embedded.secret })
  );
  const reply = await registered;
  assert.equal(reply.type, "desktop-registered");
  assert.match(String(reply.pairingCode), /^\d{6}$/);

  // Stop frees the port: nothing accepts connections afterwards.
  await embedded.stop();
  await assert.rejects(open());
});

test("two embedded servers get different secrets", async (t) => {
  const a = await startEmbeddedSignaling({ port: 0, host: "127.0.0.1", wssPort: 0, maxCameras: 5 });
  const b = await startEmbeddedSignaling({ port: 0, host: "127.0.0.1", wssPort: 0, maxCameras: 5 });
  t.after(() => Promise.all([a.stop(), b.stop()]));
  assert.notEqual(a.secret, b.secret);
});
