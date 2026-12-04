interface DiagnosticsPanelProps {
  bridgeAvailable: boolean;
  pairingStatus: string;
  receiverActive: boolean;
  offerReceived: boolean;
  trackReceived: boolean;
  connectionState: string | null;
  iceConnectionState: string | null;
  signalingState: string | null;
  error: string | null;
  stats: { width: number; height: number; frames: number; readyState: number };
}

function Row({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  const tone = ok === undefined ? "" : ok ? " diag-value--ok" : " diag-value--wait";
  return (
    <div className="diag-row">
      <span className="diag-label">{label}</span>
      <span className={`diag-value mono${tone}`}>{value}</span>
    </div>
  );
}

export function DiagnosticsPanel({
  bridgeAvailable,
  pairingStatus,
  receiverActive,
  offerReceived,
  trackReceived,
  connectionState,
  iceConnectionState,
  signalingState,
  error,
  stats,
}: DiagnosticsPanelProps) {
  return (
    <section className="diagnostics">
      <h2 className="diag-title">Diagnostics</h2>
      <Row label="preload bridge" value={bridgeAvailable ? "available" : "missing"} ok={bridgeAvailable} />
      <Row label="pairing" value={pairingStatus} />
      <Row label="receiver" value={receiverActive ? "active" : "inactive"} ok={receiverActive} />
      <Row label="offer" value={offerReceived ? "received" : "none"} ok={offerReceived} />
      <Row label="remote track" value={trackReceived ? "received" : "none"} ok={trackReceived} />
      <Row label="connection" value={connectionState ?? "new"} />
      <Row label="ice" value={iceConnectionState ?? "new"} />
      <Row label="signaling" value={signalingState ?? "none"} />
      <Row
        label="video"
        value={`${stats.width}x${stats.height} frames=${stats.frames} ready=${stats.readyState}`}
        ok={stats.frames > 0}
      />
      {error && <p className="status status-error">{error}</p>}
    </section>
  );
}
