import type { TileModel } from "./cameraModel";
import { formatBitrate, formatFps, shortId, type CameraRuntime } from "./cameraModel";
import { QualityBars } from "./CameraTile";
import { VideoSurface } from "./VideoSurface";

interface PreviewPanelProps {
  tile: TileModel;
  stream: MediaStream | null;
  runtime: CameraRuntime | undefined;
  onClose: () => void;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value mono">{value}</span>
    </div>
  );
}

export function PreviewPanel({ tile, stream, runtime, onClose }: PreviewPanelProps) {
  const stats = runtime?.stats ?? null;
  const showVideo = stream !== null && (tile.status === "live" || tile.status === "stalled");

  return (
    <section className="preview" aria-label={`${tile.label} preview`}>
      <header className="preview-head">
        <span className="tile-label">{tile.label}</span>
        {tile.name && <span className="tile-name">{tile.name}</span>}
        <span className={`tile-state tile-state--${tile.tone}`}>{tile.statusLabel}</span>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Back to multiview
        </button>
      </header>

      <div className="preview-screen">
        {showVideo ? (
          <VideoSurface stream={stream} className="video video--contain" />
        ) : (
          <div className="tile-placeholder tile-placeholder--large">
            <span className={`dot dot--${tile.tone}`} />
            <span>{tile.detail ?? tile.statusLabel}</span>
          </div>
        )}
        {tile.status === "live" && <span className="tally">LIVE</span>}
      </div>

      <div className="preview-stats">
        <Stat label="Resolution" value={tile.resolution ?? "—"} />
        <Stat label="Frame rate" value={formatFps(tile.fps)} />
        <Stat label="Bitrate" value={formatBitrate(tile.bitrateKbps)} />
        <Stat label="Packet loss" value={stats ? `${(stats.lossRate * 100).toFixed(1)}%` : "—"} />
        <Stat label="Jitter" value={stats ? `${stats.jitterMs.toFixed(0)} ms` : "—"} />
        <Stat label="Round trip" value={stats?.rttMs != null ? `${stats.rttMs.toFixed(0)} ms` : "—"} />
        <Stat label="Frames decoded" value={stats ? String(stats.framesDecoded) : "—"} />
        <Stat label="Dropped" value={stats ? String(stats.framesDropped) : "—"} />
        <Stat label="Connection" value={runtime?.connectionState ?? "—"} />
        <Stat label="ICE" value={runtime?.iceState ?? "—"} />
        <Stat label="Peer" value={tile.peerId ? shortId(tile.peerId) : "—"} />
        <div className="stat">
          <span className="stat-label">Signal</span>
          <QualityBars quality={tile.quality} />
        </div>
      </div>
    </section>
  );
}
