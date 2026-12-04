import assert from "node:assert/strict";
import { WebSocket, type WebSocketServer } from "ws";
import { createSignalingServer, getBoundPort, type SignalingServerOptions } from "../server.js";

export type Message = Record<string, unknown>;

/** Registration credential used by every test server (not a real secret). */
export const TEST_DESKTOP_SECRET = "test-desktop-secret-0123456789abcdef";

/** A signaling client that buffers messages so tests can await them by type. */
export class Peer {
  private readonly queue: Message[] = [];
  private readonly waiters: Array<{
    type: string;
    filter: (message: Message) => boolean;
    resolve: (message: Message) => void;
  }> = [];
  readonly closed: Promise<number>;

  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const parsed: unknown = JSON.parse(String(data));
      if (typeof parsed !== "object" || parsed === null) return;
      const message = parsed as Message;

      const index = this.waiters.findIndex(
        (waiter) => waiter.type === message.type && waiter.filter(message)
      );
      if (index >= 0) {
        const [waiter] = this.waiters.splice(index, 1);
        waiter?.resolve(message);
        return;
      }
      this.queue.push(message);
    });
    this.closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  }

  static async connect(url: string, options?: { autoPong?: boolean }): Promise<Peer> {
    const ws = new WebSocket(url, options?.autoPong === false ? { autoPong: false } : undefined);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (error: Error) => reject(error));
    });
    return new Peer(ws);
  }

  send(message: Message): void {
    this.ws.send(JSON.stringify(message));
  }

  next(
    type: string,
    filter: (message: Message) => boolean = () => true,
    timeoutMs = 2000
  ): Promise<Message> {
    const index = this.queue.findIndex((message) => message.type === type && filter(message));
    if (index >= 0) {
      const [buffered] = this.queue.splice(index, 1);
      if (buffered) return Promise.resolve(buffered);
    }

    return new Promise<Message>((resolve, reject) => {
      const waiter = {
        type,
        filter,
        resolve: (message: Message) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error(`Timed out waiting for "${type}" message`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  /** Asserts that no message of `type` (matching `filter`) arrives within `ms`. */
  async expectNone(
    type: string,
    ms = 150,
    filter: (message: Message) => boolean = () => true
  ): Promise<void> {
    await sleep(ms);
    const found = this.queue.find((message) => message.type === type && filter(message));
    assert.equal(found, undefined, `unexpected "${type}" message: ${JSON.stringify(found)}`);
  }

  /** Messages of `type` already buffered (does not wait). */
  buffered(type: string): Message[] {
    return this.queue.filter((message) => message.type === type);
  }

  close(): void {
    this.ws.close();
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RunningServer {
  wss: WebSocketServer;
  url: string;
  stop: () => Promise<void>;
}

export async function startServer(options: SignalingServerOptions = {}): Promise<RunningServer> {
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

export interface DesktopHandle {
  peer: Peer;
  sessionId: string;
  /** The latest code the server issued (updated by `latestCode`). */
  code: string;
}

export async function registerDesktop(url: string, desktopId = "desktop-1"): Promise<DesktopHandle> {
  const peer = await Peer.connect(url);
  peer.send({
    type: "register-desktop",
    desktopId,
    desktopName: "Test Desktop",
    registrationKey: TEST_DESKTOP_SECRET,
  });
  const registered = await peer.next("desktop-registered");
  return {
    peer,
    sessionId: String(registered.sessionId),
    code: String(registered.pairingCode),
  };
}

/** Returns the most recent code the desktop was told about. */
export async function latestCode(desktop: DesktopHandle): Promise<string> {
  await sleep(30);
  const all = desktop.peer.buffered("desktop-registered");
  const last = all[all.length - 1];
  return last ? String(last.pairingCode) : desktop.code;
}

export interface MobileHandle {
  peer: Peer;
  peerId: string;
  paired: Message;
  token: string;
  slot: number;
}

/** Pairs one camera using the desktop's current code. */
export async function pairMobile(
  url: string,
  desktop: DesktopHandle,
  peerId: string
): Promise<MobileHandle> {
  const code = await latestCode(desktop);
  const peer = await Peer.connect(url);
  peer.send({ type: "pair", pairingCode: code, mobilePeerId: peerId, mobileName: `Cam ${peerId}` });
  const paired = await peer.next("paired");
  await desktop.peer.next("paired", (message) => message.mobilePeerId === peerId);
  return {
    peer,
    peerId,
    paired,
    token: String(paired.resumeToken),
    slot: Number(paired.slot),
  };
}
