import { useCallback, useEffect, useRef, useState } from "react";
import {
  INSECURE_CONTEXT_ERROR,
  cameraAvailable,
  describeCameraError,
  type CameraError,
} from "../lib/camera-errors";
import { PROFILES, trackConstraints, type ProfileName } from "../lib/profiles";

export type FacingMode = "user" | "environment";
export type CameraStatus = "idle" | "starting" | "active" | "error";

export interface CameraStream {
  stream: MediaStream | null;
  track: MediaStreamTrack | null;
  status: CameraStatus;
  facingMode: FacingMode;
  error: CameraError | null;
  /** A failed flip (e.g. a phone with one camera); the current camera keeps running. */
  switchError: string | null;
  start: () => Promise<void>;
  stop: () => void;
  switchCamera: () => Promise<void>;
  applyProfile: (profile: ProfileName) => void;
}

/**
 * Owns the phone's camera. Flipping cameras acquires the new camera BEFORE
 * releasing the old one, so the preview never goes black and the sender can
 * swap the track on its live connection.
 */
export function useCameraStream(profileName: ProfileName): CameraStream {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [status, setStatus] = useState<CameraStatus>("idle");
  const [facingMode, setFacingMode] = useState<FacingMode>("environment");
  const [error, setError] = useState<CameraError | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const profileRef = useRef(profileName);
  profileRef.current = profileName;
  const facingRef = useRef<FacingMode>("environment");
  const startingRef = useRef(false);

  const release = useCallback((target: MediaStream | null) => {
    target?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
  }, []);

  const adopt = useCallback(
    (next: MediaStream) => {
      const previous = streamRef.current;
      streamRef.current = next;
      setStream(next);
      setStatus("active");
      setError(null);
      next.getVideoTracks().forEach((track) => {
        track.onended = () => {
          // The browser took the camera away (page backgrounded, another app).
          if (streamRef.current !== next) return;
          release(next);
          streamRef.current = null;
          setStream(null);
          setStatus("error");
          setError({
            kind: "in-use",
            title: "Camera stopped",
            message: "The camera was interrupted. Keep this page open and in front, then tap Try again.",
            retryable: true,
          });
        };
      });
      if (previous && previous !== next) release(previous);
    },
    [release]
  );

  const acquire = useCallback(async (mode: FacingMode): Promise<MediaStream> => {
    const profile = PROFILES[profileRef.current];
    return navigator.mediaDevices.getUserMedia({
      video: trackConstraints(profile, mode),
      audio: false,
    });
  }, []);

  const start = useCallback(async () => {
    if (streamRef.current?.active || startingRef.current) return;

    if (!cameraAvailable({ hasMediaDevices: Boolean(navigator.mediaDevices), isSecureContext: window.isSecureContext })) {
      setStatus("error");
      setError(INSECURE_CONTEXT_ERROR);
      return;
    }

    startingRef.current = true;
    setStatus("starting");
    setError(null);
    try {
      adopt(await acquire(facingRef.current));
    } catch (failure) {
      setStatus("error");
      setError(describeCameraError(failure));
    } finally {
      startingRef.current = false;
    }
  }, [acquire, adopt]);

  const stop = useCallback(() => {
    release(streamRef.current);
    streamRef.current = null;
    setStream(null);
    setStatus("idle");
    setError(null);
  }, [release]);

  const switchCamera = useCallback(async () => {
    const next: FacingMode = facingRef.current === "user" ? "environment" : "user";
    setSwitchError(null);
    try {
      const fresh = await acquire(next);
      facingRef.current = next;
      setFacingMode(next);
      adopt(fresh);
    } catch {
      setSwitchError("This phone could not switch cameras.");
    }
  }, [acquire, adopt]);

  const applyProfile = useCallback((name: ProfileName) => {
    const profile = PROFILES[name];
    streamRef.current?.getVideoTracks().forEach((track) => {
      track
        .applyConstraints({
          width: { ideal: profile.width },
          height: { ideal: profile.height },
          frameRate: { ideal: profile.frameRate },
        })
        .catch(() => {
          // Some phones reject live constraint changes; the encoder cap still applies.
        });
    });
  }, []);

  useEffect(
    () => () => {
      release(streamRef.current);
      streamRef.current = null;
    },
    [release]
  );

  return {
    stream,
    track: stream?.getVideoTracks()[0] ?? null,
    status,
    facingMode,
    error,
    switchError,
    start,
    stop,
    switchCamera,
    applyProfile,
  };
}
