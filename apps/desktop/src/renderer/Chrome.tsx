import type { SystemSummary, Tone } from "./cameraModel";
import { formatBitrate } from "./cameraModel";
import type { NetworkInfo, PerformanceInfo, SystemInfo } from "./env";
import type { SignalingView } from "./pairingView";

function Dot({ tone }: { tone: Tone }) {
  return <span className={`dot dot--${tone}`} aria-hidden="true" />;
}

interface TopBarProps {
  sessionId: string | null;
  cameraCount: number;
  maxCameras: number;
  signaling: SignalingView;
  network: NetworkInfo | null;
}

export function TopBar({ sessionId, cameraCount, maxCameras, signaling, network }: TopBarProps) {
  const networkLabel = network?.primary
    ? `${network.primary}${network.secure ? " · secure" : ""}`
    : "No local network";
  const networkTone: Tone = network?.primary ? "ok" : "warn";

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <span className="brand-name">IODEV NDI Connect</span>
      </div>

      <div className="topbar-item" title="Production session">
        <span className="topbar-label">Session</span>
        <span className="mono">{sessionId ?? "—"}</span>
      </div>

      <div className="topbar-item topbar-count" role="status" aria-label={`${cameraCount} of ${maxCameras} cameras connected`}>
        <span className="topbar-label">Cameras</span>
        <span className="count mono">
          {cameraCount} / {maxCameras}
        </span>
      </div>

      <div className="topbar-item topbar-spacer" />

      <div className="topbar-item" role="status">
        <Dot tone={signaling.tone} />
        <span>{signaling.label}</span>
      </div>
      <div className="topbar-item" title="Local network address phones connect to">
        <Dot tone={networkTone} />
        <span className="mono">{networkLabel}</span>
      </div>
    </header>
  );
}

interface StatusBarProps {
  summary: SystemSummary;
  performance: PerformanceInfo | null;
  system: SystemInfo | null;
}

export function StatusBar({ summary, performance, system }: StatusBarProps) {
  const first = summary.warnings[0];
  const more = summary.warnings.length - 1;

  return (
    <footer className="statusbar">
      <span className="statusbar-item" role="status">
        <Dot tone={summary.level} />
        <strong>{summary.headline}</strong>
        <span className="muted mono">
          {summary.liveCount} live · {summary.cameraCount} / {summary.maxCameras} connected
        </span>
      </span>

      {first && (
        <span className="statusbar-item statusbar-warning" role="alert">
          ⚠ {first}
          {more > 0 ? ` (+${more} more)` : ""}
        </span>
      )}

      <span className="statusbar-spacer" />

      <span className="statusbar-item mono" title="Total video received from all cameras">
        In {formatBitrate(Math.round(summary.totalBitrateKbps))}
      </span>
      <span className="statusbar-item mono" title="This app's CPU and memory use">
        {performance ? `CPU ${performance.cpuPercent.toFixed(0)}% · ${performance.memoryMb} MB` : "CPU —"}
      </span>
      <span
        className={`statusbar-item${system && !system.hardwareAcceleration ? " statusbar-caution" : ""}`}
        title="Software decoding uses more CPU with several cameras. Set IODEV_HW_ACCEL=1 to try hardware decoding."
      >
        Decoding: {system ? (system.hardwareAcceleration ? "hardware" : "software") : "—"}
      </span>
    </footer>
  );
}
