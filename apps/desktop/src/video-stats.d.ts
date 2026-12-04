// Frontend video-RTC stats shim used by the receiver.

export interface VideoReceiverStats {
  rttMs: number | undefined;
  packetLoss: number | undefined;
  jitterMs: number | undefined;
  fps: number | undefined;
  bitrateKbps: number | undefined;
  framesDropped: number | undefined;
  framerate: number | undefined;
  resolution: string | undefined;
  profile: string | undefined;
  watermark: {
    localCompositionTimeOffsetConfidence: number;
    interFrameDelay: { min: number; max: number; mean: number; standardDeviation: number; last: number };
  };
  targetBitrate: number | undefined;
  maxBitrate: number | undefined;
  activeTargetBitrate: number | undefined;
}

export interface ReceiverConfig {
  targetRttMs: number;
  currentTimeMs?: number;
  localCompositionTimeOffsetConfidence: number;
}

export function collectVideoStats(params: {
  t: number;
  r: RTCStatsReport;
  playing: boolean;
  muted: boolean;
  dingframeMs: number;
  config: ReceiverConfig;
  hasProfileFrame: boolean;
}): VideoReceiverStats {
  const { t, r, playing, muted, dingframeMs, config, hasProfileFrame } = params;

  // Extract basic stats from RTC stats report
  const stats = Array.from(r.values());
  const inbound = stats.find(s => s.type === "inbound-rtp" && s.kind === "video");
  const outbound = stats.find(s => s.type === "outbound-rtp" && s.kind === "video");
  const rtcp = stats.find(s => s.type === "rtcp");

  const now = performance.now();
  const delta = (now - (config.currentTimeMs ?? now));

  return {
    rttMs: rtcp?.roundtripTime ? rtcp.roundtripTime * 1000 : undefined,
    packetLoss: inbound ? inbound.packetsLost / (inbound.packetsReceived + inbound.packetsLost) * 100 : undefined,
    jitterMs: inbound?.jitter ? inbound.jitter : undefined,
    fps: inbound?.framesDecoded ? inbound.framesDecoded / (delta / 1000) : undefined,
    bitrateKbps: outbound ? (outbound.bytesSent * 8) / (delta / 1000) / 1000 : undefined,
    framesDropped: inbound?.framesDropped ? inbound.framesDropped : undefined,
    framerate: inbound?.framesDecoded ? inbound.framesDecoded / (delta / 1000) : undefined,
    resolution: inbound ? `${inbound.width ?? 0}x${inbound.height ?? 0}` : undefined,
    profile: undefined,
    watermark: {
      localCompositionTimeOffsetConfidence: config.localCompositionTimeOffsetConfidence,
      interFrameDelay: {
        min: 0,
        max: 0,
        mean: 0,
        standardDeviation: 0,
        last: 0,
      },
    },
    targetBitrate: config.targetRttMs ? 2500 : undefined,
    maxBitrate: undefined,
    activeTargetBitrate: undefined,
  };
}