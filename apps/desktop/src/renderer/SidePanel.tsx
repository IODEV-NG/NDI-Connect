import { useState } from "react";
import type { RuntimeMap, TileModel } from "./cameraModel";
import { formatBitrate, formatFps, shortId } from "./cameraModel";
import { QualityBars } from "./CameraTile";
import type { DesktopPairingState, NetworkInfo, VideoProfileId } from "./env";
import { buildConnectUrl, formatRemaining, groupCode } from "./pairingView";

interface SidePanelProps {
  pairing: DesktopPairingState | null;
  network: NetworkInfo | null;
  tiles: readonly TileModel[];
  runtimes: RuntimeMap;
  selectedId: string | null;
  nowMs: number;
  onSelect: (peerId: string) => void;
  onDisconnect: (peerId: string) => void;
  onProfile: (peerId: string, profile: VideoProfileId) => void;
  onCopy?: (text: string) => Promise<boolean>;
}

const PROFILE_OPTIONS: ReadonlyArray<{ id: VideoProfileId; label: string }> = [
  { id: "eco", label: "Eco · 360p" },
  { id: "standard", label: "Standard · 540p" },
  { id: "high", label: "High · 720p" },
];

export function PairingSection({
  pairing,
  network,
  nowMs,
  onCopy,
}: Pick<SidePanelProps, "pairing" | "network" | "nowMs" | "onCopy">) {
  const [copied, setCopied] = useState(false);

  const status = pairing?.status ?? "idle";
  const cameraCount = pairing?.cameras.length ?? 0;
  const maxCameras = pairing?.maxCameras ?? 5;
  const full = cameraCount >= maxCameras;
  const code = pairing?.pairingCode ?? null;
  const url = buildConnectUrl(network?.mobileUrl ?? null, code);
  const remainingMs = pairing?.expiresAt ? pairing.expiresAt - nowMs : 0;
  const expired = code !== null && remainingMs <= 0;

  async function copy(): Promise<void> {
    if (!url || !onCopy) return;
    const ok = await onCopy(url);
    setCopied(ok);
    if (ok) setTimeout(() => setCopied(false), 1500);
  }

  let body;
  if (status === "registering") {
    body = <p className="muted">Registering this desktop with the signaling server…</p>;
  } else if (status === "idle" || status === "error" || !pairing) {
    body = (
      <p className="notice notice--bad" role="alert">
        {pairing?.lastError ?? "Not connected to the signaling server."} Reconnecting automatically.
      </p>
    );
  } else if (full) {
    body = (
      <p className="notice notice--warn">
        All {maxCameras} camera slots are in use. Disconnect a camera to pair another.
      </p>
    );
  } else if (code) {
    body = (
      <>
        <p className="code" aria-label={`Pairing code ${code}`}>
          {groupCode(code)}
        </p>
        <p className={expired ? "notice notice--warn" : "muted"}>
          {expired ? "Code expired — a new one is being issued." : `Expires in ${formatRemaining(remainingMs)}`}
        </p>
        <div className="field">
          <span className="field-label">Open on the phone</span>
          <span className="url mono" data-testid="connect-url">
            {url ?? "Connect this computer to a network to get a phone address."}
          </span>
          {url && onCopy && (
            <button type="button" className="btn" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy address"}
            </button>
          )}
        </div>
        <p className="muted small">The code works once. Each camera gets its own new code.</p>
      </>
    );
  } else {
    body = <p className="muted">Waiting for the server to issue a pairing code…</p>;
  }

  return (
    <section className="panel" aria-labelledby="pair-title">
      <h2 id="pair-title" className="panel-title">
        Pair a camera
      </h2>
      {body}
    </section>
  );
}

export function SidePanel(props: SidePanelProps) {
  const { pairing, tiles, runtimes, selectedId, onSelect, onDisconnect, onProfile } = props;
  const cameras = tiles.filter((tile) => tile.kind === "camera");
  const maxCameras = pairing?.maxCameras ?? tiles.length;

  return (
    <aside className="side" aria-label="Pairing and cameras">
      <PairingSection {...props} />

      <section className="panel panel--grow" aria-labelledby="devices-title">
        <h2 id="devices-title" className="panel-title">
          Cameras <span className="panel-count mono">{cameras.length} / {maxCameras}</span>
        </h2>

        {cameras.length === 0 ? (
          <p className="muted">No cameras connected yet.</p>
        ) : (
          <ul className="devices">
            {cameras.map((tile) => {
              const runtime = tile.peerId ? runtimes[tile.peerId] : undefined;
              const peerId = tile.peerId ?? "";
              return (
                <li
                  key={peerId}
                  className={`device${peerId === selectedId ? " device--selected" : ""}`}
                  data-status={tile.status}
                >
                  <button type="button" className="device-main" onClick={() => onSelect(peerId)}>
                    <span className="device-top">
                      <span className="tile-label">{tile.label}</span>
                      <span className="device-name">{tile.name ?? "Camera"}</span>
                      <QualityBars quality={tile.quality} />
                    </span>
                    <span className={`tile-state tile-state--${tile.tone}`}>{tile.statusLabel}</span>
                    <span className="device-meta mono">
                      {tile.resolution ?? "—"} · {formatFps(tile.fps)} · {formatBitrate(tile.bitrateKbps)}
                    </span>
                    <span className="device-meta mono">
                      {shortId(peerId)} · ice {runtime?.iceState ?? "—"}
                    </span>
                    {(tile.detail || runtime?.error) && tile.status === "failed" && (
                      <span className="notice notice--bad small" role="alert">
                        {runtime?.error ?? tile.detail}
                      </span>
                    )}
                  </button>
                  <div className="device-actions">
                    <label className="select-wrap">
                      <span className="sr-only">Video quality for {tile.label}</span>
                      <select
                        value={tile.profile ?? "standard"}
                        onChange={(event) => onProfile(peerId, event.target.value as VideoProfileId)}
                        disabled={tile.status === "reconnecting"}
                      >
                        {PROFILE_OPTIONS.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="btn btn--danger" onClick={() => onDisconnect(peerId)}>
                      Disconnect
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}
