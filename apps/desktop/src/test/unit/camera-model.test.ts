import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ADAPT_COOLDOWN_MS,
  ADAPT_SAMPLE_WINDOW,
  STALL_AFTER_MS,
  buildTiles,
  computeStats,
  decideQualityChange,
  deriveTile,
  emptyRuntime,
  gridColumns,
  rateQuality,
  runtimeReducer,
  summarize,
  type CameraInfo,
  type CameraRuntime,
  type CameraStats,
  type RuntimeMap,
  type StatEntry,
} from "../../renderer/cameraModel";
import { buildConnectUrl, formatRemaining, groupCode, signalingView } from "../../renderer/pairingView";

function inbound(over: Partial<Record<string, unknown>> = {}): StatEntry[] {
  return [
    {
      type: "inbound-rtp",
      kind: "video",
      bytesReceived: 0,
      framesDecoded: 0,
      framesDropped: 0,
      packetsLost: 0,
      packetsReceived: 0,
      jitter: 0.004,
      frameWidth: 960,
      frameHeight: 540,
      ...over,
    },
    { type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.012 },
  ];
}

function stats(over: Partial<CameraStats> = {}): CameraStats {
  return {
    width: 960,
    height: 540,
    fps: 30,
    bitrateKbps: 1100,
    framesDecoded: 300,
    framesDropped: 0,
    dropRate: 0,
    lossRate: 0,
    jitterMs: 4,
    rttMs: 12,
    sampledAt: 10_000,
    ...over,
  };
}

const connected = (peerId: string, slot: number | null = null): CameraInfo => ({
  peerId,
  name: `Phone ${peerId}`,
  slot,
  connection: "connected",
  reservedUntil: null,
});

function liveRuntime(peerId: string, over: Partial<CameraRuntime> = {}): CameraRuntime {
  return {
    ...emptyRuntime(peerId),
    offerReceived: true,
    trackReceived: true,
    connectionState: "connected",
    iceState: "connected",
    stats: stats(),
    lastFrameAt: 10_000,
    ...over,
  };
}

// ----- stats ---------------------------------------------------------------

test("computeStats turns two cumulative samples into fps, bitrate and loss", () => {
  const first = computeStats(null, inbound({ bytesReceived: 1000, framesDecoded: 30, packetsReceived: 100 }), 1000);
  assert.ok(first);
  assert.equal(first.stats?.fps, 0, "the first sample has no window yet");

  const second = computeStats(
    first.snapshot,
    inbound({
      bytesReceived: 1000 + 137_500, // 1.1 Mbit in one second
      framesDecoded: 60,
      framesDropped: 1,
      packetsReceived: 190,
      packetsLost: 10,
    }),
    2000
  );
  assert.ok(second?.stats);
  assert.equal(second.stats.fps, 30);
  assert.equal(second.stats.bitrateKbps, 1100);
  assert.equal(second.stats.framesDecoded, 60);
  assert.equal(second.stats.width, 960);
  assert.ok(Math.abs(second.stats.lossRate - 0.1) < 1e-9);
  assert.ok(Math.abs(second.stats.dropRate - 1 / 31) < 1e-9);
  assert.equal(second.stats.jitterMs, 4);
  assert.equal(second.stats.rttMs, 12);
});

test("computeStats discards the window when counters go backwards (connection replaced)", () => {
  const before = computeStats(null, inbound({ bytesReceived: 9e6, framesDecoded: 900 }), 1000)!;
  const after = computeStats(before.snapshot, inbound({ bytesReceived: 100, framesDecoded: 3 }), 2000)!;
  assert.equal(after.stats?.fps, 0);
  assert.equal(after.stats?.bitrateKbps, 0);
  assert.equal(after.snapshot.framesDecoded, 3);
});

test("computeStats ignores non-video and remote entries and returns null without inbound video", () => {
  assert.equal(computeStats(null, [{ type: "inbound-rtp", kind: "audio" }], 1), null);
  assert.equal(computeStats(null, [{ type: "inbound-rtp", kind: "video", isRemote: true }], 1), null);
  assert.equal(computeStats(null, [], 1), null);
});

test("rateQuality grades fps, loss, drops and jitter", () => {
  assert.equal(rateQuality(null), "none");
  assert.equal(rateQuality(stats({ framesDecoded: 0 })), "none");
  assert.equal(rateQuality(stats()), "good");
  assert.equal(rateQuality(stats({ fps: 20 })), "fair");
  assert.equal(rateQuality(stats({ lossRate: 0.02 })), "fair");
  assert.equal(rateQuality(stats({ fps: 10 })), "poor");
  assert.equal(rateQuality(stats({ lossRate: 0.08 })), "poor");
  assert.equal(rateQuality(stats({ dropRate: 0.2 })), "poor");
  assert.equal(rateQuality(stats({ jitterMs: 80 })), "poor");
});

// ----- reducer: renderer state updates ------------------------------------

test("runtime updates touch only the addressed camera", () => {
  let state: RuntimeMap = {};
  state = runtimeReducer(state, { type: "ensure", peerId: "a" });
  state = runtimeReducer(state, { type: "ensure", peerId: "b" });
  const b = state["b"];

  state = runtimeReducer(state, { type: "patch", peerId: "a", patch: { iceState: "failed", error: "boom" } });
  assert.equal(state["a"]?.iceState, "failed");
  assert.equal(state["b"], b, "camera b must be the very same object");

  state = runtimeReducer(state, { type: "stats", peerId: "a", stats: stats({ sampledAt: 5 }) });
  assert.equal(state["b"], b);
});

test("lastFrameAt only moves when the decoded-frame counter advances", () => {
  let state: RuntimeMap = runtimeReducer({}, { type: "ensure", peerId: "a" });
  state = runtimeReducer(state, { type: "stats", peerId: "a", stats: stats({ framesDecoded: 0, sampledAt: 1000 }) });
  assert.equal(state["a"]?.lastFrameAt, null);

  state = runtimeReducer(state, { type: "stats", peerId: "a", stats: stats({ framesDecoded: 30, sampledAt: 2000 }) });
  assert.equal(state["a"]?.lastFrameAt, 2000);

  state = runtimeReducer(state, { type: "stats", peerId: "a", stats: stats({ framesDecoded: 30, sampledAt: 3000 }) });
  assert.equal(state["a"]?.lastFrameAt, 2000, "no new frames: the timestamp must not advance");
});

test("reset keeps the chosen profile; remove and clear drop state", () => {
  let state: RuntimeMap = runtimeReducer({}, { type: "patch", peerId: "a", patch: { profile: "eco", error: "x" } });
  state = runtimeReducer(state, { type: "reset", peerId: "a" });
  assert.equal(state["a"]?.profile, "eco");
  assert.equal(state["a"]?.error, null);
  state = runtimeReducer(state, { type: "remove", peerId: "a" });
  assert.equal(state["a"], undefined);
  assert.deepEqual(runtimeReducer({ a: emptyRuntime("a") }, { type: "clear" }), {});
});

// ----- tile states ---------------------------------------------------------

test("an empty slot is an empty tile with its slot label", () => {
  const tile = deriveTile(2, undefined, undefined, 0);
  assert.equal(tile.kind, "empty");
  assert.equal(tile.status, "empty");
  assert.equal(tile.label, "CAM 3");
});

test("tile states: waiting -> connecting -> live -> stalled", () => {
  const cam = connected("a", 1);
  const now = 20_000;

  const waiting = deriveTile(0, cam, undefined, now);
  assert.equal(waiting.status, "waiting");

  const connecting = deriveTile(0, cam, { ...emptyRuntime("a"), offerReceived: true }, now);
  assert.equal(connecting.status, "connecting");

  const live = deriveTile(0, cam, liveRuntime("a", { lastFrameAt: now - 500 }), now);
  assert.equal(live.status, "live");
  assert.equal(live.tone, "ok");
  assert.equal(live.resolution, "960×540");
  assert.equal(live.fps, 30);
  assert.equal(live.quality, "good");

  const stalled = deriveTile(0, cam, liveRuntime("a", { lastFrameAt: now - STALL_AFTER_MS - 1 }), now);
  assert.equal(stalled.status, "stalled");
  assert.equal(stalled.tone, "bad");
});

test("a weak signal stays live but is flagged", () => {
  const tile = deriveTile(
    0,
    connected("a", 1),
    liveRuntime("a", { stats: stats({ fps: 8 }), lastFrameAt: 19_900 }),
    20_000
  );
  assert.equal(tile.status, "live");
  assert.equal(tile.quality, "poor");
  assert.equal(tile.tone, "warn");
});

test("failed ICE or an error marks only that camera failed", () => {
  const iceFailed = deriveTile(0, connected("a", 1), liveRuntime("a", { iceState: "failed" }), 1);
  assert.equal(iceFailed.status, "failed");
  const errored = deriveTile(0, connected("b", 2), liveRuntime("b", { error: "SDP rejected" }), 1);
  assert.equal(errored.status, "failed");
  assert.equal(errored.detail, "SDP rejected");
  const healthy = deriveTile(0, connected("c", 3), liveRuntime("c", { lastFrameAt: 1 }), 1);
  assert.equal(healthy.status, "live");
});

test("a reconnecting camera keeps its tile and shows the remaining reservation", () => {
  const tile = deriveTile(
    1,
    { ...connected("a", 2), connection: "reconnecting", reservedUntil: 30_000 },
    liveRuntime("a"),
    20_500
  );
  assert.equal(tile.status, "reconnecting");
  assert.equal(tile.reconnectSecondsLeft, 10);
  assert.match(tile.statusLabel, /10s/);
  assert.equal(tile.label, "CAM 2");
});

test("buildTiles places cameras by slot, never duplicates, and keeps five slots", () => {
  const runtimes: RuntimeMap = { a: liveRuntime("a"), c: liveRuntime("c") };
  const tiles = buildTiles([connected("a", 1), connected("c", 3)], runtimes, 5, 10_500);
  assert.equal(tiles.length, 5);
  assert.deepEqual(
    tiles.map((t) => t.kind),
    ["camera", "empty", "camera", "empty", "empty"]
  );
  assert.deepEqual(
    tiles.map((t) => t.peerId),
    ["a", null, "c", null, null]
  );
});

test("reconnect does not create a duplicate tile: same peer id, same slot", () => {
  const cams: CameraInfo[] = [{ ...connected("a", 2), connection: "reconnecting", reservedUntil: 40_000 }];
  const before = buildTiles(cams, {}, 5, 1);
  const after = buildTiles([connected("a", 2)], { a: liveRuntime("a") }, 5, 10_500);
  assert.equal(before.filter((t) => t.kind === "camera").length, 1);
  assert.equal(after.filter((t) => t.kind === "camera").length, 1);
  assert.equal(before.findIndex((t) => t.peerId === "a"), after.findIndex((t) => t.peerId === "a"));
});

test("cameras without a usable slot still get a tile", () => {
  const tiles = buildTiles([connected("a", null), connected("b", 99)], {}, 3, 1);
  assert.deepEqual(
    tiles.map((t) => t.peerId),
    ["a", "b", null]
  );
});

test("gridColumns gives 3 columns for the five-camera layout", () => {
  assert.deepEqual([1, 2, 4, 5, 6, 9, 10].map(gridColumns), [1, 2, 2, 3, 3, 3, 4]);
});

// ----- summary -------------------------------------------------------------

test("summary reports counts, bitrate and warnings per state", () => {
  const now = 20_000;
  const live = deriveTile(0, connected("a", 1), liveRuntime("a", { lastFrameAt: now - 100 }), now);
  const stalled = deriveTile(1, connected("b", 2), liveRuntime("b", { lastFrameAt: 1 }), now);
  const empty = deriveTile(2, undefined, undefined, now);

  const ok = summarize([live, empty], 5, true);
  assert.equal(ok.level, "ok");
  assert.equal(ok.headline, "All systems normal");
  assert.equal(ok.liveCount, 1);
  assert.equal(ok.totalBitrateKbps, 1100);

  const bad = summarize([live, stalled], 5, true);
  assert.equal(bad.level, "bad");
  assert.ok(bad.warnings.some((w) => w.includes("CAM 2")));

  const offline = summarize([empty], 5, false);
  assert.equal(offline.headline, "Offline");
  assert.equal(offline.warnings[0], "Signaling server disconnected");

  assert.equal(summarize([empty], 5, true).headline, "Ready · waiting for cameras");
});

// ----- adaptive quality ----------------------------------------------------

const bad = (): CameraStats => stats({ fps: 8, dropRate: 0.2 });

test("adaptive quality needs a full window of bad samples before stepping down", () => {
  const base = { profile: "high" as const, lastChangeAt: null, nowMs: 100_000 };
  assert.equal(decideQualityChange({ ...base, samples: Array(ADAPT_SAMPLE_WINDOW - 1).fill(bad()) }), null);
  assert.equal(decideQualityChange({ ...base, samples: Array(ADAPT_SAMPLE_WINDOW).fill(bad()) }), "standard");
  const mixed = [...Array(ADAPT_SAMPLE_WINDOW - 1).fill(bad()), stats()];
  assert.equal(decideQualityChange({ ...base, samples: mixed }), null);
});

test("adaptive quality steps one level, respects the cooldown, and stops at eco", () => {
  const samples = Array(ADAPT_SAMPLE_WINDOW).fill(bad());
  assert.equal(decideQualityChange({ samples, profile: "standard", lastChangeAt: null, nowMs: 1 }), "eco");
  assert.equal(decideQualityChange({ samples, profile: "eco", lastChangeAt: null, nowMs: 1 }), null);
  assert.equal(
    decideQualityChange({ samples, profile: "high", lastChangeAt: 100_000, nowMs: 100_000 + ADAPT_COOLDOWN_MS - 1 }),
    null
  );
  assert.equal(
    decideQualityChange({ samples, profile: "high", lastChangeAt: 100_000, nowMs: 100_000 + ADAPT_COOLDOWN_MS }),
    "standard"
  );
});

// ----- pairing view helpers ------------------------------------------------

test("connect URL carries ?code= for phone auto-fill", () => {
  assert.equal(buildConnectUrl("https://192.168.1.20:8443", "123456"), "https://192.168.1.20:8443/?code=123456");
  assert.equal(buildConnectUrl("http://10.0.0.5:8080/", "000111"), "http://10.0.0.5:8080/?code=000111");
  assert.equal(buildConnectUrl("http://10.0.0.5:8080", null), "http://10.0.0.5:8080/");
  assert.equal(buildConnectUrl(null, "123456"), null);
});

test("pairing display helpers", () => {
  assert.equal(groupCode("123456"), "123 456");
  assert.equal(formatRemaining(61_000), "1:01");
  assert.equal(formatRemaining(-5), "0:00");
  assert.equal(signalingView("waiting").connected, true);
  assert.equal(signalingView("paired").tone, "ok");
  assert.equal(signalingView("registering").connected, false);
  assert.equal(signalingView("error").tone, "bad");
  assert.equal(signalingView(null).label, "Signaling offline");
});

// ----- build configuration guard -------------------------------------------

import { readFileSync } from "node:fs";

test("REGRESSION: the Electron main bundle must include @iodev/shared (not require it at runtime)", () => {
  // @iodev/shared is TypeScript source; if electron-vite leaves it external the
  // packaged app crashes on launch with ERR_MODULE_NOT_FOUND.
  const config = readFileSync(new URL("../../../electron.vite.config.ts", import.meta.url), "utf8");
  assert.match(config, /externalizeDeps:\s*\{\s*exclude:\s*\[[^\]]*"@iodev\/shared"/);
});

test("a stopped camera is distinct from reconnecting, failed and stalled", () => {
  const now = 50_000;
  const live = connected("a", 1);
  const stopped = deriveTile(0, live, liveRuntime("a", { stopped: true, lastFrameAt: now - 60_000 }), now);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.statusLabel, "Camera stopped");
  assert.equal(stopped.tone, "idle");

  // Same stale frames without the stop flag is a stall (a real fault).
  const stalled = deriveTile(0, live, liveRuntime("a", { lastFrameAt: now - 60_000 }), now);
  assert.equal(stalled.status, "stalled");

  // A stopped runtime never reads as a failure, even with leftover errors.
  const withError = deriveTile(0, live, { ...emptyRuntime("a"), stopped: true, error: "x" }, now);
  assert.equal(withError.status, "stopped");

  // A dropped phone is "reconnecting" regardless of the stop flag.
  const dropped = deriveTile(
    0,
    { ...live, connection: "reconnecting", reservedUntil: now + 9000 },
    liveRuntime("a", { stopped: true }),
    now
  );
  assert.equal(dropped.status, "reconnecting");

  // The stop flag is cleared by a reset (new connection).
  const map = runtimeReducer({ a: { ...emptyRuntime("a"), stopped: true } }, { type: "reset", peerId: "a" });
  assert.equal(map["a"]?.stopped, false);
});
