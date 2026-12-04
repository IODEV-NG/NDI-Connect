import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { CameraInfo, RuntimeMap } from "./cameraModel";
import { runtimeReducer } from "./cameraModel";
import { createCameraRegistry, type CameraRegistry, type PeerConnectionLike } from "./cameraRegistry";
import type { PairingBridge, VideoProfileId } from "./env";

/** How often every camera's stats are sampled. */
const SAMPLE_INTERVAL_MS = 1000;

export interface CameraRegistryView {
  runtimes: RuntimeMap;
  streams: Readonly<Record<string, MediaStream>>;
  /** Applies a profile manually chosen by the operator. */
  setProfile: (peerId: string, profile: VideoProfileId) => void;
}

/**
 * React adapter for the camera registry: one peer connection per live camera.
 * The camera list from the pairing state decides which connections may exist;
 * signaling for each camera arrives tagged with its peer id.
 */
export function useCameraRegistry(
  bridge: PairingBridge | undefined,
  cameras: readonly CameraInfo[],
  enabled: boolean
): CameraRegistryView {
  const [runtimes, dispatch] = useReducer(runtimeReducer, {} as RuntimeMap);
  const [streams, setStreams] = useState<Record<string, MediaStream>>({});
  const registryRef = useRef<CameraRegistry | null>(null);
  const runtimesRef = useRef<RuntimeMap>(runtimes);
  runtimesRef.current = runtimes;

  // Stable key: the registry only needs to react to *who is live*, not to every
  // countdown tick or name change in the camera list.
  const liveKey = cameras
    .filter((camera) => camera.connection === "connected")
    .map((camera) => camera.peerId)
    .sort()
    .join("|");
  const knownKey = cameras
    .map((camera) => camera.peerId)
    .sort()
    .join("|");

  useEffect(() => {
    if (!bridge || !enabled) {
      registryRef.current = null;
      dispatch({ type: "clear" });
      setStreams({});
      return;
    }

    const activeBridge = bridge;
    const registry = createCameraRegistry({
      bridge: {
        getIceServers: () => activeBridge.getIceServers(),
        sendWebRtcAnswer: (sdp, peerId) => activeBridge.sendWebRtcAnswer(sdp, peerId),
        sendWebRtcIce: (candidate, peerId) => activeBridge.sendWebRtcIce(candidate, peerId),
      },
      createPeerConnection: (config) =>
        new RTCPeerConnection({
          iceServers: config.iceServers as RTCIceServer[],
        }) as unknown as PeerConnectionLike,
      createStream: (track) => new MediaStream([track as MediaStreamTrack]),
      adaptive: true,
      events: {
        patch: (peerId, patch) => dispatch({ type: "patch", peerId, patch }),
        stats: (peerId, stats) => dispatch({ type: "stats", peerId, stats }),
        stream: (peerId, stream) =>
          setStreams((previous) => {
            if (stream === null) {
              if (!(peerId in previous)) return previous;
              const next = { ...previous };
              delete next[peerId];
              return next;
            }
            return { ...previous, [peerId]: stream as MediaStream };
          }),
        closed: (peerId) => dispatch({ type: "reset", peerId }),
        qualityRequest: (peerId, profile) => {
          void activeBridge.requestCameraQuality?.(peerId, profile);
        },
      },
    });
    registryRef.current = registry;

    const unsubscribe = activeBridge.onWebRtcSignal((signal) => {
      void registry.handleSignal(signal);
    });
    const sampler = setInterval(() => {
      void registry.sample();
    }, SAMPLE_INTERVAL_MS);

    // Read-only handle for the simulation harness; no secrets, no control surface.
    window.__iodevDiagnostics = () =>
      Object.values(runtimesRef.current).map((runtime) => ({
        peerId: runtime.peerId,
        connectionState: runtime.connectionState,
        iceState: runtime.iceState,
        framesDecoded: runtime.stats?.framesDecoded ?? 0,
        iceApplied: runtime.iceApplied,
        iceRejected: runtime.iceRejected,
        iceSent: runtime.iceSent,
        iceSendFailed: runtime.iceSendFailed,
        lastIceError: runtime.lastIceError,
        width: runtime.stats?.width ?? 0,
        height: runtime.stats?.height ?? 0,
        fps: runtime.stats?.fps ?? 0,
        bitrateKbps: runtime.stats?.bitrateKbps ?? 0,
      }));

    return () => {
      unsubscribe();
      clearInterval(sampler);
      registry.closeAll();
      registryRef.current = null;
      delete window.__iodevDiagnostics;
    };
  }, [bridge, enabled]);

  // Only cameras that are connected right now may hold a peer connection.
  useEffect(() => {
    registryRef.current?.sync(liveKey === "" ? [] : liveKey.split("|"));
  }, [liveKey]);

  // Drop runtime state for cameras that have left the session entirely.
  useEffect(() => {
    const known = new Set(knownKey === "" ? [] : knownKey.split("|"));
    for (const peerId of Object.keys(runtimesRef.current)) {
      if (!known.has(peerId)) dispatch({ type: "remove", peerId });
    }
  }, [knownKey]);

  return useMemo(
    () => ({
      runtimes,
      streams,
      setProfile: (peerId: string, profile: VideoProfileId) => {
        registryRef.current?.noteProfile(peerId, profile);
        void bridge?.requestCameraQuality?.(peerId, profile);
      },
    }),
    [runtimes, streams, bridge]
  );
}
