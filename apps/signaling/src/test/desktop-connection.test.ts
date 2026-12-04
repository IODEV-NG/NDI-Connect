/**
 * Tests for the desktop signaling connection lifecycle.
 *
 * Lives in the signaling suite because that package has a TypeScript test
 * loader; the modules under test do not import Electron.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { TEST_DESKTOP_SECRET } from "./helpers.js";
import { createSignalingServer, getBoundPort } from "../server.js";
import {
  createSignalingConnection,
  type SignalingSocket,
} from "../../../desktop/src/main/signaling-connection.js";

class FakeSocket implements SignalingSocket {
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;

  private openHandler: (() => void) | null = null;
  private messageHandler: ((raw: string) => void) | null = null;
  private errorHandler: ((message: string) => void) | null = null;
  private closeHandler: ((code: number) => void) | null = null;

  onOpen(handler: () => void): void {
    this.openHandler = handler;
  }

  onMessage(handler: (raw: string) => void): void {
    this.messageHandler = handler;
  }

  onError(handler: (message: string) => void): void {
    this.errorHandler = handler;
  }

  onClose(handler: (code: number) => void): void {
    this.closeHandler = handler;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  simulateOpen(): void {
    this.readyState = 1;
    this.openHandler?.();
  }

  simulateMessage(message: unknown): void {
    this.messageHandler?.(JSON.stringify(message));
  }

  simulateClose(code: number): void {
    this.readyState = 3;
    this.closeHandler?.(code);
  }

  simulateError(message: string): void {
    this.errorHandler?.(message);
  }
}

function createHarness(reconnectDelayMs = 5) {
  const sockets: FakeSocket[] = [];
  const connection = createSignalingConnection({
    url: "ws://fake/signaling",
    desktopId: "desktop-1",
    desktopName: "Test Desktop",
    reconnectDelayMs,
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  return { sockets, connection };
}

function createHarnessWith(
  extra: Partial<Parameters<typeof createSignalingConnection>[0]>,
  reconnectDelayMs = 5
) {
  const sockets: FakeSocket[] = [];
  const connection = createSignalingConnection({
    url: "ws://fake/signaling",
    desktopId: "desktop-1",
    desktopName: "Test Desktop",
    reconnectDelayMs,
    ...extra,
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  return { sockets, connection };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await sleep(10);
  }
}

test("start opens one socket and duplicate starts are ignored", () => {
  const { sockets, connection } = createHarness();

  connection.start();
  connection.start();

  assert.equal(sockets.length, 1);
  assert.equal(connection.isRunning(), true);
});

test("the desktop registers its desktopId once the socket opens", () => {
  const { sockets, connection } = createHarness();

  connection.start();
  sockets[0]?.simulateOpen();

  assert.deepEqual(JSON.parse(String(sockets[0]?.sent[0])), {
    type: "register-desktop",
    desktopId: "desktop-1",
    desktopName: "Test Desktop",
  });
});

test("pairing code and expiry are retained, and pairing needs a server confirmation", () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();

  sockets[0]?.simulateMessage({
    type: "desktop-registered",
    sessionId: "s-1",
    desktopId: "desktop-1",
    pairingCode: "123456",
    expiresAt: 1234567890,
  });

  let state = connection.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.pairingCode, "123456");
  assert.equal(state.expiresAt, 1234567890);
  assert.equal(state.sessionId, "s-1");

  sockets[0]?.simulateMessage({
    type: "paired",
    sessionId: "s-1",
    desktopPeerId: "desktop-1",
    mobilePeerId: "mobile-A",
  });

  state = connection.getState();
  assert.equal(state.status, "paired");
  assert.equal(state.mobilePeerId, "mobile-A");
});

test("an unexpected close reconnects exactly once", async () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();

  sockets[0]?.simulateClose(1006);
  // Duplicate close event from the same stale socket must not stack a reconnect.
  sockets[0]?.simulateClose(1006);

  await sleep(30);

  assert.equal(sockets.length, 2);
  assert.equal(connection.getState().status, "idle");
});

test("a stale socket close cannot clear the newer active socket", async () => {
  const { sockets, connection } = createHarness();
  connection.start();

  const first = sockets[0];
  first?.simulateOpen();
  first?.simulateClose(1006);

  await sleep(30);

  const second = sockets[1];
  assert.ok(second, "a second socket should have been created");
  second.simulateOpen();

  // The superseded socket closing again must be ignored entirely.
  first?.simulateClose(1006);
  await sleep(30);

  assert.equal(sockets.length, 2);
  assert.equal(connection.isRunning(), true);
  assert.deepEqual(JSON.parse(String(second.sent[0])), {
    type: "register-desktop",
    desktopId: "desktop-1",
    desktopName: "Test Desktop",
  });
});

test("a superseded 4001 close does not reconnect", async () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();

  sockets[0]?.simulateClose(4001);
  await sleep(30);

  assert.equal(sockets.length, 1);
  const state = connection.getState();
  assert.equal(state.status, "idle");
  assert.match(String(state.lastError), /replaced/i);
});

test("stop closes the socket and never schedules a reconnect", async () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();

  connection.stop();
  assert.equal(sockets[0]?.closed, true);

  sockets[0]?.simulateClose(1006);
  await sleep(30);

  assert.equal(sockets.length, 1);
  assert.equal(connection.isRunning(), false);
});

test("mobile disconnect returns the desktop to waiting", () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();
  sockets[0]?.simulateMessage({
    type: "desktop-registered",
    sessionId: "s-1",
    desktopId: "desktop-1",
    pairingCode: "123456",
    expiresAt: Date.now() + 60_000,
  });
  sockets[0]?.simulateMessage({
    type: "paired",
    sessionId: "s-1",
    desktopPeerId: "desktop-1",
    mobilePeerId: "mobile-A",
  });

  sockets[0]?.simulateMessage({ type: "peer-left", peerId: "mobile-A", role: "mobile" });

  const state = connection.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.mobilePeerId, null);
});

// ---------------------------------------------------------------
// Integration against the real signaling server
// ---------------------------------------------------------------
function createWsAdapter(url: string): SignalingSocket {
  const ws = new WebSocket(url);
  return {
    get readyState() {
      return ws.readyState;
    },
    send: (data: string) => {
      ws.send(data);
    },
    close: () => {
      ws.close();
    },
    onOpen: (handler) => {
      ws.on("open", () => handler());
    },
    onMessage: (handler) => {
      ws.on("message", (data) => handler(String(data)));
    },
    onError: (handler) => {
      ws.on("error", (error: Error) => handler(error.message));
    },
    onClose: (handler) => {
      ws.on("close", (code: number) => handler(code));
    },
  };
}

test("desktop pairs through the real signaling server and survives a mobile disconnect", async (t) => {
  const wss = createSignalingServer({ port: 0, host: "127.0.0.1", desktopSecret: TEST_DESKTOP_SECRET });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", (error: Error) => reject(error));
  });

  const url = `ws://127.0.0.1:${getBoundPort(wss)}/signaling`;

  const connection = createSignalingConnection({
    url,
    desktopId: "desktop-int",
    desktopName: "Integration Desktop",
    registrationKey: TEST_DESKTOP_SECRET,
    createSocket: createWsAdapter,
    reconnectDelayMs: 20,
  });

  t.after(async () => {
    connection.stop();
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  connection.start();
  await waitFor(() => connection.getState().status === "waiting" && connection.getState().pairingCode !== null);

  const code = connection.getState().pairingCode;
  assert.ok(code);

  const mobile = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    mobile.once("open", () => resolve());
    mobile.once("error", (error: Error) => reject(error));
  });

  mobile.send(JSON.stringify({ type: "pair", pairingCode: code, mobilePeerId: "mobile-int" }));
  await waitFor(() => connection.getState().status === "paired");

  assert.equal(connection.getState().mobilePeerId, "mobile-int");
  assert.equal(connection.getState().sessionId !== null, true);

  mobile.close();
  await waitFor(() => connection.getState().status === "waiting");
  assert.equal(connection.getState().mobilePeerId, null);
  // The server rotates in a fresh code right after the mobile leaves, so the
  // desktop returns to a clean waiting state rather than an error state.
  assert.equal(connection.getState().lastError, null);
  assert.equal(typeof connection.getState().pairingCode, "string");
});

test("sendAnswer and sendIce are refused until a mobile is paired", () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();

  assert.equal(connection.sendAnswer("v=0\r\n"), false);
  assert.equal(
    connection.sendIce({ candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: null }),
    false
  );
  assert.deepEqual(
    sockets[0]?.sent.map((raw) => JSON.parse(raw).type),
    ["register-desktop"]
  );
});

test("sendAnswer and sendIce address the paired mobile", () => {
  const { sockets, connection } = createHarness();
  connection.start();
  sockets[0]?.simulateOpen();
  sockets[0]?.simulateMessage({
    type: "desktop-registered",
    sessionId: "s-1",
    desktopId: "desktop-1",
    pairingCode: "123456",
    expiresAt: Date.now() + 60_000,
  });
  sockets[0]?.simulateMessage({
    type: "paired",
    sessionId: "s-1",
    desktopPeerId: "desktop-1",
    mobilePeerId: "mobile-A",
  });

  const candidate = {
    candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: null,
  };

  assert.equal(connection.sendAnswer("v=0\r\n"), true);
  assert.equal(connection.sendIce(candidate), true);

  const sent = (sockets[0]?.sent ?? []).map((raw) => JSON.parse(raw));
  assert.deepEqual(sent[1], { type: "answer", from: "desktop-1", to: "mobile-A", sdp: "v=0\r\n" });
  assert.deepEqual(sent[2], { type: "ice", from: "desktop-1", to: "mobile-A", candidate });
});

test("an offer from the paired mobile is surfaced to the owner", () => {
  const signals: unknown[] = [];
  const { sockets, connection } = createHarnessWith({ onSignal: (signal) => signals.push(signal) });
  connection.start();
  sockets[0]?.simulateOpen();
  sockets[0]?.simulateMessage({
    type: "desktop-registered",
    sessionId: "s-1",
    desktopId: "desktop-1",
    pairingCode: "123456",
    expiresAt: Date.now() + 60_000,
  });
  sockets[0]?.simulateMessage({
    type: "paired",
    sessionId: "s-1",
    desktopPeerId: "desktop-1",
    mobilePeerId: "mobile-A",
  });

  sockets[0]?.simulateMessage({
    type: "offer",
    from: "mobile-A",
    to: "desktop-1",
    sdp: "v=0\r\nremote",
  });

  assert.deepEqual(signals, [
    { type: "offer", from: "mobile-A", to: "desktop-1", sdp: "v=0\r\nremote" },
  ]);

  // A signal claimed by a different peer is stale and must be dropped.
  sockets[0]?.simulateMessage({
    type: "ice",
    from: "mobile-OLD",
    to: "desktop-1",
    candidate: { candidate: "candidate:1" },
  });
  assert.equal(signals.length, 1);
});

test("no reconnect is scheduled after shutdown against the real server", async (t) => {
  const wss = createSignalingServer({ port: 0, host: "127.0.0.1", desktopSecret: TEST_DESKTOP_SECRET });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", (error: Error) => reject(error));
  });

  const connection = createSignalingConnection({
    url: `ws://127.0.0.1:${getBoundPort(wss)}/signaling`,
    desktopId: "desktop-shutdown",
    registrationKey: TEST_DESKTOP_SECRET,
    createSocket: createWsAdapter,
    reconnectDelayMs: 10,
  });

  t.after(async () => {
    connection.stop();
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  connection.start();
  await waitFor(() => connection.getState().status === "waiting");

  const connectedClients = wss.clients.size;
  connection.stop();

  await sleep(60);

  assert.equal(connection.isRunning(), false);
  assert.equal(connection.getState().status, "idle");
  assert.equal(wss.clients.size, 0, `expected all clients gone, had ${connectedClients}`);
});
