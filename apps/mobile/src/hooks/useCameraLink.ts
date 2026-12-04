import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createCameraLink,
  type CameraLink,
  type LinkState,
  type PairResult,
} from "../lib/camera-link";
import { createBrowserSessionStore } from "../lib/session-store";
import { deriveSignalingUrl } from "../lib/signaling-url";

export interface CameraLinkApi {
  state: LinkState;
  pair: (code: string, name: string) => Promise<PairResult>;
  leave: () => void;
  reset: () => void;
  sendOffer: (sdp: string) => boolean;
  sendIce: (candidate: RTCIceCandidateInit | null) => boolean;
  sendCameraStopped: () => boolean;
  onMessage: (handler: (message: Record<string, unknown>) => void) => () => void;
}

/** React adapter for one CameraLink (this phone's single camera connection). */
export function useCameraLink(): CameraLinkApi {
  const link = useMemo<CameraLink>(
    () =>
      createCameraLink({
        url: deriveSignalingUrl(
          typeof window !== "undefined" ? window.location : null,
          import.meta.env.VITE_SIGNALING_URL
        ),
        store: createBrowserSessionStore(),
      }),
    []
  );

  const [state, setState] = useState<LinkState>(() => link.getState());
  const resumedRef = useRef(false);

  useEffect(() => {
    const off = link.onState(setState);
    setState(link.getState());

    // A reload (or a returning app) resumes the same camera slot.
    if (!resumedRef.current) {
      resumedRef.current = true;
      link.resumeSaved();
    }

    const online = () => link.networkOnline();
    window.addEventListener("online", online);
    return () => {
      off();
      window.removeEventListener("online", online);
    };
  }, [link]);

  const pair = useCallback((code: string, name: string) => link.pair(code, name), [link]);
  const leave = useCallback(() => link.leave(), [link]);
  const reset = useCallback(() => link.reset(), [link]);
  const sendOffer = useCallback((sdp: string) => link.sendOffer(sdp), [link]);
  const sendIce = useCallback((candidate: RTCIceCandidateInit | null) => link.sendIce(candidate), [link]);
  const sendCameraStopped = useCallback(() => link.sendCameraStopped(), [link]);
  const onMessage = useCallback(
    (handler: (message: Record<string, unknown>) => void) => link.onMessage(handler),
    [link]
  );

  return { state, pair, leave, reset, sendOffer, sendIce, sendCameraStopped, onMessage };
}
