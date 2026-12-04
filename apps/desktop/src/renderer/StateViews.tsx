/** Full-window states shown before the multiview can run. */

export function LoadingView() {
  return (
    <main className="state" role="status" aria-live="polite">
      <h1 className="state-title">IODEV NDI Connect</h1>
      <p className="muted">Loading pairing state…</p>
    </main>
  );
}

export function BridgeMissingView() {
  return (
    <main className="state" role="alert">
      <h1 className="state-title">IODEV NDI Connect</h1>
      <p className="notice notice--bad">Desktop bridge unavailable</p>
      <p className="muted">This window must run inside the Electron application.</p>
    </main>
  );
}
