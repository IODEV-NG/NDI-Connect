import type { SignalQuality, TileModel } from "./cameraModel";
import { formatBitrate, formatFps } from "./cameraModel";
import { VideoSurface } from "./VideoSurface";

export interface PairHint {
  code: string | null;
  url: string | null;
}

interface CameraTileProps {
  tile: TileModel;
  stream: MediaStream | null;
  selected: boolean;
  /** Smaller tile used in the filmstrip beneath the large preview. */
  compact?: boolean;
  hint?: PairHint;
  onSelect: (peerId: string) => void;
}

const QUALITY_LABEL: Record<SignalQuality, string> = {
  none: "No signal data",
  good: "Signal: good",
  fair: "Signal: fair",
  poor: "Signal: poor",
};

export function QualityBars({ quality }: { quality: SignalQuality }) {
  const active = quality === "good" ? 3 : quality === "fair" ? 2 : quality === "poor" ? 1 : 0;
  return (
    <span className={`bars bars--${quality}`} role="img" aria-label={QUALITY_LABEL[quality]}>
      {[1, 2, 3].map((level) => (
        <i key={level} className={level <= active ? "bar bar--on" : "bar"} />
      ))}
    </span>
  );
}

export function CameraTile({ tile, stream, selected, compact = false, hint, onSelect }: CameraTileProps) {
  if (tile.kind === "empty") {
    return (
      <div className={`tile tile--empty${compact ? " tile--compact" : ""}`} data-status="empty">
        <div className="tile-head">
          <span className="tile-label">{tile.label}</span>
          <span className="tile-state tile-state--idle">{tile.statusLabel}</span>
        </div>
        <div className="tile-empty-body">
          {hint?.code ? (
            <>
              <p className="tile-empty-title">Waiting for a camera</p>
              {!compact && (
                <p className="tile-empty-text">
                  On the phone open <span className="mono">{hint.url ?? "the IODEV NDI Connect app"}</span>{" "}
                  and enter code <span className="mono strong">{hint.code}</span>.
                </p>
              )}
            </>
          ) : (
            <p className="tile-empty-title">Slot free</p>
          )}
        </div>
      </div>
    );
  }

  const showVideo = stream !== null && (tile.status === "live" || tile.status === "stalled");
  const peerId = tile.peerId ?? "";

  return (
    <button
      type="button"
      className={`tile tile--${tile.status}${selected ? " tile--selected" : ""}${compact ? " tile--compact" : ""}`}
      data-status={tile.status}
      aria-pressed={selected}
      aria-label={`${tile.label} ${tile.name ?? ""} — ${tile.statusLabel}`}
      onClick={() => onSelect(peerId)}
    >
      <div className="tile-head">
        <span className="tile-label">{tile.label}</span>
        {tile.name && !compact && <span className="tile-name">{tile.name}</span>}
        <span className={`tile-state tile-state--${tile.tone}`}>{tile.statusLabel}</span>
      </div>

      <div className="tile-screen">
        {showVideo ? (
          <VideoSurface stream={stream} />
        ) : (
          <div className="tile-placeholder">
            <span className={`dot dot--${tile.tone}`} />
            <span>{tile.detail ?? tile.statusLabel}</span>
          </div>
        )}
        {tile.status === "live" && <span className="tally">LIVE</span>}
      </div>

      {!compact && (
        <div className="tile-foot">
          <span className="metric">{tile.resolution ?? "—"}</span>
          <span className="metric">{formatFps(tile.fps)}</span>
          <span className="metric">{formatBitrate(tile.bitrateKbps)}</span>
          <QualityBars quality={tile.quality} />
        </div>
      )}
    </button>
  );
}
