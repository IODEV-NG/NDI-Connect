import { useCallback, useEffect, useRef, useState } from "react";
import { loadIceServers } from "../lib/ice-config";
import { PROFILES, type ProfileName } from "../lib/profiles";
import {
  computeSenderStats,
  type SenderSnapshot,
  type SenderStats,
  type StatEntry,
} from "../lib/sender-stats";

/**
 * Owns the mobile camera peer connection: it adds the camera track, creates the
 * offer, and applies the desktop's answer and ICE. Remote candidates that
 * arrive before the answer is applied are queued.
 *
 * Beyond the original negotiation it also caps the encoder bitrate to the
 * chosen quality profile, swaps the track in place when the camera is flipped
 * (no renegotiation), and samples real sender stats so the UI can say whether
 * video is actually leaving the phone.
 */
export interface WebRtcSenderState {
  connectionState: RTCPeerConnectionState | null;
  iceConnectionState: RTCIceConnectionState | null;
  error: string | null;
  isStreaming: boolean;
  stats: SenderStats | null;
  /** Consecutive stats windows in which no bytes were sent. */
  inactiveSamples: number;
}

export interface WebRtcSenderOptions {
  sendOffer: (sdp: string) => boolean;
  sendIce: (candidate: RTCIceCandidateInit | null) => boolean;
  onMessage: (handler: (message: unknown) => void) => () => void;
}

export interface WebRtcSender {
  state: WebRtcSenderState;
  start: (stream: MediaStream, profile: ProfileName) => Promise<boolean>;
  stop: () => void;
  /** Swaps the live video track (camera flip) without renegotiating. */
  replaceTrack: (track: MediaStreamTrack) => Promise<boolean>;
  /** Applies a new bitrate cap to the live connection. */
  setProfile: (profile: ProfileName) => Promise<void>;
}

const INITIAL_STATE: WebRtcSenderState = {
  connectionState: null,
  iceConnectionState: null,
  error: null,
  isStreaming: false,
  stats: null,
  inactiveSamples: 0,
};

const STATS_INTERVAL_MS = 1000;

export function useWebRtcSender(options: WebRtcSenderOptions): WebRtcSender {
  const { sendOffer, sendIce, onMessage } = options;
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const rtpSenderRef = useRef<RTCRtpSender | null>(null);
  const remoteDescriptionSetRef = useRef(false);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const snapshotRef = useRef<SenderSnapshot | null>(null);
  const [state, setState] = useState<WebRtcSenderState>(INITIAL_STATE);

  // Read-only counters for support: how many desktop candidates arrived, were
  // applied, or were refused. Exposed on window for the simulation harness.
  const iceCounters = useRef({ queued: 0, applied: 0, rejected: 0, lastError: null as string | null });
  const noteIce = useCallback((outcome: "queued" | "applied" | "rejected", error?: unknown) => {
    iceCounters.current[outcome] += 1;
    if (outcome === "rejected") {
      iceCounters.current.lastError = error instanceof Error ? error.message : String(error);
    }
    (window as unknown as { __iodevPhoneDiag?: unknown }).__iodevPhoneDiag = { ...iceCounters.current };
  }, []);

  const stop = useCallback(() => {
    const peer = peerRef.current;
    peerRef.current = null;
    rtpSenderRef.current = null;
    remoteDescriptionSetRef.current = false;
    pendingCandidatesRef.current = [];
    snapshotRef.current = null;

    if (peer) {
      peer.onicecandidate = null;
      peer.onconnectionstatechange = null;
      peer.oniceconnectionstatechange = null;
      peer.ontrack = null;
      peer.close();
    }

    setState(INITIAL_STATE);
  }, []);

  const applyBitrateCap = useCallback(async (profile: ProfileName): Promise<void> => {
    const rtpSender = rtpSenderRef.current;
    if (!rtpSender) return;
    try {
      const parameters = rtpSender.getParameters();
      const encodings = parameters.encodings && parameters.encodings.length > 0 ? parameters.encodings : [{}];
      const first = encodings[0];
      if (!first) return;
      first.maxBitrate = PROFILES[profile].maxBitrateKbps * 1000;
      first.maxFramerate = PROFILES[profile].frameRate;
      await rtpSender.setParameters({ ...parameters, encodings });
    } catch {
      // Some browsers refuse parameter changes until negotiation completes; the
      // camera constraints still bound the stream, so this is not fatal.
    }
  }, []);

  const start = useCallback(
    async (stream: MediaStream, profile: ProfileName): Promise<boolean> => {
      if (peerRef.current) return true;

      try {
        console.log("[mobile] sender start");
        const iceServers = await loadIceServers();
        console.log(`[mobile] ice servers loaded: ${iceServers.length}`);
        const peer = new RTCPeerConnection({ iceServers });
        peerRef.current = peer;

        for (const track of stream.getVideoTracks()) {
          rtpSenderRef.current = peer.addTrack(track, stream);
        }

        // Candidates must never overtake the offer: the desktop only has a
        // connection for this camera once the offer has arrived. Hold any that
        // are gathered early and release them right after the offer is sent.
        let offerSent = false;
        const earlyCandidates: Array<RTCIceCandidateInit | null> = [];
        peer.onicecandidate = (event) => {
          const candidate = event.candidate ? event.candidate.toJSON() : null;
          if (!offerSent) {
            earlyCandidates.push(candidate);
            return;
          }
          sendIce(candidate);
        };

        peer.onconnectionstatechange = () => {
          setState((prev) => ({ ...prev, connectionState: peer.connectionState }));
        };

        peer.oniceconnectionstatechange = () => {
          setState((prev) => ({ ...prev, iceConnectionState: peer.iceConnectionState }));
        };

        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        await applyBitrateCap(profile);

        const sdp = peer.localDescription?.sdp ?? "";
        const sent = sdp.length > 0 && sendOffer(sdp);
        console.log(`[mobile] offer created (${sdp.length} bytes) sent=${sent}`);
        if (!sdp || !sent) {
          throw new Error("Could not send the camera offer to the desktop.");
        }
        offerSent = true;
        for (const candidate of earlyCandidates.splice(0)) {
          sendIce(candidate);
        }

        setState((prev) => ({ ...prev, error: null, isStreaming: true }));
        return true;
      } catch (error) {
        stop();
        setState((prev) => ({
          ...prev,
          error: error instanceof Error ? error.message : "Could not start the camera stream.",
        }));
        return false;
      }
    },
    [applyBitrateCap, sendIce, sendOffer, stop]
  );

  const replaceTrack = useCallback(async (track: MediaStreamTrack): Promise<boolean> => {
    const rtpSender = rtpSenderRef.current;
    if (!rtpSender) return false;
    try {
      await rtpSender.replaceTrack(track);
      return true;
    } catch (error) {
      setState((prev) => ({
        ...prev,
        error: error instanceof Error ? error.message : "Could not switch the camera while live.",
      }));
      return false;
    }
  }, []);

  const setProfile = useCallback(
    async (profile: ProfileName): Promise<void> => {
      await applyBitrateCap(profile);
    },
    [applyBitrateCap]
  );

  // Real sender stats: bytes leaving the phone, and whether the desktop answers.
  useEffect(() => {
    if (!state.isStreaming) return;

    const timer = setInterval(() => {
      const peer = peerRef.current;
      if (!peer) return;
      peer
        .getStats()
        .then((report) => {
          if (peerRef.current !== peer) return;
          const entries: StatEntry[] = [];
          report.forEach((value) => entries.push(value as StatEntry));
          const computed = computeSenderStats(snapshotRef.current, entries, Date.now());
          if (!computed) return;
          snapshotRef.current = computed.snapshot;
          setState((prev) => ({
            ...prev,
            stats: computed.stats,
            inactiveSamples: computed.stats.active ? 0 : prev.inactiveSamples + 1,
          }));
        })
        .catch(() => {
          // A closed connection has no stats; the next tick sees the teardown.
        });
    }, STATS_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [state.isStreaming]);

  useEffect(
    () =>
      onMessage((raw) => {
        const message =
          typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
        if (!message) return;

        if (message.type === "answer" && typeof message.sdp === "string") {
          const answerSdp = message.sdp;
          console.log(`[mobile] answer received (${answerSdp.length} bytes)`);
          void (async () => {
            const peer = peerRef.current;
            if (!peer) return;

            try {
              await peer.setRemoteDescription({ type: "answer", sdp: answerSdp });
              remoteDescriptionSetRef.current = true;

              const queued = pendingCandidatesRef.current.splice(0);
              for (const candidate of queued) {
                try {
                  await peer.addIceCandidate(candidate);
                  noteIce("applied");
                } catch (error) {
                  noteIce("rejected", error);
                }
              }
            } catch (error) {
              setState((prev) => ({
                ...prev,
                error: error instanceof Error ? error.message : "Could not apply the answer.",
              }));
            }
          })();
          return;
        }

        if (message.type === "ice" && message.candidate && typeof message.candidate === "object") {
          const candidate = message.candidate as RTCIceCandidateInit;
          const peer = peerRef.current;

          if (peer && remoteDescriptionSetRef.current) {
            peer
              .addIceCandidate(candidate)
              .then(() => noteIce("applied"))
              .catch((error: unknown) => {
                // Candidates can legitimately arrive after a teardown, but a
                // rejection is recorded so a silent ICE failure can be explained.
                noteIce("rejected", error);
              });
          } else {
            noteIce("queued");
            pendingCandidatesRef.current.push(candidate);
          }
        }
      }),
    [onMessage]
  );

  useEffect(() => stop, [stop]);

  return { state, start, stop, replaceTrack, setProfile };
}
