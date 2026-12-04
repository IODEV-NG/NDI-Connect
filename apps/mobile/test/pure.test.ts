import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INSECURE_CONTEXT_ERROR,
  cameraAvailable,
  describeCameraError,
} from "../src/lib/camera-errors";
import {
  STALL_SAMPLES,
  computeSenderStats,
  describeTransmission,
  qualityWord,
  type SenderStats,
  type StatEntry,
} from "../src/lib/sender-stats";
import { deriveScreen, parseCodeFromSearch } from "../src/lib/screens";
import {
  BACKOFF_MAX_MS,
  CONNECT_TIMEOUT_MS,
  MAX_RECOVERY_ATTEMPTS,
  decideRecovery,
  recoveryDelay,
} from "../src/lib/sender-recovery";
import { createBrowserSessionStore, createMemorySessionStore } from "../src/lib/session-store";
import { deriveIceConfigUrl, deriveSignalingUrl } from "../src/lib/signaling-url";
import type { LinkState } from "../src/lib/camera-link";

// ----- signaling URLs -------------------------------------------------------

test("signaling URL follows the page protocol: ws/8787 for http, wss/8788 for https", () => {
  assert.equal(deriveSignalingUrl({ protocol: "http:", hostname: "192.168.1.20" }), "ws://192.168.1.20:8787/signaling");
  assert.equal(deriveSignalingUrl({ protocol: "https:", hostname: "192.168.1.20" }), "wss://192.168.1.20:8788/signaling");
  assert.equal(deriveSignalingUrl({ protocol: "http:", hostname: "localhost" }), "ws://localhost:8787/signaling");
  assert.equal(deriveSignalingUrl({ protocol: "https:", hostname: "x" }, "wss://custom/s"), "wss://custom/s");
  assert.equal(deriveSignalingUrl(null), "ws://127.0.0.1:8787/signaling");
});

test("ICE config URL follows the page protocol", () => {
  assert.equal(deriveIceConfigUrl({ protocol: "http:", hostname: "h" }), "http://h:8080/ice-config");
  assert.equal(deriveIceConfigUrl({ protocol: "https:", hostname: "h" }), "https://h:8443/ice-config");
});

// ----- session store --------------------------------------------------------

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

const SAVED = { peerId: "cam-1", sessionId: "s-1", resumeToken: "tok", desktopPeerId: "d", name: "Cam" };

test("session store round-trips, rejects malformed data, and survives broken storage", () => {
  const storage = fakeStorage();
  const store = createBrowserSessionStore(storage);
  assert.equal(store.load(), null);
  store.save(SAVED);
  assert.deepEqual(store.load(), SAVED);
  store.clear();
  assert.equal(store.load(), null);

  storage.setItem("iodev.camera-session", "{not json");
  assert.equal(store.load(), null);
  storage.setItem("iodev.camera-session", JSON.stringify({ peerId: 1 }));
  assert.equal(store.load(), null);

  const broken = createBrowserSessionStore({
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  } as unknown as Storage);
  assert.equal(broken.load(), null);
  assert.doesNotThrow(() => broken.save(SAVED));
  assert.doesNotThrow(() => broken.clear());

  assert.deepEqual(createMemorySessionStore(SAVED).load(), SAVED);
});

// ----- camera errors --------------------------------------------------------

test("camera permission and hardware errors are explained in plain words", () => {
  const denied = describeCameraError({ name: "NotAllowedError" });
  assert.equal(denied.kind, "permission-denied");
  assert.match(denied.message, /Allow camera access/);
  assert.equal(describeCameraError({ name: "NotFoundError" }).kind, "no-camera");
  assert.equal(describeCameraError({ name: "NotReadableError" }).kind, "in-use");
  assert.equal(describeCameraError({ name: "OverconstrainedError" }).kind, "constraints");
  assert.equal(describeCameraError(new Error("boom")).message, "boom");
  assert.equal(INSECURE_CONTEXT_ERROR.retryable, false);
  assert.match(INSECURE_CONTEXT_ERROR.message, /https/);
});

test("camera availability needs media devices and a secure context", () => {
  assert.equal(cameraAvailable({ hasMediaDevices: true, isSecureContext: true }), true);
  assert.equal(cameraAvailable({ hasMediaDevices: false, isSecureContext: true }), false);
  assert.equal(cameraAvailable({ hasMediaDevices: true, isSecureContext: false }), false);
});

// ----- screens --------------------------------------------------------------

const paired: LinkState = { phase: "paired", slot: 2, cameraCount: 2, maxCameras: 5, desktopName: "D", resumed: false };

test("each link phase maps to exactly the right phone screen", () => {
  const screen = (link: LinkState, hasCameraStream = true, wantTransmit = false) =>
    deriveScreen({ link, hasCameraStream, wantTransmit });
  assert.equal(screen({ phase: "idle" }), "pairing");
  assert.equal(screen({ phase: "connecting" }), "pairing");
  assert.equal(screen(paired, false), "waiting");
  assert.equal(screen(paired, true, false), "preview");
  assert.equal(screen(paired, true, true), "transmitting");
  assert.equal(screen({ phase: "reconnecting", attempt: 1, sinceMs: 0, deadlineMs: 1 }), "reconnecting");
  assert.equal(screen({ phase: "ended", reason: "user", message: "" }), "disconnected");
});

test("?code= parsing accepts only a 6-digit code", () => {
  assert.equal(parseCodeFromSearch("?code=482913"), "482913");
  assert.equal(parseCodeFromSearch("code=482913"), "482913");
  assert.equal(parseCodeFromSearch("?code=48291"), null);
  assert.equal(parseCodeFromSearch("?code=abcdef"), null);
  assert.equal(parseCodeFromSearch("?other=1"), null);
  assert.equal(parseCodeFromSearch(""), null);
});

// ----- sender stats and the "am I transmitting" verdict ---------------------

function outbound(over: Record<string, unknown> = {}): StatEntry[] {
  return [
    { type: "outbound-rtp", kind: "video", bytesSent: 0, framesEncoded: 0, frameWidth: 960, frameHeight: 540, ...over },
    { type: "remote-inbound-rtp", roundTripTime: 0.02 },
  ];
}

test("sender stats compute bitrate, fps and detect real transmission", () => {
  const first = computeSenderStats(null, outbound({ bytesSent: 5000, framesEncoded: 30 }), 1000)!;
  assert.equal(first.stats.active, false, "no window yet");
  const second = computeSenderStats(first.snapshot, outbound({ bytesSent: 5000 + 150_000, framesEncoded: 60 }), 2000)!;
  assert.equal(second.stats.bitrateKbps, 1200);
  assert.equal(second.stats.fps, 30);
  assert.equal(second.stats.active, true);
  assert.equal(second.stats.remoteConfirmed, true);
  assert.equal(second.stats.rttMs, 20);

  const idle = computeSenderStats(second.snapshot, outbound({ bytesSent: second.stats.bytesSent, framesEncoded: 60 }), 3000)!;
  assert.equal(idle.stats.active, false, "bytes did not advance");
  assert.equal(computeSenderStats(null, [{ type: "inbound-rtp" }], 1), null);
});

const stat = (over: Partial<SenderStats> = {}): SenderStats => ({
  at: 1, bytesSent: 1e6, framesEncoded: 900, bitrateKbps: 1100, fps: 30, width: 960, height: 540,
  limitation: "none", rttMs: 20, remoteConfirmed: true, active: true, ...over,
});

test("transmission verdict is plain language for connecting, live, stalled and failed", () => {
  const view = (over: Partial<Parameters<typeof describeTransmission>[0]>) =>
    describeTransmission({ connectionState: "connected", iceState: "connected", stats: stat(), inactiveSamples: 0, ...over });

  assert.equal(view({ connectionState: "connecting", stats: null }).level, "connecting");
  assert.equal(view({ stats: stat({ bytesSent: 0 }) }).level, "connecting");

  const live = view({});
  assert.equal(live.level, "live");
  assert.match(live.headline, /LIVE — desktop is receiving/);
  assert.equal(live.detail, "960×540 · 30 fps · 1.1 Mbps");
  assert.equal(live.quality, "Good");

  assert.match(view({ stats: stat({ remoteConfirmed: false }) }).headline, /sending to the desktop/);

  const stalled = view({ inactiveSamples: STALL_SAMPLES });
  assert.equal(stalled.level, "stalled");
  assert.match(stalled.headline, /NOT SENDING/);

  const failed = view({ connectionState: "failed" });
  assert.equal(failed.level, "failed");
  assert.match(failed.headline, /NOT SENDING/);
  assert.equal(view({ iceState: "failed" }).level, "failed");
});

test("quality words reflect limitation, frame rate and latency", () => {
  assert.equal(qualityWord(stat()), "Good");
  assert.equal(qualityWord(stat({ fps: 20 })), "Fair");
  assert.equal(qualityWord(stat({ rttMs: 300 })), "Fair");
  assert.equal(qualityWord(stat({ fps: 10 })), "Weak");
  assert.equal(qualityWord(stat({ limitation: "bandwidth" })), "Weak");
  assert.equal(qualityWord(stat({ limitation: "cpu" })), "Weak");
});

// ----- automatic recovery of a failed video connection ----------------------

test("recovery waits while healthy or still within the connect timeout", () => {
  const base = { iceState: "checking", attempts: 0 };
  assert.deepEqual(decideRecovery({ ...base, connectionState: "connected", sinceStartMs: 60_000 }), { action: "wait" });
  assert.deepEqual(decideRecovery({ ...base, connectionState: "connecting", sinceStartMs: CONNECT_TIMEOUT_MS - 1 }), { action: "wait" });
  assert.deepEqual(decideRecovery({ ...base, connectionState: null, sinceStartMs: 0 }), { action: "wait" });
});

test("a connection that never comes up, or fails, is restarted with backoff", () => {
  const timeout = decideRecovery({ connectionState: "connecting", iceState: "checking", sinceStartMs: CONNECT_TIMEOUT_MS, attempts: 0 });
  assert.deepEqual(timeout, { action: "restart", reason: "timeout", delayMs: 1000, attempt: 1 });

  const failed = decideRecovery({ connectionState: "failed", iceState: "disconnected", sinceStartMs: 500, attempts: 2 });
  assert.deepEqual(failed, { action: "restart", reason: "failed", delayMs: 4000, attempt: 3 });
  assert.equal(decideRecovery({ connectionState: "connecting", iceState: "failed", sinceStartMs: 10, attempts: 0 }).action, "restart");
});

test("recovery backs off, caps the delay, and gives up after the maximum attempts", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(recoveryDelay), [1000, 2000, 4000, 8000, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
  const stuck = { connectionState: "failed", iceState: "failed", sinceStartMs: 99_999 };
  assert.equal(decideRecovery({ ...stuck, attempts: MAX_RECOVERY_ATTEMPTS - 1 }).action, "restart");
  assert.deepEqual(decideRecovery({ ...stuck, attempts: MAX_RECOVERY_ATTEMPTS }), { action: "give-up" });
});
