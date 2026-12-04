import { useCallback, useEffect, useRef, useState } from "react";
import { useCameraLink } from "./hooks/useCameraLink";
import { useCameraStream } from "./hooks/useCameraStream";
import { useWakeLock } from "./hooks/useWakeLock";
import { useWebRtcSender } from "./hooks/useWebRtcSender";
import { cameraAvailable } from "./lib/camera-errors";
import {
  isProfileName,
  loadProfile,
  saveProfile,
  type ProfileName,
} from "./lib/profiles";
import { decideRecovery, MAX_RECOVERY_ATTEMPTS } from "./lib/sender-recovery";
import { describeTransmission } from "./lib/sender-stats";
import { deriveScreen, parseCodeFromSearch } from "./lib/screens";
import { PhoneCamera } from "./screens/PhoneCamera";
import { PhoneDisconnected, describeEnd } from "./screens/PhoneDisconnected";
import { PhonePairing } from "./screens/PhonePairing";
import "./App.css";

const NAME_KEY = "iodev.camera-name";

function loadName(): string {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(NAME_KEY, name);
  } catch {
    // The name is simply not remembered.
  }
}

/** Reads ?code= once, then removes it so a refresh never replays a used code. */
function takeCodeFromUrl(): string {
  const code = parseCodeFromSearch(window.location.search);
  if (code) {
    try {
      window.history.replaceState(null, "", window.location.pathname);
    } catch {
      // Cosmetic only.
    }
  }
  return code ?? "";
}

export default function App() {
  const link = useCameraLink();
  const [profile, setProfileState] = useState<ProfileName>(() => loadProfile());
  const camera = useCameraStream(profile);
  const sender = useWebRtcSender({
    sendOffer: link.sendOffer,
    sendIce: link.sendIce,
    onMessage: link.onMessage as (handler: (message: unknown) => void) => () => void,
  });

  const [wantTransmit, setWantTransmit] = useState(false);
  // Automatic recovery of a failed video connection: attempts since the last
  // healthy connection, and the earliest time the next attempt may begin.
  const [recoveryAttempts, setRecoveryAttempts] = useState(0);
  const [retryNotBefore, setRetryNotBefore] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const startedAtRef = useRef<number | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const initialCode = useRef<string | null>(null);
  if (initialCode.current === null) initialCode.current = takeCodeFromUrl();
  const savedName = useRef(loadName());

  const linkState = link.state;
  const phase = linkState.phase;
  const paired = phase === "paired";
  const hasStream = camera.stream !== null && camera.stream.active;

  const screen = deriveScreen({ link: linkState, hasCameraStream: hasStream, wantTransmit });

  // Camera follows the link: start when paired, release when the session is over.
  const { start: startCamera, stop: stopCamera, status: cameraStatus } = camera;
  useEffect(() => {
    if (paired && cameraStatus === "idle") void startCamera();
  }, [paired, cameraStatus, startCamera]);

  useEffect(() => {
    if (phase === "idle" || phase === "ended") {
      setWantTransmit(false);
      stopCamera();
    }
  }, [phase, stopCamera]);

  // The desktop closes a camera's receiver when it drops, so a reconnecting
  // phone must discard its old connection and send a fresh offer once resumed.
  const { stop: stopSender, start: startSender } = sender;
  useEffect(() => {
    if (phase === "reconnecting" || phase === "idle" || phase === "ended") stopSender();
  }, [phase, stopSender]);

  useEffect(() => {
    if (!wantTransmit) {
      stopSender();
      return;
    }
    if (paired && camera.stream && !sender.state.isStreaming && !gaveUp && Date.now() >= retryNotBefore) {
      startedAtRef.current = Date.now();
      void startSender(camera.stream, profile);
    }
  }, [wantTransmit, paired, camera.stream, sender.state.isStreaming, startSender, stopSender, profile, gaveUp, retryNotBefore, retryTick]);

  // Watch the live connection. A first connection that does not come up in time,
  // or one that fails, is replaced with a fresh one (backoff, capped).
  const { connectionState: senderConn, iceConnectionState: senderIce, stats: senderStats } = sender.state;
  useEffect(() => {
    if (!wantTransmit || !paired || !sender.state.isStreaming) return;

    if (senderConn === "connected" && senderStats?.active) {
      setRecoveryAttempts(0);
      return;
    }

    const timer = setInterval(() => {
      const decision = decideRecovery({
        connectionState: senderConn,
        iceState: senderIce,
        sinceStartMs: Date.now() - (startedAtRef.current ?? Date.now()),
        attempts: recoveryAttempts,
      });
      if (decision.action === "restart") {
        stopSender();
        setRecoveryAttempts(decision.attempt);
        setRetryNotBefore(Date.now() + decision.delayMs);
        // Re-evaluate the start gate once the backoff has passed.
        setTimeout(() => setRetryTick((tick) => tick + 1), decision.delayMs + 50);
      } else if (decision.action === "give-up") {
        setGaveUp(true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [wantTransmit, paired, sender.state.isStreaming, senderConn, senderIce, senderStats?.active, recoveryAttempts, stopSender]);

  // A fresh start by the operator clears any earlier give-up.
  useEffect(() => {
    if (!wantTransmit) {
      setGaveUp(false);
      setRecoveryAttempts(0);
      setRetryNotBefore(0);
    }
  }, [wantTransmit]);

  // Flipping the camera while live swaps the track on the existing connection.
  const { replaceTrack } = sender;
  const liveTrack = camera.track;
  useEffect(() => {
    if (wantTransmit && sender.state.isStreaming && liveTrack) void replaceTrack(liveTrack);
  }, [liveTrack, wantTransmit, sender.state.isStreaming, replaceTrack]);

  const applyProfile = useCallback(
    (next: ProfileName) => {
      setProfileState(next);
      saveProfile(next);
      camera.applyProfile(next);
      void sender.setProfile(next);
    },
    [camera, sender]
  );

  // The desktop can ask this camera for a different quality profile.
  useEffect(
    () =>
      link.onMessage((message) => {
        if (message.type === "quality-request" && isProfileName(message.profile)) {
          applyProfile(message.profile);
        }
      }),
    [link, applyProfile]
  );

  useWakeLock(paired || phase === "reconnecting");

  useEffect(() => {
    if (phase !== "reconnecting") return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [phase]);

  const handlePair = useCallback(
    async (code: string, name: string) => {
      setPairError(null);
      saveName(name);
      const result = await link.pair(code, name);
      if (!result.ok) setPairError(result.message);
    },
    [link]
  );

  const handlePairAgain = useCallback(() => {
    setPairError(null);
    link.reset();
  }, [link]);

  const handleLeave = useCallback(() => {
    setWantTransmit(false);
    link.leave();
  }, [link]);

  if (screen === "pairing") {
    return (
      <PhonePairing
        initialCode={initialCode.current ?? ""}
        initialName={savedName.current}
        connecting={phase === "connecting"}
        error={pairError}
        cameraOk={cameraAvailable({
          hasMediaDevices: Boolean(navigator.mediaDevices),
          isSecureContext: window.isSecureContext,
        })}
        notice={null}
        onPair={(code, name) => void handlePair(code, name)}
      />
    );
  }

  if (screen === "disconnected" && linkState.phase === "ended") {
    const text = describeEnd(linkState.reason, linkState.message);
    return <PhoneDisconnected title={text.title} message={text.message} onPairAgain={handlePairAgain} />;
  }

  const pairedState = linkState.phase === "paired" ? linkState : null;
  const reconnecting = linkState.phase === "reconnecting" ? linkState : null;
  const baseTransmission =
    screen === "transmitting"
      ? describeTransmission({
          connectionState: sender.state.connectionState,
          iceState: sender.state.iceConnectionState,
          stats: sender.state.stats,
          inactiveSamples: sender.state.inactiveSamples,
        })
      : null;
  // Say plainly when the phone is retrying or has stopped trying.
  const transmission =
    baseTransmission && gaveUp
      ? {
          ...baseTransmission,
          level: "failed" as const,
          headline: "NOT SENDING — cannot reach the desktop",
          detail: "Tried several times. Check the Wi-Fi, then tap Stop and Start transmitting again.",
        }
      : baseTransmission && baseTransmission.level !== "live" && recoveryAttempts > 0
        ? {
            ...baseTransmission,
            headline: `CONNECTING — retrying video (attempt ${recoveryAttempts} of ${MAX_RECOVERY_ATTEMPTS})`,
            detail: "The first connection did not come up. Starting a fresh one.",
          }
        : baseTransmission;

  return (
    <PhoneCamera
      mode={screen === "reconnecting" ? "reconnecting" : screen === "waiting" ? "waiting" : screen === "transmitting" ? "transmitting" : "preview"}
      stream={camera.stream}
      slot={pairedState?.slot ?? null}
      desktopName={pairedState?.desktopName ?? null}
      facingMode={camera.facingMode}
      cameraError={camera.error}
      cameraStarting={camera.status === "starting"}
      switchError={camera.switchError}
      senderError={sender.state.error}
      profile={profile}
      transmission={transmission}
      reconnect={
        reconnecting
          ? {
              attempt: reconnecting.attempt,
              secondsLeft: Math.max(0, Math.ceil((reconnecting.deadlineMs - now) / 1000)),
            }
          : null
      }
      onStart={() => setWantTransmit(true)}
      onStop={() => {
        // Tell the desktop this is a deliberate Stop (not a drop or a stall).
        link.sendCameraStopped();
        setWantTransmit(false);
      }}
      onFlip={() => void camera.switchCamera()}
      onProfile={applyProfile}
      onRetryCamera={() => void camera.start()}
      onLeave={handleLeave}
    />
  );
}
