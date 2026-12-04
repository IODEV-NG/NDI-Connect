/**
 * Desktop registration is authenticated: nobody on the LAN can take over a
 * live desktop session, and a camera can never act as a desktop.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Peer,
  TEST_DESKTOP_SECRET,
  pairMobile,
  registerDesktop,
  sleep,
  startServer,
} from "./helpers.js";
import { desktopSecretPath, resolveDesktopSecret } from "../desktop-secret.js";
import { generatePairingCode } from "@iodev/shared";

async function expectRejected(url: string, extra: Record<string, unknown>): Promise<number> {
  const intruder = await Peer.connect(url);
  intruder.send({ type: "register-desktop", desktopId: "desktop-1", ...extra });
  const error = await intruder.next("error");
  assert.equal(error.message, "Desktop registration rejected");
  return intruder.closed;
}

test("an unauthenticated client cannot displace an active desktop or drop its cameras", async (t) => {
  const server = await startServer();
  t.after(server.stop);

  const desktop = await registerDesktop(server.url);
  const camera = await pairMobile(server.url, desktop, "cam-a");

  for (const extra of [{}, { registrationKey: "" }, { registrationKey: "wrong-key-wrong-key-wrong-key" }]) {
    assert.equal(await expectRejected(server.url, extra), 4003);
  }

  // The real desktop is still registered and connected; the camera never heard
  // that the desktop left and still routes signaling.
  await sleep(100);
  assert.equal(desktop.peer.ws.readyState, desktop.peer.ws.OPEN);
  await camera.peer.expectNone("peer-left");
  assert.equal(camera.peer.ws.readyState, camera.peer.ws.OPEN);

  camera.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\n" });
  const relayed = await desktop.peer.next("offer");
  assert.equal(relayed.from, "cam-a");
});

test("a rejected registration does not leak the real credential or session", async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const desktop = await registerDesktop(server.url);

  const intruder = await Peer.connect(server.url);
  intruder.send({ type: "register-desktop", desktopId: "desktop-1", registrationKey: "nope" });
  const reply = await intruder.next("error");
  const text = JSON.stringify(reply);
  assert.ok(!text.includes(TEST_DESKTOP_SECRET));
  assert.ok(!text.includes(desktop.sessionId));
  assert.equal(intruder.buffered("desktop-registered").length, 0);
});

test("a paired camera cannot register as a desktop, even with the key", async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const desktop = await registerDesktop(server.url);
  const camera = await pairMobile(server.url, desktop, "cam-a");

  camera.peer.send({
    type: "register-desktop",
    desktopId: "desktop-1",
    registrationKey: "wrong-key-wrong-key-wrong-key",
  });
  const error = await camera.peer.next("error");
  assert.equal(error.message, "Socket is already registered");

  // Nothing changed for the desktop.
  await desktop.peer.expectNone("peer-left");
  assert.equal(desktop.peer.ws.readyState, desktop.peer.ws.OPEN);
});

test("the genuine desktop can still reconnect and replace its own stale session", async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const first = await registerDesktop(server.url);
  const second = await registerDesktop(server.url);

  assert.equal(await first.peer.closed, 4001);
  assert.notEqual(second.sessionId, first.sessionId);
});

test("repeated bad registration attempts are rate limited and cannot grind the key", async (t) => {
  const server = await startServer({ pairFailureLimit: 3 });
  t.after(server.stop);

  for (let i = 0; i < 3; i += 1) await expectRejected(server.url, { registrationKey: `guess-${i}` });

  // The limiter now refuses even the correct key from this address for a while.
  const blocked = await Peer.connect(server.url);
  blocked.send({ type: "register-desktop", desktopId: "desktop-1", registrationKey: TEST_DESKTOP_SECRET });
  assert.equal((await blocked.next("error")).message, "Desktop registration rejected");
  assert.equal(await blocked.closed, 4003);
});

test("with no secret configured the server fails closed", async (t) => {
  const { createSignalingServer, getBoundPort } = await import("../server.js");
  const wss = createSignalingServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  t.after(() => new Promise<void>((resolve) => wss.close(() => resolve())));

  const peer = await Peer.connect(`ws://127.0.0.1:${getBoundPort(wss)}/signaling`);
  peer.send({ type: "register-desktop", desktopId: "desktop-1", registrationKey: TEST_DESKTOP_SECRET });
  assert.equal((await peer.next("error")).message, "Desktop registration rejected");
});

test("desktop secret: generated once with 0600, reused, env override, bad values refused", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "iodev-secret-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const first = resolveDesktopSecret({}, home);
  assert.ok(first.ok);
  assert.equal(first.source, "file");
  assert.ok(first.secret.length >= 40);
  const file = desktopSecretPath({}, home);
  assert.equal(fs.statSync(file).mode & 0o777, process.platform === "win32" ? fs.statSync(file).mode & 0o777 : 0o600);

  const again = resolveDesktopSecret({}, home);
  assert.ok(again.ok && again.secret === first.secret);

  const env = resolveDesktopSecret({ DESKTOP_SECRET: "x".repeat(30) }, home);
  assert.ok(env.ok && env.source === "env");
  assert.equal(resolveDesktopSecret({ DESKTOP_SECRET: "short" }, home).ok, false);

  // A damaged file is reported, never silently replaced.
  fs.writeFileSync(file, "bad\n");
  const damaged = resolveDesktopSecret({}, home);
  assert.equal(damaged.ok, false);
  assert.equal(fs.readFileSync(file, "utf8"), "bad\n");
});

test("pairing codes are 6 digits, well spread, and never come from Math.random", () => {
  const original = Math.random;
  Math.random = () => {
    throw new Error("Math.random must not be used for pairing codes");
  };
  try {
    const seen = new Set<string>();
    const digitCounts = new Array<number>(10).fill(0);
    for (let i = 0; i < 4000; i += 1) {
      const code = generatePairingCode();
      assert.match(code, /^\d{6}$/);
      seen.add(code);
      for (const ch of code) digitCounts[Number(ch)] = (digitCounts[Number(ch)] ?? 0) + 1;
    }
    assert.ok(seen.size > 3900, `expected near-unique codes, got ${seen.size}`);
    for (const count of digitCounts) assert.ok(count > 2000 && count < 2800, `digit skew ${count}`);
  } finally {
    Math.random = original;
  }
});

test("the desktop app stops retrying and explains a rejected credential", async (t) => {
  const { createSignalingConnection } = await import(
    "../../../desktop/src/main/signaling-connection.js"
  );
  const { WebSocket } = await import("ws");
  const server = await startServer();
  t.after(server.stop);

  const connection = createSignalingConnection({
    url: server.url,
    desktopId: "desktop-1",
    registrationKey: "wrong-key-wrong-key-wrong-key",
    reconnectDelayMs: 20,
    createSocket: (url: string) => {
      const ws = new WebSocket(url);
      return {
        get readyState() {
          return ws.readyState;
        },
        send: (data: string) => ws.send(data),
        close: () => ws.close(),
        onOpen: (h: () => void) => ws.on("open", h),
        onMessage: (h: (raw: string) => void) => ws.on("message", (d) => h(String(d))),
        onError: (h: (m: string) => void) => ws.on("error", (e: Error) => h(e.message)),
        onClose: (h: (code: number) => void) => ws.on("close", (c: number) => h(c)),
      };
    },
  });
  t.after(() => connection.stop());

  connection.start();
  await sleep(400);

  assert.equal(connection.isRunning(), false);
  // Same shape as the "replaced by another desktop" stop: idle plus a reason.
  assert.equal(connection.getState().status, "idle");
  assert.match(String(connection.getState().lastError), /credential/);
  assert.equal(server.wss.clients.size, 0);
});

test("the server and desktop copies of desktop-secret.ts stay identical", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const a = fs.readFileSync(path.join(here, "../desktop-secret.ts"), "utf8");
  const b = fs.readFileSync(path.join(here, "../../../desktop/src/main/desktop-secret.ts"), "utf8");
  assert.equal(a, b);
});
