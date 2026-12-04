import { useCallback, useEffect, useMemo, useState } from "react";
import { buildTiles, summarize, type CameraInfo } from "./cameraModel";
import { StatusBar, TopBar } from "./Chrome";
import type { DesktopPairingState, NetworkInfo, PerformanceInfo, SystemInfo } from "./env";
import { MultiviewGrid } from "./MultiviewGrid";
import { signalingView } from "./pairingView";
import { PreviewPanel } from "./PreviewPanel";
import { SidePanel } from "./SidePanel";
import { BridgeMissingView, LoadingView } from "./StateViews";
import { useCameraRegistry } from "./useCameraRegistry";

const DEFAULT_MAX_CAMERAS = 5;

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function App() {
  const bridge = typeof window !== "undefined" ? window.electronAPI : undefined;

  const [pairing, setPairing] = useState<DesktopPairingState | null>(null);
  const [loading, setLoading] = useState(true);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [performance, setPerformance] = useState<PerformanceInfo | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    console.log(`[renderer] app mounted, bridge=${Boolean(bridge)}`);
  }, [bridge]);

  // The initial fetch covers events emitted before this window existed.
  useEffect(() => {
    if (!bridge) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    bridge
      .getPairingState()
      .then((state) => {
        if (!cancelled) {
          setPairing(state);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    const unsubscribe = bridge.onPairingState((state) => {
      setPairing(state);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    void bridge.getNetworkInfo?.().then(setNetwork).catch(() => undefined);
    void bridge.getSystemInfo?.().then(setSystem).catch(() => undefined);

    const poll = setInterval(() => {
      void bridge.getPerformance?.().then(setPerformance).catch(() => undefined);
      void bridge.getNetworkInfo?.().then(setNetwork).catch(() => undefined);
    }, 3000);
    void bridge.getPerformance?.().then(setPerformance).catch(() => undefined);
    return () => clearInterval(poll);
  }, [bridge]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const cameras: CameraInfo[] = useMemo(() => pairing?.cameras ?? [], [pairing?.cameras]);
  const registry = useCameraRegistry(bridge, cameras, !loading);

  const maxCameras = pairing?.maxCameras ?? system?.maxCameras ?? DEFAULT_MAX_CAMERAS;
  const tiles = useMemo(
    () => buildTiles(cameras, registry.runtimes, maxCameras, nowMs),
    [cameras, registry.runtimes, maxCameras, nowMs]
  );

  const signaling = signalingView(pairing?.status ?? null);
  const extraWarnings: string[] = [];
  if (system && !system.hardwareAcceleration && cameras.length >= 3) {
    extraWarnings.push("Software video decoding with several cameras — watch CPU load");
  }
  if (network?.tlsWarning) extraWarnings.push(network.tlsWarning);
  if (system?.mobileBundleWarning) extraWarnings.push(system.mobileBundleWarning);
  const summary = summarize(tiles, maxCameras, signaling.connected, extraWarnings);

  // A selection only makes sense while that camera still occupies a tile.
  const selectedTile = tiles.find((tile) => tile.peerId !== null && tile.peerId === selectedId) ?? null;
  useEffect(() => {
    if (selectedId !== null && selectedTile === null) setSelectedId(null);
  }, [selectedId, selectedTile]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleSelect = useCallback((peerId: string) => {
    setSelectedId((current) => (current === peerId ? null : peerId));
  }, []);

  const handleDisconnect = useCallback(
    (peerId: string) => {
      void bridge?.disconnectCamera?.(peerId);
    },
    [bridge]
  );

  if (loading) return <LoadingView />;
  if (!bridge) return <BridgeMissingView />;

  const hint = {
    code: pairing?.pairingCode ?? null,
    url: network?.mobileUrl ?? null,
  };

  return (
    <div className="shell">
      <TopBar
        sessionId={pairing?.sessionId ?? null}
        cameraCount={cameras.length}
        maxCameras={maxCameras}
        signaling={signaling}
        network={network}
      />

      <div className="workspace">
        <main className="stage" aria-label="Multiview">
          {selectedTile ? (
            <>
              <PreviewPanel
                tile={selectedTile}
                stream={selectedTile.peerId ? (registry.streams[selectedTile.peerId] ?? null) : null}
                runtime={selectedTile.peerId ? registry.runtimes[selectedTile.peerId] : undefined}
                onClose={() => setSelectedId(null)}
              />
              <MultiviewGrid
                tiles={tiles}
                streams={registry.streams}
                selectedId={selectedId}
                hint={hint}
                compact
                onSelect={handleSelect}
              />
            </>
          ) : (
            <MultiviewGrid
              tiles={tiles}
              streams={registry.streams}
              selectedId={selectedId}
              hint={hint}
              onSelect={handleSelect}
            />
          )}
        </main>

        <SidePanel
          pairing={pairing}
          network={network}
          tiles={tiles}
          runtimes={registry.runtimes}
          selectedId={selectedId}
          nowMs={nowMs}
          onSelect={handleSelect}
          onDisconnect={handleDisconnect}
          onProfile={registry.setProfile}
          onCopy={copyToClipboard}
        />
      </div>

      <StatusBar summary={summary} performance={performance} system={system} />
    </div>
  );
}
