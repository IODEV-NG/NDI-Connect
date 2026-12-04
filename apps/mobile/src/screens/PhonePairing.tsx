import { useState } from "react";
import { PairingInput } from "../components/PairingInput";
import { INSECURE_CONTEXT_ERROR } from "../lib/camera-errors";
import "./Phone.css";

interface PhonePairingProps {
  initialCode: string;
  initialName: string;
  connecting: boolean;
  error: string | null;
  /** False on plain http: the camera will be blocked, so say so up front. */
  cameraOk: boolean;
  /** Set when a previous session ended, to explain why the phone is back here. */
  notice: string | null;
  onPair: (code: string, name: string) => void;
}

export function PhonePairing({
  initialCode,
  initialName,
  connecting,
  error,
  cameraOk,
  notice,
  onPair,
}: PhonePairingProps) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState(initialName);

  return (
    <main className="phone phone--pairing" aria-labelledby="pair-heading">
      <header className="phone-brand">IODEV NDI Connect</header>

      <h1 id="pair-heading" className="phone-title">
        Connect this phone as a camera
      </h1>
      <p className="phone-text">
        Enter the 6-digit code shown on the desktop. Each camera needs its own code.
      </p>

      {!cameraOk && (
        <p className="phone-banner phone-banner--warn" role="alert">
          <strong>{INSECURE_CONTEXT_ERROR.title}.</strong> {INSECURE_CONTEXT_ERROR.message}
        </p>
      )}
      {notice && (
        <p className="phone-banner" role="status">
          {notice}
        </p>
      )}

      <label className="phone-field">
        <span className="phone-label">Camera name (optional)</span>
        <input
          className="phone-input"
          type="text"
          value={name}
          maxLength={40}
          placeholder="e.g. Stage left"
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          disabled={connecting}
        />
      </label>

      <div className="phone-field">
        <span className="phone-label">Pairing code</span>
        <PairingInput
          value={code}
          onChange={setCode}
          onComplete={(complete) => onPair(complete, name)}
          disabled={connecting}
          length={6}
        />
        {code.length === 6 && !connecting && (
          <button type="button" className="phone-btn phone-btn--ghost" onClick={() => setCode("")}>
            Change code
          </button>
        )}
      </div>

      {error && (
        <p className="phone-banner phone-banner--bad" role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        className="phone-btn phone-btn--primary"
        disabled={code.length !== 6 || connecting}
        onClick={() => onPair(code, name)}
      >
        {connecting ? "Connecting…" : "Connect"}
      </button>
    </main>
  );
}
