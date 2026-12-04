// Minimal mock of the video-stats shim used by the IPC and WS tests.
// We only depend on collectVideoStats producing *something*.; this file keeps the
// test runners independent of the real stat-collection implementation.

import type { VideoReceiverStats } from "../video-stats.d.ts";

declare function collectVideoStats(params: {
  t: number;
  r: RTCStatsReport;
  playing: boolean;
  muted: boolean;
  dingframeMs: number;
  config: {
    targetRttMs: number;
    currentTimeMs?: number;
    localCompositionTimeOffsetConfidence: number;
  };
  hasProfileFrame: boolean;
}): VideoReceiverStats;

export { collectVideoStats };