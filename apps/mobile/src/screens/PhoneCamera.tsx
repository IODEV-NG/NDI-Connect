import { useEffect, useRef, useState } from "react";
import type { CameraError } from "../lib/camera-errors";
import { PROFILES, type ProfileName } from "../lib/profiles";
import type { TransmissionView } from "../lib/sender-stats";
import "./Phone.css";

export type CameraMode = "waiting" | "preview" | "transmitting" | "reconnecting";

interface PhoneCameraProps {
  mode: CameraMode;
  stream: MediaStream | null;
  slot: number | null;
  desktopName: string | null;
  facingMode: "user" | "environment";
  cameraError: CameraError | null;
  cameraStarting: boolean;
  switchError: string | null;
  senderError: string | null;
  profile: ProfileName;
  transmission: TransmissionView | null;
  reconnect: { attempt: number; secondsLeft: number } | null;
  onStart: () => void;
  onStop: () => void;
  onFlip: () => void;
  onProfile: (profile: ProfileName) => void;
  onRetryCamera: () => void;
  onLeave: () => void;
}

function LocalVideo({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => undefined);
    return () => {
      video.srcObject = null;
    };
  }, [stream]);
  return <video ref={ref} className="phone-video" autoPlay playsInline muted />;
}

const PROFILE_HELP: Record<ProfileName, string> = {
  eco: "Lowest data, for a busy network",
  standard: "Recommended for several cameras",
  high: "Sharpest picture, uses the most Wi-Fi",
};

export function PhoneCamera(props: PhoneCameraProps) {
  const {
    mode,
    stream,
    slot,
    desktopName,
    facingMode,
    cameraError,
    cameraStarting,
    switchError,
    senderError,
    profile,
    transmission,
    reconnect,
    onStart,
    onStop,
    onFlip,
    onProfile,
    onRetryCamera,
    onLeave,
  } = props;

  const [confirmStop, setConfirmStop] = useState(false);
  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmStop]);
  useEffect(() => {
    if (mode !== "transmitting") setConfirmStop(false);
  }, [mode]);

  const camLabel = slot !== null ? `CAM ${slot}` : "Camera";
  const live = mode === "transmitting";
  const headerText =
    mode === "reconnecting"
      ? "Reconnecting"
      : live
        ? (transmission?.level === "live" ? "Live" : "Starting")
        : "Connected";

  // ---- 2. Connected, camera not ready --------------------------------------
  if (mode === "waiting") {
    return (
      <main className="phone phone--center" aria-labelledby="wait-heading">
        <span className="phone-status-dot phone-status-dot--ok" aria-hidden="true" />
        <h1 id="wait-heading" className="phone-title">
          Connected as {camLabel}
        </h1>
        <p className="phone-text">{desktopName ? `Paired with ${desktopName}.` : "Paired with the desktop."}</p>

        {cameraError ? (
          <div className="phone-banner phone-banner--bad" role="alert">
            <strong>{cameraError.title}</strong>
            <p>{cameraError.message}</p>
            {cameraError.retryable && (
              <button type="button" className="phone-btn" onClick={onRetryCamera}>
                Try again
              </button>
            )}
          </div>
        ) : (
          <p className="phone-text" role="status">
            {cameraStarting ? "Starting the camera… allow access if your phone asks." : "Waiting for the camera…"}
          </p>
        )}

        <button type="button" className="phone-btn phone-btn--ghost" onClick={onLeave}>
          Leave
        </button>
      </main>
    );
  }

  // ---- 3/4/5. Preview, transmitting, reconnecting --------------------------
  return (
    <main className={`phone phone--stage phone--${mode}`} aria-label={`${camLabel} camera`}>
      <div className="phone-stage">
        <LocalVideo stream={stream} />

        <div className={`phone-bar phone-bar--${live ? "live" : mode}`} role="status">
          <span className="phone-bar-cam">{camLabel}</span>
          <span className="phone-bar-state">{headerText}</span>
          <span className="phone-bar-side">{facingMode === "environment" ? "Rear camera" : "Front camera"}</span>
        </div>

        {live && transmission && (
          <div className={`phone-live phone-live--${transmission.level}`} role="status" aria-live="polite">
            <strong className="phone-live-head">{transmission.headline}</strong>
            <span className="phone-live-detail">{transmission.detail}</span>
            {transmission.quality && (
              <span className="phone-live-quality">Connection: {transmission.quality}</span>
            )}
          </div>
        )}

        {mode === "reconnecting" && (
          <div className="phone-overlay" role="alert">
            <h1 className="phone-title">Connection lost</h1>
            <p className="phone-text">
              Reconnecting to the desktop… attempt {reconnect?.attempt ?? 1}
              {reconnect ? ` · ${reconnect.secondsLeft}s left` : ""}
            </p>
            <p className="phone-text">Your camera slot is being held. Video resumes automatically.</p>
            <button type="button" className="phone-btn" onClick={onLeave}>
              Give up
            </button>
          </div>
        )}
      </div>

      {(cameraError || switchError || senderError) && mode !== "reconnecting" && (
        <p className="phone-banner phone-banner--bad" role="alert">
          {cameraError ? `${cameraError.title}. ${cameraError.message}` : (senderError ?? switchError)}
          {cameraError?.retryable && (
            <button type="button" className="phone-btn phone-btn--inline" onClick={onRetryCamera}>
              Try again
            </button>
          )}
        </p>
      )}

      {mode !== "reconnecting" && (
        <div className="phone-controls">
          {!live && (
            <div className="phone-quality" role="radiogroup" aria-label="Video quality">
              {(Object.keys(PROFILES) as ProfileName[]).map((name) => (
                <button
                  key={name}
                  type="button"
                  role="radio"
                  aria-checked={profile === name}
                  className={`phone-chip${profile === name ? " phone-chip--on" : ""}`}
                  onClick={() => onProfile(name)}
                  title={PROFILE_HELP[name]}
                >
                  {PROFILES[name].label}
                  <small>{PROFILES[name].height}p</small>
                </button>
              ))}
            </div>
          )}

          <div className="phone-actions">
            <button type="button" className="phone-btn phone-btn--secondary" onClick={onFlip} aria-label="Switch front and rear camera">
              Flip camera
            </button>

            {live ? (
              <button
                type="button"
                className={`phone-btn phone-btn--stop${confirmStop ? " phone-btn--armed" : ""}`}
                onClick={() => {
                  if (confirmStop) {
                    setConfirmStop(false);
                    onStop();
                  } else {
                    setConfirmStop(true);
                  }
                }}
              >
                {confirmStop ? "Tap again to stop" : "Stop transmitting"}
              </button>
            ) : (
              <button type="button" className="phone-btn phone-btn--primary" onClick={onStart} disabled={!stream}>
                Start transmitting
              </button>
            )}
          </div>

          {!live && (
            <button type="button" className="phone-btn phone-btn--ghost" onClick={onLeave}>
              Leave this desktop
            </button>
          )}
        </div>
      )}
    </main>
  );
}
