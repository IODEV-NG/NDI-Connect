import "./Phone.css";

interface PhoneDisconnectedProps {
  title: string;
  message: string;
  onPairAgain: () => void;
}

export function PhoneDisconnected({ title, message, onPairAgain }: PhoneDisconnectedProps) {
  return (
    <main className="phone phone--center" role="alert" aria-labelledby="gone-heading">
      <span className="phone-status-dot phone-status-dot--bad" aria-hidden="true" />
      <h1 id="gone-heading" className="phone-title">
        {title}
      </h1>
      <p className="phone-text">{message}</p>
      <button type="button" className="phone-btn phone-btn--primary" onClick={onPairAgain}>
        Pair again
      </button>
    </main>
  );
}

/** Wording for each way a session can end. */
export function describeEnd(reason: string, message: string): { title: string; message: string } {
  switch (reason) {
    case "desktop-left":
      return { title: "Desktop disconnected", message: "The desktop app closed or lost its connection. Pair again when it is back." };
    case "removed-by-desktop":
      return { title: "Disconnected by the desktop", message: "The operator disconnected this camera. Ask for a new code if this was a mistake." };
    case "connection-lost":
      return { title: "Connection lost", message: `${message} Check the phone is on the same Wi-Fi as the desktop, then pair again.` };
    default:
      return { title: "Disconnected", message };
  }
}
