import { useState } from "react";
import { deriveIceConfigUrl } from "./signaling-url";
import { isNativeApp, loadDesktopAddress, parseDesktopAddress, saveDesktopAddress } from "./address";
import { addressError, connectionError, infoStatus, statusPresentation, type Status } from "./status";
import "../../../mobile/src/screens/Phone.css";
import "./ConnectScreen.css";

/** Asks once for the desktop's LAN address, checks it answers, then hands over to the app. */
export default function ConnectScreen({ onReady }: { onReady: () => void }) {
  const [text, setText] = useState(loadDesktopAddress() ?? "");
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);

  // On a phone, 127.0.0.1 / localhost is the phone itself. Only a desktop browser (used for
  // desktop-local testing of this screen) may use it.
  const native = isNativeApp();

  async function connect() {
    const parsed = parseDesktopAddress(text, { allowLoopback: !native });
    if (!parsed.ok) return setStatus(addressError(parsed.reason));
    setBusy(true);
    setStatus(infoStatus("Checking the desktop…"));
    try {
      // /ice-config is probed (not /health) because it sends CORS headers; the page
      // origin is http://localhost, so a cross-origin read of /health would be blocked.
      saveDesktopAddress(parsed.host); // deriveIceConfigUrl reads the saved address
      const response = await fetch(deriveIceConfigUrl({ protocol: "http:", hostname: "localhost" }), {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      const body: unknown = await response.json();
      if (!response.ok || !Array.isArray((body as { iceServers?: unknown }).iceServers)) {
        throw new Error("not an NDI Connect desktop");
      }
      onReady();
    } catch {
      try {
        localStorage.removeItem("iodev.spike.desktop");
      } catch {
        // ignore
      }
      setStatus(
        connectionError(
          "Could not reach the desktop. Check the address, that both are on the same Wi-Fi, " +
            "and that the desktop app is running and allowed through its firewall."
        )
      );
    } finally {
      setBusy(false);
    }
  }

  const view = status ? statusPresentation(status) : null;

  return (
    <main className="phone connect-screen">
      <h1 className="phone-title">NDI Connect · test build</h1>
      <p className="phone-banner phone-banner--warn" role="note">
        <strong>Warning:</strong> proof-of-concept build. Connection to the desktop is <strong>not encrypted</strong>.
        Use it only on a controlled test network.
      </p>
      <p className="phone-text">
        Enter the <strong>Windows PC's address on your Wi-Fi</strong> (shown in the desktop app, such as
        192.168.1.50). Do <strong>not</strong> use 127.0.0.1 or localhost: on a phone that means the phone itself.
        {!native && " (Desktop-browser test mode: 127.0.0.1 is allowed here only for testing on the same computer.)"}
      </p>
      <div className="phone-field">
        <label className="phone-label" htmlFor="desktop-address">
          Desktop address
        </label>
        <input
          id="desktop-address"
          className="phone-input"
          value={text}
          inputMode="url"
          autoComplete="off"
          placeholder="192.168.1.50"
          aria-invalid={view?.invalidField ?? false}
          aria-describedby={view ? "desktop-address-status" : undefined}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <button className="phone-btn phone-btn--primary" onClick={() => void connect()} disabled={busy}>
        Continue
      </button>
      {view && (
        <p id="desktop-address-status" className={view.className} role={view.role}>
          {view.text}
        </p>
      )}
    </main>
  );
}
