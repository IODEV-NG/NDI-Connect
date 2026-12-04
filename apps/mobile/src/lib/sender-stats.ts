/**
 * Sender-side WebRTC stats and the plain-language "am I really transmitting"
 * verdict. The phone cannot see the desktop's decoder, but it can see bytes
 * leaving the radio and, via RTCP receiver reports (`remote-inbound-rtp`),
 * whether the desktop is actually answering.
 */
export type StatEntry = Record<string, unknown> & { type: string };

export type Limitation = "none" | "bandwidth" | "cpu" | "other";

export interface SenderStats {
  at: number;
  bytesSent: number;
  framesEncoded: number;
  bitrateKbps: number;
  fps: number;
  width: number;
  height: number;
  limitation: Limitation;
  rttMs: number | null;
  /** The desktop's receiver reports are arriving: it really is receiving. */
  remoteConfirmed: boolean;
  /** Bytes advanced during the last window. */
  active: boolean;
}

export interface SenderSnapshot {
  at: number;
  bytesSent: number;
  framesEncoded: number;
}

function num(entry: StatEntry, key: string): number {
  const value = entry[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function computeSenderStats(
  previous: SenderSnapshot | null,
  entries: readonly StatEntry[],
  at: number
): { stats: SenderStats; snapshot: SenderSnapshot } | null {
  const outbound = entries.find(
    (entry) => entry.type === "outbound-rtp" && (entry.kind === "video" || entry.mediaType === "video")
  );
  if (!outbound) return null;

  const snapshot: SenderSnapshot = {
    at,
    bytesSent: num(outbound, "bytesSent"),
    framesEncoded: num(outbound, "framesEncoded"),
  };

  const remote = entries.find((entry) => entry.type === "remote-inbound-rtp");
  const pair = entries.find((entry) => entry.type === "candidate-pair" && entry.state === "succeeded");
  const rttSeconds =
    remote && typeof remote.roundTripTime === "number"
      ? remote.roundTripTime
      : pair && typeof pair.currentRoundTripTime === "number"
        ? pair.currentRoundTripTime
        : null;

  const reason = outbound.qualityLimitationReason;
  const limitation: Limitation =
    reason === "bandwidth" ? "bandwidth" : reason === "cpu" ? "cpu" : reason === "other" ? "other" : "none";

  const valid = previous !== null && at > previous.at && snapshot.bytesSent >= previous.bytesSent;
  const seconds = valid ? (at - previous.at) / 1000 : 0;
  const bitrateKbps = valid ? ((snapshot.bytesSent - previous.bytesSent) * 8) / seconds / 1000 : 0;
  const fps = valid
    ? (snapshot.framesEncoded - previous.framesEncoded) / seconds
    : num(outbound, "framesPerSecond");

  return {
    snapshot,
    stats: {
      at,
      bytesSent: snapshot.bytesSent,
      framesEncoded: snapshot.framesEncoded,
      bitrateKbps,
      fps,
      width: num(outbound, "frameWidth"),
      height: num(outbound, "frameHeight"),
      limitation,
      rttMs: rttSeconds === null ? null : rttSeconds * 1000,
      remoteConfirmed: remote !== undefined,
      active: valid && snapshot.bytesSent > previous.bytesSent,
    },
  };
}

export type TransmissionLevel = "connecting" | "live" | "stalled" | "failed";
export type QualityWord = "Good" | "Fair" | "Weak";

export interface TransmissionView {
  level: TransmissionLevel;
  headline: string;
  detail: string;
  quality: QualityWord | null;
}

/** Consecutive inactive samples before "stalled". */
export const STALL_SAMPLES = 3;

export function qualityWord(stats: SenderStats): QualityWord {
  if (stats.limitation === "bandwidth" || stats.limitation === "cpu" || stats.fps < 15) return "Weak";
  if (stats.fps < 24 || (stats.rttMs !== null && stats.rttMs > 150)) return "Fair";
  return "Good";
}

export function formatResolution(stats: SenderStats | null): string {
  return stats && stats.width > 0 ? `${stats.width}×${stats.height}` : "—";
}

export function describeTransmission(input: {
  connectionState: string | null;
  iceState: string | null;
  stats: SenderStats | null;
  inactiveSamples: number;
}): TransmissionView {
  const { connectionState, iceState, stats, inactiveSamples } = input;

  if (connectionState === "failed" || iceState === "failed") {
    return {
      level: "failed",
      headline: "NOT SENDING — cannot reach the desktop",
      detail: "The video connection failed. Check the phone and the desktop are on the same Wi-Fi.",
      quality: null,
    };
  }

  if (!stats || stats.bytesSent === 0 || connectionState !== "connected") {
    return {
      level: "connecting",
      headline: "CONNECTING — starting video to the desktop",
      detail: "This usually takes a few seconds.",
      quality: null,
    };
  }

  if (inactiveSamples >= STALL_SAMPLES) {
    return {
      level: "stalled",
      headline: "NOT SENDING — video has stopped",
      detail: "No video is leaving this phone. Check Wi-Fi, or stop and start again.",
      quality: null,
    };
  }

  const quality = qualityWord(stats);
  return {
    level: "live",
    headline: stats.remoteConfirmed ? "LIVE — desktop is receiving" : "LIVE — sending to the desktop",
    detail: `${formatResolution(stats)} · ${Math.round(stats.fps)} fps · ${(stats.bitrateKbps / 1000).toFixed(1)} Mbps`,
    quality,
  };
}
