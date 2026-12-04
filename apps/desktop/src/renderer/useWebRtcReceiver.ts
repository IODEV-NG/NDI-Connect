import { useEffect, useState } from "react";
import type { PairingBridge } from "./env";

/**
 * Owns the desktop side of the WebRTC connection.
 *
 * Signaling stays in the main process: this hook only sees validated
 * `webrtc-signal` events and returns answers/ICE through the narrow preload
 * bridge. Remote ICE that arrives before the offer is queued, never applied
 * early.
 */
export interface ReceiverState {
  active: boolean;
  stream: MediaStream | null;
  connectionState: RTCPeerConnectionState | null;
  iceConnectionState: RTCIceConnectionState | null;
  signalingState: RTCSignalingState | null;
  offerReceived: boolean;
  trackReceived: boolean;
  error: string | null;
}

const INITIAL_STATE: ReceiverState = {
  active: false,
  stream: null,
  connectionState: null,
  iceConnectionState: null,
  signalingState: null,
  offerReceived: false,
  trackReceived: false,
  error: null,
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : "WebRTC negotiation failed.";
}

export function useWebRtcReceiver(
  bridge: PairingBridge | undefined,
  active: boolean
): ReceiverState {
  const [state, setState] = useState<ReceiverState>(INITIAL_STATE);

  useEffect(() => {
    if (!bridge || !active) {
      setState(INITIAL_STATE);
      return;
    }

    // Captured after the guard so async callbacks never see `undefined`.
    const activeBridge = bridge;
    console.log("[renderer] receiver active");
    setState({ ...INITIAL_STATE, active: true });
    let disposed = false;
    let peer: RTCPeerConnection | null = null;
    let remoteDescriptionSet = false;
    const pendingCandidates: RTCIceCandidateInit[] = [];

    async function ensurePeer(): Promise<RTCPeerConnection> {
      if (peer) return peer;

      const iceServers = await activeBridge.getIceServers();
      console.log(`[renderer] ice servers loaded: ${iceServers.length}`);
      const connection = new RTCPeerConnection({ iceServers });

      connection.onicecandidate = (event) => {
        if (event.candidate) {
          void activeBridge.sendWebRtcIce(event.candidate.toJSON());
        }
      };

      connection.ontrack = (event) => {
        const stream = event.streams[0] ?? new MediaStream([event.track]);
        console.log(`[renderer] remote ${event.track.kind} track received`);
        setState((prev) => ({ ...prev, stream, trackReceived: true }));
      };

      connection.onsignalingstatechange = () => {
        console.log(`[renderer] signaling state: ${connection.signalingState}`);
        setState((prev) => ({ ...prev, signalingState: connection.signalingState }));
      };

      connection.onconnectionstatechange = () => {
        console.log(`[renderer] connection state: ${connection.connectionState}`);
        setState((prev) => ({ ...prev, connectionState: connection.connectionState }));
      };

      connection.oniceconnectionstatechange = () => {
        console.log(`[renderer] ice state: ${connection.iceConnectionState}`);
        setState((prev) => ({ ...prev, iceConnectionState: connection.iceConnectionState }));
      };

      peer = connection;
      return connection;
    }

    const unsubscribe = activeBridge.onWebRtcSignal((signal) => {
      void (async () => {
        try {
          if (signal.type === "offer") {
            if (typeof signal.sdp !== "string" || signal.sdp.length === 0) {
              throw new Error("The mobile sent an offer without SDP.");
            }

            console.log(`[renderer] offer received (${signal.sdp.length} bytes)`);
            setState((prev) => ({ ...prev, offerReceived: true }));

            const connection = await ensurePeer();
            if (disposed) return;

            await connection.setRemoteDescription({ type: "offer", sdp: signal.sdp });
            console.log("[renderer] mobile offer applied");
            remoteDescriptionSet = true;

            while (pendingCandidates.length > 0) {
              const candidate = pendingCandidates.shift();
              if (candidate) await connection.addIceCandidate(candidate);
            }

            const answer = await connection.createAnswer();
            await connection.setLocalDescription(answer);

            console.log(`[renderer] answer created (${answer.sdp?.length ?? 0} bytes)`);
            const result = await activeBridge.sendWebRtcAnswer(answer.sdp ?? "");
            if (!result.ok) {
              throw new Error(result.error ?? "The answer could not reach the mobile.");
            }
            return;
          }

          if (signal.type === "ice" && signal.candidate) {
            const candidate = signal.candidate as RTCIceCandidateInit;
            if (peer && remoteDescriptionSet) {
              await peer.addIceCandidate(candidate);
            } else {
              pendingCandidates.push(candidate);
            }
          }
        } catch (error) {
          if (!disposed) {
            setState((prev) => ({ ...prev, error: describe(error) }));
          }
        }
      })();
    });

    return () => {
      disposed = true;
      unsubscribe();
      peer?.close();
      peer = null;
      setState(INITIAL_STATE);
    };
  }, [bridge, active]);

  return state;
}
