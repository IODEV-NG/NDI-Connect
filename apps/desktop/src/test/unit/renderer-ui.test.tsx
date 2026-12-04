/**
 * UI state tests: render the real components to static markup and assert what
 * an operator would see in each state. No DOM or new dependencies: react-dom's
 * server renderer is already a desktop dependency.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildTiles,
  emptyRuntime,
  summarize,
  type CameraInfo,
  type CameraRuntime,
  type CameraStats,
  type RuntimeMap,
} from "../../renderer/cameraModel";
import { StatusBar, TopBar } from "../../renderer/Chrome";
import { CameraTile } from "../../renderer/CameraTile";
import { MultiviewGrid } from "../../renderer/MultiviewGrid";
import { signalingView } from "../../renderer/pairingView";
import { PreviewPanel } from "../../renderer/PreviewPanel";
import { PairingSection, SidePanel } from "../../renderer/SidePanel";
import { BridgeMissingView, LoadingView } from "../../renderer/StateViews";
import type { DesktopPairingState, NetworkInfo } from "../../renderer/env";

const NOW = 50_000;

const stats = (over: Partial<CameraStats> = {}): CameraStats => ({
  width: 960,
  height: 540,
  fps: 30,
  bitrateKbps: 1180,
  framesDecoded: 900,
  framesDropped: 0,
  dropRate: 0,
  lossRate: 0,
  jitterMs: 3,
  rttMs: 8,
  sampledAt: NOW,
  ...over,
});

const live = (peerId: string, over: Partial<CameraRuntime> = {}): CameraRuntime => ({
  ...emptyRuntime(peerId),
  offerReceived: true,
  trackReceived: true,
  connectionState: "connected",
  iceState: "connected",
  stats: stats(),
  lastFrameAt: NOW - 200,
  ...over,
});

const cam = (peerId: string, slot: number, over: Partial<CameraInfo> = {}): CameraInfo => ({
  peerId,
  name: `Phone ${slot}`,
  slot,
  connection: "connected",
  reservedUntil: null,
  ...over,
});

const pairing = (over: Partial<DesktopPairingState> = {}): DesktopPairingState => ({
  status: "waiting",
  desktopId: "desktop-1",
  sessionId: "s-1",
  pairingCode: "482913",
  expiresAt: NOW + 4 * 60_000,
  mobilePeerId: null,
  mobileName: null,
  lastError: null,
  cameras: [],
  maxCameras: 5,
  ...over,
});

const network: NetworkInfo = {
  addresses: ["192.168.1.20"],
  primary: "192.168.1.20",
  httpPort: 8080,
  httpsPort: 8443,
  mobileUrl: "https://192.168.1.20:8443",
  secure: true,
};

const hint = { code: "482913", url: "https://192.168.1.20:8443/?code=482913" };

function grid(cameras: CameraInfo[], runtimes: RuntimeMap, selectedId: string | null = null) {
  const tiles = buildTiles(cameras, runtimes, 5, NOW);
  return {
    tiles,
    html: renderToStaticMarkup(
      <MultiviewGrid tiles={tiles} streams={{}} selectedId={selectedId} hint={hint} onSelect={() => undefined} />
    ),
  };
}

// ----- empty / loading / error ---------------------------------------------

test("empty state: five free slots, each with pairing instructions", () => {
  const { html } = grid([], {});
  assert.equal((html.match(/data-status="empty"/g) ?? []).length, 5);
  for (const label of ["CAM 1", "CAM 2", "CAM 3", "CAM 4", "CAM 5"]) assert.match(html, new RegExp(label));
  assert.match(html, /Waiting for a camera/);
  assert.match(html, /482913/);
  assert.match(html, /192\.168\.1\.20:8443/);
});

test("loading and bridge-missing views", () => {
  assert.match(renderToStaticMarkup(<LoadingView />), /Loading pairing state/);
  const missing = renderToStaticMarkup(<BridgeMissingView />);
  assert.match(missing, /Desktop bridge unavailable/);
  assert.match(missing, /role="alert"/);
});

test("pairing panel states: registering, offline error, full, waiting with code, expired", () => {
  const render = (p: DesktopPairingState | null, now = NOW) =>
    renderToStaticMarkup(<PairingSection pairing={p} network={network} nowMs={now} />);

  assert.match(render(pairing({ status: "registering", pairingCode: null })), /Registering this desktop/);

  const offline = render(pairing({ status: "idle", pairingCode: null, lastError: "Disconnected from the signaling server." }));
  assert.match(offline, /Disconnected from the signaling server/);
  assert.match(offline, /role="alert"/);
  assert.match(render(null), /Not connected to the signaling server/);

  const ok = render(pairing());
  assert.match(ok, /482 913/);
  assert.match(ok, /Expires in 4:00/);
  assert.match(ok, /\?code=482913/);

  assert.match(render(pairing(), NOW + 10 * 60_000), /Code expired/);

  const full = render(
    pairing({
      status: "paired",
      cameras: [1, 2, 3, 4, 5].map((n) => cam(`c${n}`, n)),
    })
  );
  assert.match(full, /All 5 camera slots are in use/);
  assert.doesNotMatch(full, /482 913/);
});

// ----- live / transitional tile states -------------------------------------

test("live state: label, name, resolution, fps, bitrate, signal and LIVE tally", () => {
  const { html } = grid([cam("a", 1)], { a: live("a") });
  assert.match(html, /data-status="live"/);
  assert.match(html, /CAM 1/);
  assert.match(html, /Phone 1/);
  assert.match(html, /960×540/);
  assert.match(html, /30 fps/);
  assert.match(html, /1\.2 Mbps/);
  assert.match(html, /Signal: good/);
  assert.match(html, />LIVE</);
});

test("waiting, connecting, stalled, failed and reconnecting states render distinctly", () => {
  const cameras = [
    cam("w", 1),
    cam("c", 2),
    cam("s", 3),
    cam("f", 4),
    cam("r", 5, { connection: "reconnecting", reservedUntil: NOW + 12_000 }),
  ];
  const runtimes: RuntimeMap = {
    c: { ...emptyRuntime("c"), offerReceived: true },
    s: live("s", { lastFrameAt: NOW - 10_000 }),
    f: live("f", { iceState: "failed", error: "ICE failed" }),
  };
  const { html } = grid(cameras, runtimes);

  assert.match(html, /data-status="waiting"[\s\S]*?waiting for video/);
  assert.match(html, /data-status="connecting"/);
  assert.match(html, /data-status="stalled"/);
  assert.match(html, /No video frames/);
  assert.match(html, /data-status="failed"/);
  assert.match(html, /ICE failed/);
  assert.match(html, /data-status="reconnecting"/);
  assert.match(html, /Reconnecting · slot held 12s/);
});

test("selection marks exactly one tile", () => {
  const { html } = grid([cam("a", 1), cam("b", 2)], { a: live("a"), b: live("b") }, "b");
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-pressed="false"/g) ?? []).length, 1);
});

test("a compact tile hides the metrics footer", () => {
  const tile = buildTiles([cam("a", 1)], { a: live("a") }, 5, NOW)[0]!;
  const html = renderToStaticMarkup(
    <CameraTile tile={tile} stream={null} selected={false} compact onSelect={() => undefined} />
  );
  assert.doesNotMatch(html, /tile-foot/);
});

// ----- preview, side panel, chrome -----------------------------------------

test("preview panel shows detailed per-camera statistics", () => {
  const tile = buildTiles([cam("a", 2)], { a: live("a") }, 5, NOW)[1]!;
  const html = renderToStaticMarkup(
    <PreviewPanel tile={tile} stream={null} runtime={live("a")} onClose={() => undefined} />
  );
  assert.match(html, /CAM 2 preview/);
  assert.match(html, /Back to multiview/);
  assert.match(html, /Packet loss/);
  assert.match(html, /Frames decoded/);
  assert.match(html, />900</);
  assert.match(html, /connected/);
});

test("side panel lists cameras with quality choice and a disconnect button each", () => {
  const cameras = [cam("a", 1), cam("b", 2, { connection: "reconnecting", reservedUntil: NOW + 5000 })];
  const runtimes: RuntimeMap = { a: live("a") };
  const tiles = buildTiles(cameras, runtimes, 5, NOW);
  const html = renderToStaticMarkup(
    <SidePanel
      pairing={pairing({ status: "paired", cameras })}
      network={network}
      tiles={tiles}
      runtimes={runtimes}
      selectedId="a"
      nowMs={NOW}
      onSelect={() => undefined}
      onDisconnect={() => undefined}
      onProfile={() => undefined}
    />
  );
  assert.match(html, /2 \/ 5/);
  assert.equal((html.match(/>Disconnect</g) ?? []).length, 2);
  assert.match(html, /Standard · 540p/);
  assert.match(html, /Reconnecting · slot held 5s/);
  assert.match(html, /device--selected/);
});

test("side panel empty state", () => {
  const tiles = buildTiles([], {}, 5, NOW);
  const html = renderToStaticMarkup(
    <SidePanel
      pairing={pairing()}
      network={network}
      tiles={tiles}
      runtimes={{}}
      selectedId={null}
      nowMs={NOW}
      onSelect={() => undefined}
      onDisconnect={() => undefined}
      onProfile={() => undefined}
    />
  );
  assert.match(html, /No cameras connected yet/);
  assert.match(html, /0 \/ 5/);
});

test("top bar shows the connected-camera count, session, signaling and network", () => {
  const html = renderToStaticMarkup(
    <TopBar
      sessionId="s-7"
      cameraCount={3}
      maxCameras={5}
      signaling={signalingView("paired")}
      network={network}
    />
  );
  assert.match(html, /IODEV NDI Connect/);
  assert.match(html, /3 \/ 5/);
  assert.match(html, /3 of 5 cameras connected/);
  assert.match(html, /s-7/);
  assert.match(html, /Signaling connected/);
  assert.match(html, /192\.168\.1\.20 · secure/);

  const offline = renderToStaticMarkup(
    <TopBar sessionId={null} cameraCount={0} maxCameras={5} signaling={signalingView(null)} network={null} />
  );
  assert.match(offline, /0 \/ 5/);
  assert.match(offline, /Signaling offline/);
  assert.match(offline, /No local network/);
});

test("status bar surfaces warnings, performance and the software-decoding caution", () => {
  const tiles = buildTiles(
    [cam("a", 1), cam("b", 2)],
    { a: live("a"), b: live("b", { lastFrameAt: NOW - 20_000 }) },
    5,
    NOW
  );
  const summary = summarize(tiles, 5, true);
  const html = renderToStaticMarkup(
    <StatusBar
      summary={summary}
      performance={{ cpuPercent: 41.6, memoryMb: 812 }}
      system={{ hardwareAcceleration: false, maxCameras: 5, platform: "win32", cpuCount: 8, totalMemoryMb: 16000 }}
    />
  );
  assert.match(html, /Attention needed/);
  assert.match(html, /CAM 2 has stopped sending frames/);
  assert.match(html, /CPU 42% · 812 MB/);
  assert.match(html, /Decoding: software/);
  assert.match(html, /statusbar-caution/);
  assert.match(html, /1 live · 2 \/ 5 connected/);

  const healthy = renderToStaticMarkup(
    <StatusBar summary={summarize(buildTiles([], {}, 5, NOW), 5, true)} performance={null} system={null} />
  );
  assert.match(healthy, /Ready · waiting for cameras/);
  assert.match(healthy, /CPU —/);
});
