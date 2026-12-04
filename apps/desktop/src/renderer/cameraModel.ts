/**
 * Pure camera model for the multiview: WebRTC stats math, quality rating, tile
 * state derivation and the adaptive-quality rule. No DOM, React or Electron
 * imports, so every rule here is unit-tested under plain Node.
 */
import type { VideoProfileName } from "@iodev/shared";

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

/** One entry of an RTCStatsReport, flattened (what `report.forEach` yields). */
export type StatEntry = Record<string, unknown> & { type: string };

export interface CameraStats {
  width: number;
  height: number;
  /** Frames decoded per second over the last sample window. */
  fps: number;
  /** Received video bitrate over the last sample window, in kbit/s. */
  bitrateKbps: number;
  /** Cumulative decoded frames; this only ever increases for a live camera. */
  framesDecoded: number;
  framesDropped: number;
  /** Frames dropped / (decoded + dropped) over the last window, 0..1. */
  dropRate: number;
  /** Packets lost / (lost + received) over the last window, 0..1. */
  lossRate: number;
  jitterMs: number;
  rttMs: number | null;
  sampledAt: number;
}

/** Cumulative counters kept between two samples. */
export interface StatsSnapshot {
  at: number;
  bytesReceived: number;
  framesDecoded: number;
  framesDropped: number;
  packetsLost: number;
  packetsReceived: number;
}

function num(entry: StatEntry, key: string): number {
  const value = entry[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Turns one stats report into per-window rates. `previous` is the snapshot
 * returned by the last call (null on the first sample). A counter that goes
 * backwards means the connection was replaced, so the window is discarded.
 */
export function computeStats(
  previous: StatsSnapshot | null,
  entries: readonly StatEntry[],
  at: number
): { stats: CameraStats | null; snapshot: StatsSnapshot } | null {
  const inbound = entries.find(
    (entry) =>
      entry.type === "inbound-rtp" &&
      (entry.kind === "video" || entry.mediaType === "video") &&
      entry.isRemote !== true
  );
  if (!inbound) return null;

  const snapshot: StatsSnapshot = {
    at,
    bytesReceived: num(inbound, "bytesReceived"),
    framesDecoded: num(inbound, "framesDecoded"),
    framesDropped: num(inbound, "framesDropped"),
    packetsLost: Math.max(0, num(inbound, "packetsLost")),
    packetsReceived: num(inbound, "packetsReceived"),
  };

  const pair = entries.find(
    (entry) =>
      entry.type === "candidate-pair" && (entry.state === "succeeded" || entry.nominated === true)
  );
  const rtt = pair && typeof pair.currentRoundTripTime === "number" ? pair.currentRoundTripTime * 1000 : null;

  const reset =
    previous === null ||
    snapshot.bytesReceived < previous.bytesReceived ||
    snapshot.framesDecoded < previous.framesDecoded ||
    at <= previous.at;

  if (reset) {
    return {
      snapshot,
      stats: {
        width: num(inbound, "frameWidth"),
        height: num(inbound, "frameHeight"),
        fps: 0,
        bitrateKbps: 0,
        framesDecoded: snapshot.framesDecoded,
        framesDropped: snapshot.framesDropped,
        dropRate: 0,
        lossRate: 0,
        jitterMs: num(inbound, "jitter") * 1000,
        rttMs: rtt,
        sampledAt: at,
      },
    };
  }

  const seconds = (at - previous.at) / 1000;
  const decoded = snapshot.framesDecoded - previous.framesDecoded;
  const dropped = Math.max(0, snapshot.framesDropped - previous.framesDropped);
  const lost = Math.max(0, snapshot.packetsLost - previous.packetsLost);
  const received = Math.max(0, snapshot.packetsReceived - previous.packetsReceived);

  return {
    snapshot,
    stats: {
      width: num(inbound, "frameWidth"),
      height: num(inbound, "frameHeight"),
      fps: decoded / seconds,
      bitrateKbps: ((snapshot.bytesReceived - previous.bytesReceived) * 8) / seconds / 1000,
      framesDecoded: snapshot.framesDecoded,
      framesDropped: snapshot.framesDropped,
      dropRate: decoded + dropped > 0 ? dropped / (decoded + dropped) : 0,
      lossRate: lost + received > 0 ? lost / (lost + received) : 0,
      jitterMs: num(inbound, "jitter") * 1000,
      rttMs: rtt,
      sampledAt: at,
    },
  };
}

// ---------------------------------------------------------------------------
// Quality rating
// ---------------------------------------------------------------------------

export type SignalQuality = "none" | "good" | "fair" | "poor";

/** Rates a camera from its latest stats window. `none` means no usable data. */
export function rateQuality(stats: CameraStats | null): SignalQuality {
  if (!stats || stats.framesDecoded === 0) return "none";
  if (stats.fps < 15 || stats.lossRate >= 0.05 || stats.dropRate >= 0.1 || stats.jitterMs >= 60) {
    return "poor";
  }
  if (stats.fps < 24 || stats.lossRate >= 0.01 || stats.dropRate >= 0.02 || stats.jitterMs >= 30) {
    return "fair";
  }
  return "good";
}

// ---------------------------------------------------------------------------
// Runtime state per camera
// ---------------------------------------------------------------------------

export interface CameraRuntime {
  peerId: string;
  connectionState: string | null;
  iceState: string | null;
  signalingState: string | null;
  offerReceived: boolean;
  trackReceived: boolean;
  error: string | null;
  stats: CameraStats | null;
  /** Epoch ms of the last sample in which `framesDecoded` advanced. */
  lastFrameAt: number | null;
  /** Epoch ms the connection was created (for time-to-first-frame diagnostics). */
  connectedSince: number | null;
  /** Video profile the desktop last asked this camera for. */
  profile: VideoProfileName;
  /** Remote ICE candidates handed to this camera's peer connection, and failures. */
  iceApplied: number;
  iceRejected: number;
  /** Local candidates delivered to the phone through signaling, and refusals. */
  iceSent: number;
  iceSendFailed: number;
  lastIceError: string | null;
  /** The operator stopped transmitting on the phone (it is still paired). */
  stopped: boolean;
}

export function emptyRuntime(peerId: string, profile: VideoProfileName = "standard"): CameraRuntime {
  return {
    peerId,
    connectionState: null,
    iceState: null,
    signalingState: null,
    offerReceived: false,
    trackReceived: false,
    error: null,
    stats: null,
    lastFrameAt: null,
    connectedSince: null,
    profile,
    iceApplied: 0,
    iceRejected: 0,
    iceSent: 0,
    iceSendFailed: 0,
    lastIceError: null,
    stopped: false,
  };
}

export type RuntimeMap = Readonly<Record<string, CameraRuntime>>;

export type RuntimeAction =
  | { type: "ensure"; peerId: string }
  | { type: "patch"; peerId: string; patch: Partial<Omit<CameraRuntime, "peerId">> }
  | { type: "stats"; peerId: string; stats: CameraStats }
  | { type: "reset"; peerId: string }
  | { type: "remove"; peerId: string }
  | { type: "clear" };

/** Each action touches exactly one camera: that is the isolation guarantee. */
export function runtimeReducer(state: RuntimeMap, action: RuntimeAction): RuntimeMap {
  switch (action.type) {
    case "ensure": {
      if (state[action.peerId]) return state;
      return { ...state, [action.peerId]: emptyRuntime(action.peerId) };
    }
    case "patch": {
      const current = state[action.peerId] ?? emptyRuntime(action.peerId);
      return { ...state, [action.peerId]: { ...current, ...action.patch } };
    }
    case "stats": {
      const current = state[action.peerId] ?? emptyRuntime(action.peerId);
      const advanced =
        current.stats === null
          ? action.stats.framesDecoded > 0
          : action.stats.framesDecoded > current.stats.framesDecoded;
      return {
        ...state,
        [action.peerId]: {
          ...current,
          stats: action.stats,
          lastFrameAt: advanced ? action.stats.sampledAt : current.lastFrameAt,
        },
      };
    }
    case "reset": {
      const current = state[action.peerId];
      if (!current) return state;
      // Keep the chosen profile; drop everything about the old connection.
      return { ...state, [action.peerId]: emptyRuntime(action.peerId, current.profile) };
    }
    case "remove": {
      if (!state[action.peerId]) return state;
      const next = { ...state };
      delete next[action.peerId];
      return next;
    }
    case "clear":
      return {};
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Tile view model
// ---------------------------------------------------------------------------

export type TileKind = "empty" | "camera";

export type TileStatus =
  | "empty"
  | "waiting"
  | "connecting"
  | "live"
  | "stalled"
  | "reconnecting"
  | "stopped"
  | "failed";

export type Tone = "idle" | "ok" | "warn" | "bad";

/** What the server told us about a camera (a subset of DesktopCamera). */
export interface CameraInfo {
  peerId: string;
  name: string | null;
  slot: number | null;
  connection: "connected" | "reconnecting";
  reservedUntil: number | null;
}

export interface TileModel {
  /** Zero-based position in the grid. */
  index: number;
  kind: TileKind;
  label: string;
  peerId: string | null;
  name: string | null;
  status: TileStatus;
  statusLabel: string;
  tone: Tone;
  quality: SignalQuality;
  resolution: string | null;
  fps: number | null;
  bitrateKbps: number | null;
  detail: string | null;
  profile: VideoProfileName | null;
  reconnectSecondsLeft: number | null;
}

/** A live camera whose decoded-frame counter has not moved for this long is stalled. */
export const STALL_AFTER_MS = 3000;

export function slotLabel(slot: number): string {
  return `CAM ${slot}`;
}

function emptyTile(index: number): TileModel {
  return {
    index,
    kind: "empty",
    label: slotLabel(index + 1),
    peerId: null,
    name: null,
    status: "empty",
    statusLabel: "Slot free",
    tone: "idle",
    quality: "none",
    resolution: null,
    fps: null,
    bitrateKbps: null,
    detail: null,
    profile: null,
    reconnectSecondsLeft: null,
  };
}

export function deriveTile(
  index: number,
  camera: CameraInfo | undefined,
  runtime: CameraRuntime | undefined,
  nowMs: number
): TileModel {
  if (!camera) return emptyTile(index);

  const base: TileModel = {
    ...emptyTile(index),
    kind: "camera",
    label: slotLabel(camera.slot ?? index + 1),
    peerId: camera.peerId,
    name: camera.name,
    profile: runtime?.profile ?? "standard",
  };

  if (camera.connection === "reconnecting") {
    const left =
      camera.reservedUntil !== null ? Math.max(0, Math.ceil((camera.reservedUntil - nowMs) / 1000)) : null;
    return {
      ...base,
      status: "reconnecting",
      statusLabel: left !== null ? `Reconnecting · slot held ${left}s` : "Reconnecting",
      tone: "warn",
      reconnectSecondsLeft: left,
    };
  }

  const stats = runtime?.stats ?? null;
  const quality = rateQuality(stats);
  const withStats: TileModel = {
    ...base,
    quality,
    resolution: stats && stats.width > 0 ? `${stats.width}×${stats.height}` : null,
    fps: stats ? Math.round(stats.fps) : null,
    bitrateKbps: stats ? Math.round(stats.bitrateKbps) : null,
  };

  // A deliberate Stop is not a fault: the phone is paired and idle. It is
  // checked before "failed"/"stalled" so a stopped camera never looks broken.
  if (runtime?.stopped) {
    return {
      ...withStats,
      status: "stopped",
      statusLabel: "Camera stopped",
      tone: "idle",
      detail: "Transmitting was stopped on the phone. It will resume when started again.",
    };
  }

  const failed =
    runtime?.connectionState === "failed" ||
    runtime?.iceState === "failed" ||
    (runtime?.error ?? null) !== null;
  if (failed) {
    return {
      ...withStats,
      status: "failed",
      statusLabel: "Connection failed",
      tone: "bad",
      detail: runtime?.error ?? "ICE connection failed",
    };
  }

  if (!runtime || !runtime.offerReceived) {
    return {
      ...withStats,
      status: "waiting",
      statusLabel: "Connected · waiting for video",
      tone: "idle",
      detail: "The phone has not started transmitting yet.",
    };
  }

  const hasFrames = runtime.lastFrameAt !== null;
  if (!hasFrames) {
    return {
      ...withStats,
      status: "connecting",
      statusLabel: "Connecting video…",
      tone: "warn",
    };
  }

  if (nowMs - (runtime.lastFrameAt ?? 0) > STALL_AFTER_MS) {
    return {
      ...withStats,
      status: "stalled",
      statusLabel: "No video frames",
      tone: "bad",
      detail: "Frames stopped arriving.",
    };
  }

  return {
    ...withStats,
    status: "live",
    statusLabel: quality === "poor" ? "Live · weak signal" : "Live",
    tone: quality === "poor" ? "warn" : "ok",
  };
}

/** One tile per slot: `maxCameras` tiles, cameras placed by slot, then by order. */
export function buildTiles(
  cameras: readonly CameraInfo[],
  runtimes: RuntimeMap,
  maxCameras: number,
  nowMs: number
): TileModel[] {
  const placed = new Map<number, CameraInfo>();
  const overflow: CameraInfo[] = [];

  for (const camera of cameras) {
    const index = camera.slot !== null ? camera.slot - 1 : -1;
    if (index >= 0 && index < maxCameras && !placed.has(index)) {
      placed.set(index, camera);
    } else {
      overflow.push(camera);
    }
  }
  // Cameras without a usable slot fill any free positions rather than vanish.
  for (const camera of overflow) {
    for (let i = 0; i < maxCameras; i += 1) {
      if (!placed.has(i)) {
        placed.set(i, camera);
        break;
      }
    }
  }

  const tiles: TileModel[] = [];
  for (let i = 0; i < maxCameras; i += 1) {
    const camera = placed.get(i);
    tiles.push(deriveTile(i, camera, camera ? runtimes[camera.peerId] : undefined, nowMs));
  }
  return tiles;
}

/** Grid column count for `slots` tiles (5 slots -> 3 columns, 3 + 2). */
export function gridColumns(slots: number): number {
  if (slots <= 1) return 1;
  if (slots <= 4) return 2;
  if (slots <= 9) return 3;
  return 4;
}

// ---------------------------------------------------------------------------
// Top-bar / status-bar summaries
// ---------------------------------------------------------------------------

export interface SystemSummary {
  liveCount: number;
  cameraCount: number;
  maxCameras: number;
  totalBitrateKbps: number;
  warnings: string[];
  level: Tone;
  headline: string;
}

export function summarize(
  tiles: readonly TileModel[],
  maxCameras: number,
  signalingConnected: boolean,
  extraWarnings: readonly string[] = []
): SystemSummary {
  const cameras = tiles.filter((tile) => tile.kind === "camera");
  const warnings: string[] = [...extraWarnings];

  if (!signalingConnected) warnings.unshift("Signaling server disconnected");
  for (const tile of cameras) {
    if (tile.status === "stalled") warnings.push(`${tile.label} has stopped sending frames`);
    if (tile.status === "failed") warnings.push(`${tile.label} connection failed`);
    if (tile.status === "reconnecting") warnings.push(`${tile.label} is reconnecting`);
    if (tile.status === "live" && tile.quality === "poor") warnings.push(`${tile.label} has a weak signal`);
  }

  const liveCount = cameras.filter((tile) => tile.status === "live").length;
  const bad = !signalingConnected || cameras.some((tile) => tile.tone === "bad");
  const warn = warnings.length > 0;
  const level: Tone = bad ? "bad" : warn ? "warn" : cameras.length > 0 ? "ok" : "idle";

  let headline: string;
  if (!signalingConnected) headline = "Offline";
  else if (cameras.length === 0) headline = "Ready · waiting for cameras";
  else if (bad) headline = "Attention needed";
  else if (warn) headline = "Running with warnings";
  else headline = "All systems normal";

  return {
    liveCount,
    cameraCount: cameras.length,
    maxCameras,
    totalBitrateKbps: cameras.reduce((sum, tile) => sum + (tile.bitrateKbps ?? 0), 0),
    warnings,
    level,
    headline,
  };
}

// ---------------------------------------------------------------------------
// Adaptive quality
// ---------------------------------------------------------------------------

const PROFILE_ORDER: readonly VideoProfileName[] = ["high", "standard", "eco"];

export const ADAPT_SAMPLE_WINDOW = 5;
export const ADAPT_COOLDOWN_MS = 20_000;

export interface AdaptHistory {
  /** The most recent samples, oldest first. */
  samples: readonly CameraStats[];
  profile: VideoProfileName;
  /** When the last change was requested for this camera (epoch ms), if ever. */
  lastChangeAt: number | null;
  nowMs: number;
}

/**
 * Conservative downgrade rule. Only steps quality down, one level at a time,
 * and only after a full window of consistently bad samples plus a cooldown, so
 * a brief Wi-Fi hiccup never makes a picture permanently worse. Returns the
 * profile to request, or null to leave things alone.
 */
export function decideQualityChange(history: AdaptHistory): VideoProfileName | null {
  const { samples, profile, lastChangeAt, nowMs } = history;
  if (samples.length < ADAPT_SAMPLE_WINDOW) return null;
  if (lastChangeAt !== null && nowMs - lastChangeAt < ADAPT_COOLDOWN_MS) return null;

  const recent = samples.slice(-ADAPT_SAMPLE_WINDOW);
  const allBad = recent.every(
    (sample) => sample.framesDecoded > 0 && (rateQuality(sample) === "poor" || sample.dropRate >= 0.1)
  );
  if (!allBad) return null;

  const at = PROFILE_ORDER.indexOf(profile);
  return at >= 0 && at < PROFILE_ORDER.length - 1 ? (PROFILE_ORDER[at + 1] ?? null) : null;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatBitrate(kbps: number | null): string {
  if (kbps === null) return "—";
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

export function formatFps(fps: number | null): string {
  return fps === null ? "—" : `${fps} fps`;
}

export function shortId(peerId: string): string {
  return peerId.length > 14 ? `${peerId.slice(0, 6)}…${peerId.slice(-5)}` : peerId;
}
