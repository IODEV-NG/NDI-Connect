/**
 * CameraLink against the REAL signaling server: pairing, resume tokens,
 * reconnect, and independence from other cameras. Real WebSockets, real
 * server; no media. The desktop side is played by a raw WebSocket client.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEST_DESKTOP_SECRET } from "../../signaling/src/test/helpers";
import { createSignalingServer, getBoundPort } from "../../signaling/src/server";
import {
  backoffDelay,
  createCameraLink,
  describePairFailure,
  type CameraLink,
  type LinkState,
  type SocketLike,
} from "../src/lib/camera-link";
import { createMemorySessionStore, type SessionStore } from "../src/lib/session-store";

type Msg = Record<string, unknown>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

class Desktop {
  readonly messages: Msg[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      this.messages.push(JSON.parse(String(event.data)) as Msg);
    };
  }
  static async connect(url: string, id = "desktop-1"): Promise<Desktop> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("desktop connect failed"));
    });
    const desktop = new Desktop(ws);
    ws.send(JSON.stringify({
        type: "register-desktop",
        desktopId: id,
        desktopName: "Test Desktop",
        registrationKey: TEST_DESKTOP_SECRET,
      }));
    await waitFor(() => desktop.of("desktop-registered").length > 0, "desktop-registered");
    return desktop;
  }
  of(type: string): Msg[] {
    return this.messages.filter((m) => m.type === type);
  }
  get code(): string {
    return String(this.of("desktop-registered").at(-1)?.pairingCode);
  }
  async freshCode(): Promise<string> {
    await sleep(40);
    return this.code;
  }
  send(message: Msg): void {
    this.ws.send(JSON.stringify(message));
  }
  close(): void {
    this.ws.close();
  }
}

interface Rig {
  wss: ReturnType<typeof createSignalingServer>;
  url: string;
  stop: () => Promise<void>;
}

async function startServer(options: Parameters<typeof createSignalingServer>[0] = {}): Promise<Rig> {
  const wss = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    desktopSecret: TEST_DESKTOP_SECRET,
    ...options,
  });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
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

interface NetControl {
  up: boolean;
  /** Every socket the link opened, so a test can sever the live one. */
  sockets: SocketLike[];
}

function makeLink(
  url: string,
  store: SessionStore = createMemorySessionStore(),
  over: Partial<Parameters<typeof createCameraLink>[0]> = {}
): { link: CameraLink; net: NetControl; states: LinkState[]; store: SessionStore } {
  const net: NetControl = { up: true, sockets: [] };
  const states: LinkState[] = [];
  const link = createCameraLink({
    url,
    store,
    backoffBaseMs: 30,
    backoffMaxMs: 120,
    reconnectWindowMs: 3000,
    connectTimeoutMs: 500,
    pairTimeoutMs: 1500,
    createSocket: (target) => {
      if (!net.up) throw new Error("network down");
      const ws = new WebSocket(target) as unknown as SocketLike;
      net.sockets.push(ws);
      return ws;
    },
    ...over,
  });
  link.onState((s) => states.push(s));
  return { link, net, states, store };
}

/** Simulates Wi-Fi dropping: the network stays down and the open socket dies. */
function dropNetwork(net: NetControl): void {
  net.up = false;
  const ws = net.sockets.at(-1);
  // Close without a graceful goodbye; the link must treat it as an unexpected loss.
  (ws as unknown as WebSocket | undefined)?.close();
}

const phaseOf = (link: CameraLink) => link.getState().phase;

test("a phone pairs, gets a slot, and stores rotating reconnect credentials", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());
  const { link, store } = makeLink(rig.url);
  t.after(() => link.dispose());

  const result = await link.pair(desktop.code, "Stage left");
  assert.deepEqual(result, { ok: true, slot: 1 });
  const state = link.getState();
  assert.equal(state.phase, "paired");
  if (state.phase === "paired") {
    assert.equal(state.slot, 1);
    assert.equal(state.maxCameras, 5);
    assert.equal(state.desktopName, "Test Desktop");
  }

  const saved = store.load();
  assert.ok(saved);
  assert.match(saved.peerId, /^cam-[0-9a-f]{12}$/);
  assert.ok(saved.resumeToken.length >= 43);
  assert.equal(saved.name, "Stage left");
  assert.equal((await desktop.freshCode()) !== "", true);
  assert.equal(desktop.of("paired")[0]?.mobileName, "Stage left");
});

test("pairing failures return clear, specific messages and leave the phone ready to retry", async (t) => {
  const rig = await startServer({ pairFailureLimit: 3 });
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());
  const { link } = makeLink(rig.url);
  t.after(() => link.dispose());

  const wrong = desktop.code === "000000" ? "111111" : "000000";
  const bad = await link.pair(wrong, "x");
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.reason, "invalid-code");
    assert.match(bad.message, /not valid/);
  }
  assert.equal(phaseOf(link), "idle");

  const short = await link.pair("123", "x");
  assert.equal(short.ok, false);

  // Two more wrong codes exhaust the limit of 3 failed attempts...
  await link.pair(wrong, "x");
  await link.pair(wrong, "x");
  const limited = await link.pair(desktop.code, "x");
  assert.equal(limited.ok, false);
  if (!limited.ok) {
    assert.equal(limited.reason, "rate-limited");
    assert.match(limited.message, /Wait \d+ seconds/);
  }
});

test("the sixth phone is told the desktop is full; the first five stay paired", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const links: CameraLink[] = [];
  for (let i = 0; i < 5; i += 1) {
    const { link } = makeLink(rig.url);
    links.push(link);
    const result = await link.pair(await desktop.freshCode(), `Cam ${i + 1}`);
    assert.equal(result.ok, true);
  }
  t.after(() => links.forEach((l) => l.dispose()));

  const sixth = makeLink(rig.url);
  t.after(() => sixth.link.dispose());
  const refused = await sixth.link.pair(await desktop.freshCode(), "Sixth");
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.reason, "capacity-full");
    assert.match(refused.message, /camera slots/);
  }
  assert.ok(links.every((l) => l.getState().phase === "paired"));
});

test("a dropped phone reconnects into the same slot with no duplicate camera", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const other = makeLink(rig.url);
  await other.link.pair(await desktop.freshCode(), "Other");
  const { link, net, states, store } = makeLink(rig.url);
  t.after(() => {
    link.dispose();
    other.link.dispose();
  });
  await link.pair(await desktop.freshCode(), "Main");
  const tokenBefore = store.load()?.resumeToken;
  const peerId = store.load()?.peerId;

  dropNetwork(net);
  await waitFor(() => phaseOf(link) === "reconnecting", "reconnecting state");
  await waitFor(
    () => desktop.of("peer-left").some((m) => m.peerId === peerId && m.reserved === true),
    "desktop told the slot is reserved"
  );
  assert.equal(phaseOf(other.link), "paired", "the other camera is unaffected by the drop");

  net.up = true; // Wi-Fi is back
  await waitFor(() => phaseOf(link) === "paired", "resumed");

  const resumed = link.getState();
  assert.ok(resumed.phase === "paired" && resumed.resumed && resumed.slot === 2);
  assert.notEqual(store.load()?.resumeToken, tokenBefore, "token rotated after resume");
  assert.equal(store.load()?.peerId, peerId, "same identity");

  const resumedEvents = desktop.of("paired").filter((m) => m.mobilePeerId === peerId && m.resumed === true);
  assert.equal(resumedEvents.length, 1);
  assert.equal(resumedEvents[0]?.cameraCount, 2, "still two cameras, not three");
  assert.ok(states.some((s) => s.phase === "reconnecting"));
});

test("a reload resumes the saved session; the slot is not duplicated", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const store = createMemorySessionStore();
  const first = makeLink(rig.url, store);
  await first.link.pair(await desktop.freshCode(), "Reloaded");
  first.link.dispose(); // the page unloads; credentials survive in storage

  const second = makeLink(rig.url, store);
  t.after(() => second.link.dispose());
  assert.equal(second.link.hasSavedSession(), true);
  assert.equal(second.link.resumeSaved(), true);
  await waitFor(() => phaseOf(second.link) === "paired", "resumed after reload");

  const state = second.link.getState();
  assert.ok(state.phase === "paired" && state.slot === 1 && state.cameraCount === 1);
});

test("reconnect gives up after the window, forgets credentials and says why", async (t) => {
  const rig = await startServer({ reconnectGraceMs: 150 });
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const { link, net, store } = makeLink(rig.url, createMemorySessionStore(), { reconnectWindowMs: 600 });
  t.after(() => link.dispose());
  await link.pair(await desktop.freshCode(), "Lost");

  dropNetwork(net); // stays down past both the grace and the window
  await waitFor(() => phaseOf(link) === "ended", "ended after window", 5000);

  const state = link.getState();
  assert.ok(state.phase === "ended" && state.reason === "connection-lost");
  assert.equal(store.load(), null);
});

test("a reservation that expired on the server is refused and the phone ends cleanly", async (t) => {
  const rig = await startServer({ reconnectGraceMs: 150 });
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const { link, net, store } = makeLink(rig.url, createMemorySessionStore(), { reconnectWindowMs: 5000 });
  t.after(() => link.dispose());
  await link.pair(await desktop.freshCode(), "Late");

  dropNetwork(net);
  await sleep(400); // longer than the 150 ms reservation
  net.up = true;
  await waitFor(() => phaseOf(link) === "ended", "ended after refused resume", 5000);

  const state = link.getState();
  assert.ok(state.phase === "ended" && state.reason === "connection-lost");
  assert.match(state.phase === "ended" ? state.message : "", /pair again/i);
  assert.equal(store.load(), null);
});

test("leaving removes only this camera and forgets its credentials", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const keep = makeLink(rig.url);
  await keep.link.pair(await desktop.freshCode(), "Keep");
  const leave = makeLink(rig.url);
  await leave.link.pair(await desktop.freshCode(), "Leave");
  t.after(() => {
    keep.link.dispose();
    leave.link.dispose();
  });

  const peerId = leave.store.load()?.peerId;
  leave.link.leave();
  await waitFor(
    () => desktop.of("peer-left").some((m) => m.peerId === peerId && m.reserved === false),
    "desktop told the camera left"
  );
  assert.equal(leave.store.load(), null);
  assert.equal(phaseOf(leave.link), "idle");
  assert.equal(phaseOf(keep.link), "paired");
  await sleep(100);
  assert.equal(phaseOf(keep.link), "paired");
});

test("the desktop removing a camera ends that phone without reconnecting", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const { link, store } = makeLink(rig.url);
  t.after(() => link.dispose());
  await link.pair(await desktop.freshCode(), "Removed");
  const peerId = store.load()?.peerId;

  desktop.send({ type: "disconnect-peer", peerId });
  await waitFor(() => phaseOf(link) === "ended", "ended by desktop");
  const state = link.getState();
  assert.ok(state.phase === "ended" && state.reason === "removed-by-desktop");
  await sleep(150);
  assert.equal(phaseOf(link), "ended", "must not try to reconnect");
  assert.equal(store.load(), null);
});

test("the desktop going away ends every phone with a clear reason", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);

  const a = makeLink(rig.url);
  const b = makeLink(rig.url);
  t.after(() => {
    a.link.dispose();
    b.link.dispose();
  });
  await a.link.pair(await desktop.freshCode(), "A");
  await b.link.pair(await desktop.freshCode(), "B");

  desktop.close();
  await waitFor(() => phaseOf(a.link) === "ended" && phaseOf(b.link) === "ended", "both ended");
  for (const phone of [a, b]) {
    const state = phone.link.getState();
    assert.ok(state.phase === "ended" && state.reason === "desktop-left");
  }
});

test("offers and ICE are stamped for the desktop and reach it from the right camera", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const one = makeLink(rig.url);
  const two = makeLink(rig.url);
  t.after(() => {
    one.link.dispose();
    two.link.dispose();
  });
  await one.link.pair(await desktop.freshCode(), "One");
  await two.link.pair(await desktop.freshCode(), "Two");

  assert.equal(one.link.sendOffer("v=0\r\none"), true);
  assert.equal(two.link.sendOffer("v=0\r\ntwo"), true);
  assert.equal(two.link.sendIce({ candidate: "candidate:1 1 udp 1 10.0.0.1 1 typ host", sdpMid: "0", sdpMLineIndex: 0 }), true);
  await waitFor(() => desktop.of("offer").length === 2 && desktop.of("ice").length === 1, "desktop got signals");

  const offers = new Map(desktop.of("offer").map((m) => [m.from, m.sdp]));
  assert.equal(offers.get(one.store.load()?.peerId), "v=0\r\none");
  assert.equal(offers.get(two.store.load()?.peerId), "v=0\r\ntwo");
  assert.equal(desktop.of("ice")[0]?.from, two.store.load()?.peerId);

  // The desktop's answer reaches only the camera it addresses.
  const received: Record<string, Msg[]> = { one: [], two: [] };
  one.link.onMessage((m) => received.one!.push(m));
  two.link.onMessage((m) => received.two!.push(m));
  desktop.send({ type: "answer", to: two.store.load()?.peerId, sdp: "v=0\r\nanswer-two" });
  await waitFor(() => received.two!.length === 1, "answer for two");
  await sleep(60);
  assert.equal(received.one!.length, 0);

  // quality-request reaches only its target.
  desktop.send({ type: "quality-request", to: one.store.load()?.peerId, profile: "eco" });
  await waitFor(() => received.one!.some((m) => m.type === "quality-request"), "quality request");
  assert.equal(received.two!.some((m) => m.type === "quality-request"), false);
});

test("sending before pairing is refused instead of silently dropped", () => {
  const { link } = makeLink("ws://127.0.0.1:1/signaling");
  assert.equal(link.sendOffer("v=0\r\n"), false);
  assert.equal(link.sendIce(null), false);
  link.dispose();
});

test("backoff grows then caps, and every failure reason has a message", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => backoffDelay(n, 500, 4000)), [500, 1000, 2000, 4000, 4000, 4000]);
  for (const reason of [
    "invalid-code", "expired-code", "code-already-used", "desktop-offline", "already-paired",
    "invalid-request", "capacity-full", "rate-limited", "invalid-resume", "timeout", "network",
  ] as const) {
    assert.ok(describePairFailure(reason).length > 10, reason);
  }
  assert.match(describePairFailure("rate-limited", 12_300), /13 seconds/);
});

test("Stop is announced to the desktop for this camera only, and the phone stays paired", async (t) => {
  const rig = await startServer();
  t.after(() => rig.stop());
  const desktop = await Desktop.connect(rig.url);
  t.after(() => desktop.close());

  const one = makeLink(rig.url);
  t.after(() => one.link.dispose());
  assert.equal(one.link.sendCameraStopped(), false, "not paired yet: nothing is sent");
  await one.link.pair(desktop.code, "Cam A");
  const two = makeLink(rig.url);
  t.after(() => two.link.dispose());
  await two.link.pair(await desktop.freshCode(), "Cam B");

  assert.equal(one.link.sendCameraStopped(), true);
  await waitFor(() => desktop.of("camera-stopped").length === 1, "camera-stopped");
  assert.equal(desktop.of("camera-stopped")[0]?.slot, 1, "attributed to camera A's slot");
  assert.equal(phaseOf(one.link), "paired");
  assert.equal(phaseOf(two.link), "paired");
  assert.equal(desktop.of("peer-left").length, 0);
});
