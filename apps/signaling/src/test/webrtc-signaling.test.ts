/**
 * WebRTC negotiation routing tests.
 *
 * These exercise the signaling server only: no media, no RTCPeerConnection.
 * Direction is mobile-offer / desktop-answer (the mobile camera is the
 * offerer), and ICE flows both ways. They assert that negotiation reaches
 * exactly one paired peer, that identity is stamped by the server, and that
 * bad input is rejected without taking the server down.
 */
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
  readonly received: Message[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const parsed: unknown = JSON.parse(String(data));
      if (typeof parsed !== "object" || parsed === null) return;
      const message = parsed as Message;
      this.received.push(message);

      const waiterIndex = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        waiter?.resolve(message);
        return;
      }
      this.queue.push(message);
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

  /** Asserts that no message of `type` arrives in the next window. */
  async silence(type: string, ms = 250): Promise<void> {
    const start = this.received.length;
    await new Promise((resolve) => setTimeout(resolve, ms));
    const arrived = this.received.slice(start).filter((message) => message.type === type);
    assert.equal(arrived.length, 0, `expected no "${type}" message, received ${arrived.length}`);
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
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      }),
  };
}

async function registerDesktop(url: string, desktopId = "desktop-1") {
  const peer = await Peer.connect(url);
  peer.send({ type: "register-desktop", desktopId, registrationKey: TEST_DESKTOP_SECRET });
  const registered = await peer.next("desktop-registered");
  return { peer, code: String(registered.pairingCode) };
}

async function pairedSession(url: string, desktopId = "desktop-1", mobilePeerId = "mobile-1") {
  const desktop = await registerDesktop(url, desktopId);
  const mobile = await Peer.connect(url);
  mobile.send({ type: "pair", pairingCode: desktop.code, mobilePeerId });
  await mobile.next("paired");
  await desktop.peer.next("paired");
  return { desktop, mobile };
}

const CANDIDATE = {
  candidate: "candidate:1 1 udp 2122260223 192.168.1.10 50000 typ host",
  sdpMid: "0",
  sdpMLineIndex: 0,
  usernameFragment: null,
};

test("a mobile offer reaches only the paired desktop and is stamped with the real sender", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  mobile.send({ type: "offer", from: "spoofed", to: "desktop-1", sdp: "v=0\r\noffer" });

  const offer = await desktop.peer.next("offer");
  assert.equal(offer.from, "mobile-1");
  assert.equal(offer.to, "desktop-1");
  assert.equal(offer.sdp, "v=0\r\noffer");

  // The mobile must not receive its own offer back.
  await mobile.silence("offer");
});

test("a desktop answer reaches the mobile with the authenticated sender", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  desktop.peer.send({ type: "answer", from: "spoofed", to: "mobile-1", sdp: "v=0\r\nanswer" });

  const answer = await mobile.next("answer");
  assert.equal(answer.from, "desktop-1");
  assert.equal(answer.to, "mobile-1");
  assert.equal(answer.sdp, "v=0\r\nanswer");
});

test("ICE candidates flow in both directions", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  mobile.send({ type: "ice", from: "mobile-1", to: "desktop-1", candidate: CANDIDATE });
  const toDesktop = await desktop.peer.next("ice");
  assert.deepEqual(toDesktop.candidate, CANDIDATE);
  assert.equal(toDesktop.from, "mobile-1");

  desktop.peer.send({ type: "ice", from: "desktop-1", to: "mobile-1", candidate: CANDIDATE });
  const toMobile = await mobile.next("ice");
  assert.deepEqual(toMobile.candidate, CANDIDATE);
  assert.equal(toMobile.from, "desktop-1");
});

test("an unpaired socket cannot send negotiation messages", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const stranger = await Peer.connect(server.url);
  t.after(() => stranger.close());

  stranger.send({ type: "offer", from: "x", to: "desktop-1", sdp: "v=0\r\n" });

  const error = await stranger.next("error");
  assert.match(String(error.message), /Not registered/);
});

test("a message addressed to another session's desktop is rejected and not delivered", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const first = await pairedSession(server.url, "desktop-1", "mobile-1");
  const second = await pairedSession(server.url, "desktop-2", "mobile-2");
  t.after(() => {
    first.desktop.peer.close();
    first.mobile.close();
    second.desktop.peer.close();
    second.mobile.close();
  });

  second.mobile.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\n" });

  const error = await second.mobile.next("error");
  assert.match(String(error.message), /different peer/);
  await first.desktop.peer.silence("offer");
});

test("role-inverted messages are rejected", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  desktop.peer.send({ type: "offer", to: "mobile-1", sdp: "v=0\r\n" });
  const desktopError = await desktop.peer.next("error");
  assert.match(String(desktopError.message), /Only the mobile/);
  await mobile.silence("offer");

  mobile.send({ type: "answer", to: "desktop-1", sdp: "v=0\r\n" });
  const mobileError = await mobile.next("error");
  assert.match(String(mobileError.message), /Only the desktop/);
  await desktop.peer.silence("answer");
});

test("malformed negotiation payloads are rejected and the server keeps working", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  mobile.send({ type: "offer", to: "desktop-1" });
  assert.match(String((await mobile.next("error")).message), /sdp is required/);

  mobile.send({ type: "offer", to: "desktop-1", sdp: 42 });
  assert.match(String((await mobile.next("error")).message), /sdp is required/);

  mobile.send({ type: "offer", to: "desktop-1", sdp: "x".repeat(300_000) });
  assert.match(String((await mobile.next("error")).message), /maximum size/);

  mobile.send({ type: "ice", to: "desktop-1", candidate: "candidate:1" });
  assert.match(String((await mobile.next("error")).message), /candidate is malformed/);

  desktop.peer.send({ type: "ice", to: "mobile-1", candidate: { candidate: 5 } });
  assert.match(String((await desktop.peer.next("error")).message), /candidate is malformed/);

  await desktop.peer.silence("offer");
  await mobile.silence("ice");

  // The session still relays valid traffic after the rejected payloads.
  mobile.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\n" });
  assert.equal((await desktop.peer.next("offer")).sdp, "v=0\r\n");
});

test("negotiation cannot be routed after the paired mobile disconnects", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => desktop.peer.close());

  mobile.close();
  await desktop.peer.next("peer-left");

  desktop.peer.send({ type: "answer", to: "mobile-1", sdp: "v=0\r\n" });
  const error = await desktop.peer.next("error");
  assert.match(String(error.message), /different peer|not connected/i);
});

test("a detached mobile is unregistered and cannot send an offer", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());

  const { desktop, mobile } = await pairedSession(server.url);
  t.after(() => {
    desktop.peer.close();
    mobile.close();
  });

  // The desktop drops the mobile; the server notifies the desktop and detaches
  // the mobile socket, leaving it unregistered.
  desktop.peer.send({ type: "disconnect-peer", peerId: "mobile-1" });
  await desktop.peer.next("peer-left");

  mobile.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\n" });
  const error = await mobile.next("error");
  assert.match(String(error.message), /Not registered/);
});
