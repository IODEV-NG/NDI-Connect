import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket, type WebSocketServer } from "ws";
import { TEST_DESKTOP_SECRET } from "./helpers.js";
import { createSignalingServer, getBoundPort, type SignalingServerOptions } from "../server.js";

type Message = Record<string, unknown>;

class Peer {
  private readonly queue: Message[] = [];
  private readonly waiters: Array<{
    predicate: (message: Message) => boolean;
    resolve: (message: Message) => void;
  }> = [];

  readonly closed: Promise<number>;

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const parsed: unknown = JSON.parse(String(data));
      if (typeof parsed !== "object" || parsed === null) return;
      const message = parsed as Message;

      const waiterIndex = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        waiter?.resolve(message);
        return;
      }
      this.queue.push(message);
    });

    this.closed = new Promise<number>((resolve) => {
      ws.on("close", (code) => resolve(code));
    });
  }

  static async connect(url: string): Promise<Peer> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (error: Error) => reject(error));
    });
    return new Peer(ws);
  }

  send(message: Message): void {
    this.ws.send(JSON.stringify(message));
  }

  next(type: string, timeoutMs = 2000): Promise<Message> {
    const bufferedIndex = this.queue.findIndex((message) => message.type === type);
    if (bufferedIndex >= 0) {
      const [buffered] = this.queue.splice(bufferedIndex, 1);
      if (buffered) return Promise.resolve(buffered);
    }

    return new Promise<Message>((resolve, reject) => {
      const waiter = {
        predicate: (message: Message) => message.type === type,
        resolve: (message: Message) => {
          clearTimeout(timer);
          resolve(message);
        },
      };

      const removeWaiter = () => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
      };

      const timer = setTimeout(() => {
        removeWaiter();
        reject(new Error(`Timed out waiting for "${type}" message`));
      }, timeoutMs);

      this.waiters.push(waiter);
    });
  }

  close(): void {
    this.ws.close();
  }
}

interface RunningServer {
  wss: WebSocketServer;
  url: string;
  stop: () => Promise<void>;
}

async function startServer(options: SignalingServerOptions = {}): Promise<RunningServer> {
  const wss = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    desktopSecret: TEST_DESKTOP_SECRET,
    ...options,
  });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", (error: Error) => reject(error));
  });

  return {
    wss,
    url: `ws://127.0.0.1:${getBoundPort(wss)}/signaling`,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => resolve());
      }),
  };
}

async function registerDesktop(
  url: string,
  desktopId = "desktop-1"
): Promise<{ peer: Peer; code: string; sessionId: string; expiresAt: number }> {
  const peer = await Peer.connect(url);
  peer.send({
    type: "register-desktop",
    desktopId,
    desktopName: "Test Desktop",
    registrationKey: TEST_DESKTOP_SECRET,
  });

  const registered = await peer.next("desktop-registered");
  assert.equal(typeof registered.pairingCode, "string");
  assert.equal(typeof registered.sessionId, "string");

  return {
    peer,
    code: String(registered.pairingCode),
    sessionId: String(registered.sessionId),
    expiresAt: Number(registered.expiresAt),
  };
}

function otherCode(issued: string): string {
  return issued === "000000" ? "111111" : "000000";
}

test("valid pairing code pairs the mobile with the desktop", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  assert.match(desktop.code, /^\d{6}$/, "server issues a 6-digit numeric code");
  assert.ok(desktop.expiresAt > Date.now(), "code carries a future expiry");

  const mobile = await Peer.connect(server.url);
  t.after(() => mobile.close());

  mobile.send({
    type: "pair",
    pairingCode: desktop.code,
    mobilePeerId: "mobile-A",
    mobileName: "Pixel",
  });

  const mobilePaired = await mobile.next("paired");
  const desktopPaired = await desktop.peer.next("paired");

  assert.equal(mobilePaired.sessionId, desktop.sessionId);
  assert.equal(desktopPaired.sessionId, desktop.sessionId);
  assert.equal(mobilePaired.desktopPeerId, "desktop-1");
  assert.equal(mobilePaired.mobilePeerId, "mobile-A");
  assert.equal(desktopPaired.mobilePeerId, "mobile-A");
});

test("an unknown pairing code is rejected and never pairs", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  const mobile = await Peer.connect(server.url);
  t.after(() => mobile.close());

  mobile.send({
    type: "pair",
    pairingCode: otherCode(desktop.code),
    mobilePeerId: "mobile-B",
  });

  const error = await mobile.next("pair-error");
  assert.equal(error.reason, "invalid-code");
});

test("an expired pairing code is rejected and the desktop receives a fresh code", async (t) => {
  const server = await startServer({ pairingCodeTtlMs: 25 });
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  await new Promise((resolve) => setTimeout(resolve, 60));

  const mobile = await Peer.connect(server.url);
  t.after(() => mobile.close());

  mobile.send({
    type: "pair",
    pairingCode: desktop.code,
    mobilePeerId: "mobile-C",
  });

  const error = await mobile.next("pair-error");
  assert.equal(error.reason, "expired-code");

  const refreshed = await desktop.peer.next("desktop-registered");
  assert.equal(typeof refreshed.pairingCode, "string");
  assert.notEqual(refreshed.pairingCode, desktop.code, "a fresh code replaces the expired one");
});

test("a duplicate pairing attempt with a consumed code is rejected", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  const firstMobile = await Peer.connect(server.url);
  t.after(() => firstMobile.close());

  firstMobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId: "mobile-D" });
  await firstMobile.next("paired");
  await desktop.peer.next("paired");

  const secondMobile = await Peer.connect(server.url);
  t.after(() => secondMobile.close());

  secondMobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId: "mobile-E" });
  const error = await secondMobile.next("pair-error");

  assert.equal(error.reason, "code-already-used");

  // The existing pairing must survive the duplicate attempt.
  secondMobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId: "mobile-E" });
  const repeated = await secondMobile.next("pair-error");
  assert.equal(repeated.reason, "code-already-used");
});

test("desktop disconnection notifies the paired mobile", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  const mobile = await Peer.connect(server.url);
  t.after(() => mobile.close());

  mobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId: "mobile-F" });
  await mobile.next("paired");
  await desktop.peer.next("paired");

  desktop.peer.close();

  const peerLeft = await mobile.next("peer-left");
  assert.equal(peerLeft.role, "desktop");
  assert.equal(peerLeft.peerId, "desktop-1");
});

test("mobile disconnection notifies the desktop and restores a usable code", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  const mobile = await Peer.connect(server.url);
  mobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId: "mobile-G" });
  await mobile.next("paired");
  await desktop.peer.next("paired");

  mobile.close();

  const peerLeft = await desktop.peer.next("peer-left");
  assert.equal(peerLeft.role, "mobile");
  assert.equal(peerLeft.peerId, "mobile-G");

  const refreshed = await desktop.peer.next("desktop-registered");
  assert.equal(typeof refreshed.pairingCode, "string");
  assert.notEqual(refreshed.pairingCode, desktop.code);

  // The replacement code is a real, working code.
  const replacement = await Peer.connect(server.url);
  t.after(() => replacement.close());
  replacement.send({
    type: "pair",
    pairingCode: String(refreshed.pairingCode),
    mobilePeerId: "mobile-H",
  });
  const paired = await replacement.next("paired");
  assert.equal(paired.mobilePeerId, "mobile-H");
});

test("register-desktop without a desktopId is rejected", async (t) => {
  const server = await startServer();
  t.after(async () => {
    await server.stop();
  });

  const peer = await Peer.connect(server.url);
  t.after(() => peer.close());

  peer.send({ type: "register-desktop" });
  const error = await peer.next("error");
  assert.match(String(error.message), /desktopId is required/);
});
