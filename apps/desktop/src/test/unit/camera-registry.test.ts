/**
 * The registry owns one RTCPeerConnection per camera. These tests drive it with
 * a fake peer connection and prove the isolation rules: independent state,
 * correctly addressed answers/ICE, and per-camera cleanup. They do not prove
 * media works; that is the simulation harness's job.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCameraRegistry,
  type PeerConnectionLike,
  type RegistryBridge,
  type RegistryEvents,
} from "../../renderer/cameraRegistry";
import type { CameraRuntime, CameraStats, StatEntry } from "../../renderer/cameraModel";

class FakePc implements PeerConnectionLike {
  connectionState = "new";
  iceConnectionState = "new";
  signalingState = "stable";
  onicecandidate: PeerConnectionLike["onicecandidate"] = null;
  ontrack: PeerConnectionLike["ontrack"] = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onsignalingstatechange: (() => void) | null = null;
  closed = false;
  remote: string | null = null;
  readonly log: string[] = [];
  readonly ice: unknown[] = [];
  failRemote = false;
  failStats = false;
  entries: StatEntry[] = [];

  constructor(readonly id: number) {}

  async setRemoteDescription(d: { type: "offer"; sdp: string }): Promise<void> {
    this.log.push("setRemote");
    if (this.failRemote) throw new Error(`bad offer ${this.id}`);
    this.remote = d.sdp;
  }
  async createAnswer(): Promise<{ type: "answer"; sdp: string }> {
    this.log.push("createAnswer");
    return { type: "answer", sdp: `answer-from-pc${this.id}` };
  }
  async setLocalDescription(): Promise<void> {
    this.log.push("setLocal");
  }
  async addIceCandidate(c: unknown): Promise<void> {
    this.log.push("addIce");
    this.ice.push(c);
  }
  async getStats() {
    if (this.failStats) throw new Error("stats unavailable");
    const entries = this.entries;
    return { forEach: (cb: (e: StatEntry) => void) => entries.forEach(cb) };
  }
  close(): void {
    this.closed = true;
  }
}

function harness(adaptive = false, failRemoteForPc: readonly number[] = []) {
  const pcs: FakePc[] = [];
  const answers: Array<{ sdp: string; peerId: string }> = [];
  const iceOut: Array<{ candidate: unknown; peerId: string }> = [];
  const runtime: Record<string, Partial<CameraRuntime>> = {};
  const streams: Record<string, unknown> = {};
  const closed: string[] = [];
  const stats: Array<{ peerId: string; stats: CameraStats }> = [];
  const quality: Array<{ peerId: string; profile: string }> = [];
  let clock = 1_000;
  let answerOk = true;

  const bridge: RegistryBridge = {
    getIceServers: async () => [],
    sendWebRtcAnswer: async (sdp, peerId) => {
      answers.push({ sdp, peerId });
      return answerOk ? { ok: true } : { ok: false, error: "relay refused" };
    },
    sendWebRtcIce: async (candidate, peerId) => {
      iceOut.push({ candidate, peerId });
      return { ok: true };
    },
  };
  const events: RegistryEvents = {
    patch: (peerId, patch) => {
      runtime[peerId] = { ...runtime[peerId], ...patch };
    },
    stats: (peerId, s) => stats.push({ peerId, stats: s }),
    stream: (peerId, stream) => {
      if (stream === null) delete streams[peerId];
      else streams[peerId] = stream;
    },
    closed: (peerId) => closed.push(peerId),
    qualityRequest: (peerId, profile) => quality.push({ peerId, profile }),
  };

  const registry = createCameraRegistry({
    bridge,
    createPeerConnection: () => {
      const pc = new FakePc(pcs.length + 1);
      pc.failRemote = failRemoteForPc.includes(pc.id);
      pcs.push(pc);
      return pc;
    },
    createStream: (track) => ({ track }),
    events,
    now: () => clock,
    adaptive,
  });

  return {
    registry,
    pcs,
    answers,
    iceOut,
    runtime,
    streams,
    closed,
    stats,
    quality,
    tick: (ms: number) => {
      clock += ms;
    },
    setAnswerOk: (ok: boolean) => {
      answerOk = ok;
    },
  };
}

const offer = (from: string) => ({ type: "offer" as const, from, sdp: `offer-${from}` });

test("five cameras each get their own peer connection and a correctly addressed answer", async () => {
  const h = harness();
  const ids = ["cam-1", "cam-2", "cam-3", "cam-4", "cam-5"];
  await Promise.all(ids.map((id) => h.registry.handleSignal(offer(id))));

  assert.equal(h.pcs.length, 5);
  assert.deepEqual(h.registry.peerIds().sort(), ids);
  assert.equal(new Set(h.pcs).size, 5, "no connection is shared");

  // Each peer connection saw exactly its own offer, and its answer went to its own camera.
  const byPeer = new Map(h.answers.map((a) => [a.peerId, a.sdp]));
  assert.equal(byPeer.size, 5);
  for (const pc of h.pcs) {
    const peer = ids.find((id) => pc.remote === `offer-${id}`);
    assert.ok(peer, "pc must hold exactly one camera's offer");
    assert.equal(byPeer.get(peer), `answer-from-pc${pc.id}`);
  }
});

test("ICE is routed to the right camera and queued until its offer is applied", async () => {
  const h = harness();
  const early = { candidate: "candidate:early" };

  // ICE for cam-2 arrives before any offer for cam-2.
  await h.registry.handleSignal({ type: "ice", from: "cam-2", candidate: early });
  await h.registry.handleSignal(offer("cam-1"));
  assert.equal(h.pcs[0]?.ice.length, 0, "cam-1 must not receive cam-2's candidate");

  await h.registry.handleSignal(offer("cam-2"));
  const cam2 = h.pcs[1]!;
  assert.deepEqual(cam2.ice, [early]);
  // The queued candidate was applied after the remote description, before the answer.
  assert.deepEqual(cam2.log.slice(0, 3), ["setRemote", "addIce", "createAnswer"]);

  // Later ICE goes straight to the right connection.
  await h.registry.handleSignal({ type: "ice", from: "cam-1", candidate: { candidate: "candidate:c1" } });
  assert.deepEqual(h.pcs[0]?.ice, [{ candidate: "candidate:c1" }]);
  assert.equal(cam2.ice.length, 1);
});

test("local ICE candidates are sent tagged with the camera they belong to", async () => {
  const h = harness();
  await h.registry.handleSignal(offer("cam-1"));
  await h.registry.handleSignal(offer("cam-2"));
  h.pcs[1]!.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: "local-2" }) } });
  h.pcs[0]!.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: "local-1" }) } });
  assert.deepEqual(h.iceOut, [
    { candidate: { candidate: "local-2" }, peerId: "cam-2" },
    { candidate: { candidate: "local-1" }, peerId: "cam-1" },
  ]);
});

test("connection state is tracked per camera and never leaks across cameras", async () => {
  const h = harness();
  await h.registry.handleSignal(offer("cam-1"));
  await h.registry.handleSignal(offer("cam-2"));

  const [pc1, pc2] = h.pcs as [FakePc, FakePc];
  pc1.connectionState = "connected";
  pc1.iceConnectionState = "connected";
  pc1.onconnectionstatechange?.();
  pc1.oniceconnectionstatechange?.();
  pc2.iceConnectionState = "failed";
  pc2.oniceconnectionstatechange?.();

  assert.equal(h.runtime["cam-1"]?.connectionState, "connected");
  assert.equal(h.runtime["cam-1"]?.iceState, "connected");
  assert.equal(h.runtime["cam-2"]?.iceState, "failed");
  assert.notEqual(h.runtime["cam-2"]?.connectionState, "connected");

  pc1.ontrack?.({ track: "video-1", streams: [] });
  assert.ok(h.streams["cam-1"]);
  assert.equal(h.streams["cam-2"], undefined);
});

test("closing one camera cleans only its resources and leaves the others running", async () => {
  const h = harness();
  for (const id of ["cam-1", "cam-2", "cam-3"]) await h.registry.handleSignal(offer(id));
  h.pcs[1]!.ontrack?.({ track: "v2", streams: [] });
  h.pcs[0]!.ontrack?.({ track: "v1", streams: [] });

  h.registry.sync(["cam-1", "cam-3"]); // cam-2 dropped or went reconnecting

  assert.equal(h.pcs[1]!.closed, true);
  assert.equal(h.pcs[0]!.closed, false);
  assert.equal(h.pcs[2]!.closed, false);
  assert.deepEqual(h.registry.peerIds().sort(), ["cam-1", "cam-3"]);
  assert.deepEqual(h.closed, ["cam-2"]);
  assert.equal(h.streams["cam-2"], undefined);
  assert.ok(h.streams["cam-1"]);
  // Handlers on the closed connection are detached.
  assert.equal(h.pcs[1]!.ontrack, null);
  assert.equal(h.pcs[1]!.onicecandidate, null);
});

test("a failing camera does not interrupt the others", async () => {
  // The second connection created (cam-2) rejects its offer.
  const h = harness(false, [2]);
  await h.registry.handleSignal(offer("cam-1"));
  await h.registry.handleSignal(offer("cam-2"));
  await h.registry.handleSignal(offer("cam-3"));

  assert.equal(h.runtime["cam-2"]?.error, "bad offer 2");
  assert.equal(h.runtime["cam-1"]?.error ?? null, null);
  assert.equal(h.runtime["cam-3"]?.error ?? null, null);

  assert.deepEqual(
    h.answers.map((a) => a.peerId).sort(),
    ["cam-1", "cam-3"],
    "only the healthy cameras were answered"
  );
  assert.equal(h.pcs[0]!.closed, false);
  assert.equal(h.pcs[2]!.closed, false);

  // The failed camera can recover with a fresh offer (a new, healthy connection).
  await h.registry.handleSignal(offer("cam-2"));
  assert.equal(h.answers.filter((a) => a.peerId === "cam-2").length, 1);
});

test("an answer the server refuses is reported on that camera only", async () => {
  const h = harness();
  await h.registry.handleSignal(offer("cam-1"));
  h.setAnswerOk(false);
  await h.registry.handleSignal(offer("cam-2"));
  assert.equal(h.runtime["cam-1"]?.error ?? null, null);
  assert.equal(h.runtime["cam-2"]?.error, "relay refused");
});

test("a new offer from the same camera replaces its connection without a duplicate", async () => {
  const h = harness();
  await h.registry.handleSignal(offer("cam-1"));
  const old = h.pcs[0]!;
  old.ontrack?.({ track: "v", streams: [] });

  await h.registry.handleSignal(offer("cam-1")); // the phone restarted transmission

  assert.equal(old.closed, true);
  assert.equal(h.pcs.length, 2);
  assert.deepEqual(h.registry.peerIds(), ["cam-1"]);
  assert.equal(h.streams["cam-1"], undefined, "the old stream is released until the new track arrives");

  // Late events from the replaced connection are ignored.
  const before = { ...h.runtime["cam-1"] };
  old.iceConnectionState = "failed";
  old.oniceconnectionstatechange?.();
  assert.equal(h.runtime["cam-1"]?.iceState, before.iceState);
});

test("stats are sampled per camera and a failing getStats does not block the others", async () => {
  const h = harness();
  for (const id of ["cam-1", "cam-2", "cam-3"]) await h.registry.handleSignal(offer(id));

  const frames = (n: number): StatEntry[] => [
    { type: "inbound-rtp", kind: "video", bytesReceived: n * 4000, framesDecoded: n, packetsReceived: n, frameWidth: 960, frameHeight: 540 },
  ];
  h.pcs[0]!.entries = frames(30);
  h.pcs[1]!.failStats = true;
  h.pcs[2]!.entries = frames(10);

  await h.registry.sample();
  h.tick(1000);
  h.pcs[0]!.entries = frames(60);
  h.pcs[2]!.entries = frames(25);
  await h.registry.sample();

  const latest = (peerId: string) => h.stats.filter((s) => s.peerId === peerId).at(-1)?.stats;
  assert.equal(latest("cam-1")?.framesDecoded, 60);
  assert.equal(latest("cam-1")?.fps, 30);
  assert.equal(latest("cam-3")?.framesDecoded, 25);
  assert.equal(latest("cam-3")?.fps, 15);
  assert.equal(latest("cam-2"), undefined);
});

test("adaptive quality requests a lower profile for the struggling camera only", async () => {
  const h = harness(true);
  await h.registry.handleSignal(offer("good"));
  await h.registry.handleSignal(offer("bad"));

  let goodFrames = 0;
  let badFrames = 0;
  const entries = (n: number): StatEntry[] => [
    { type: "inbound-rtp", kind: "video", bytesReceived: n * 3000, framesDecoded: n, framesDropped: 0, packetsReceived: n, frameWidth: 960, frameHeight: 540 },
  ];

  for (let i = 0; i < 8; i += 1) {
    goodFrames += 30;
    badFrames += 6; // 6 fps: poor
    h.pcs[0]!.entries = entries(goodFrames);
    h.pcs[1]!.entries = entries(badFrames);
    await h.registry.sample();
    h.tick(1000);
  }

  assert.deepEqual(h.quality, [{ peerId: "bad", profile: "eco" }]);
  assert.equal(h.runtime["bad"]?.profile, "eco");
  assert.equal(h.runtime["good"]?.profile, undefined);
});

test("closeAll releases every connection", async () => {
  const h = harness();
  for (const id of ["a", "b", "c", "d", "e"]) await h.registry.handleSignal(offer(id));
  h.registry.closeAll();
  assert.ok(h.pcs.every((pc) => pc.closed));
  assert.deepEqual(h.registry.peerIds(), []);
  assert.equal(h.closed.length, 5);
});

test("Stop on one camera releases only its connection; the other four keep streaming", async () => {
  const h = harness();
  const ids = ["cam-1", "cam-2", "cam-3", "cam-4", "cam-5"];
  for (const id of ids) await h.registry.handleSignal(offer(id));
  ids.forEach((id, i) => h.pcs[i]!.ontrack?.({ track: `v-${id}`, streams: [] }));

  await h.registry.handleSignal({ type: "camera-stopped", from: "cam-3" });

  assert.equal(h.pcs[2]!.closed, true);
  for (const i of [0, 1, 3, 4]) assert.equal(h.pcs[i]!.closed, false, `pc ${i} must keep running`);
  assert.deepEqual(h.registry.peerIds().sort(), ["cam-1", "cam-2", "cam-4", "cam-5"]);
  assert.equal(h.streams["cam-3"], undefined);
  for (const id of ["cam-1", "cam-2", "cam-4", "cam-5"]) assert.ok(h.streams[id], `${id} stream kept`);
  assert.equal(h.runtime["cam-3"]?.stopped, true);
  for (const id of ["cam-1", "cam-2", "cam-4", "cam-5"]) {
    assert.notEqual(h.runtime[id]?.stopped, true);
  }
});

test("Stop then Start: a new offer replaces the stopped state with a fresh connection", async () => {
  const h = harness();
  await h.registry.handleSignal(offer("cam-1"));
  await h.registry.handleSignal({ type: "camera-stopped", from: "cam-1" });
  assert.equal(h.registry.peerIds().length, 0);

  await h.registry.handleSignal(offer("cam-1"));
  assert.equal(h.pcs.length, 2, "a new peer connection is created");
  assert.equal(h.pcs[1]!.closed, false);
  assert.equal(h.runtime["cam-1"]?.stopped, false);
  assert.equal(h.answers.filter((a) => a.peerId === "cam-1").length, 2);
});

test("a stop for a camera with no connection is harmless", async () => {
  const h = harness();
  await h.registry.handleSignal({ type: "camera-stopped", from: "cam-9" });
  assert.equal(h.runtime["cam-9"]?.stopped, true);
  assert.equal(h.registry.peerIds().length, 0);
});
