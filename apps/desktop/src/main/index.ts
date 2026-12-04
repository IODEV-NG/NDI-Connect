import { app, BrowserWindow, ipcMain, powerSaveBlocker, shell, nativeTheme } from "electron";
import os from "node:os";
import { WebSocket } from "ws";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import https from "node:https";
import http from "node:http";
import { createRequire } from "node:module";
import { checkMobileBundle } from "./bundle-check";
import { startEmbeddedSignaling, type EmbeddedSignaling } from "./embedded-signaling";
import { resolveMobileDir } from "./paths";
import { createRequestListener, createStaticServer } from "./http";
import { certCoversHost, loadTls } from "./tls-config";
import {
  isVideoProfileName,
  parseMaxCameras,
  type IceCandidateInit,
} from "@iodev/shared";
import { installDiagLog } from "./diagnostics";
import { resolveDesktopSecret } from "./desktop-secret";
import { parseIceServers, type IceServerConfig } from "./ice-config";
import {
  createSignalingConnection,
  type SignalingConnection,
  type SignalingSocket,
} from "./signaling-connection";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Diagnostics: redirected stdout from Electron is buffered/dropped, so every
// main-process log line is mirrored synchronously to a timestamped file.
installDiagLog();

// App Nap / occlusion was throttling the main process to roughly one timer per
// 100 s, delaying inbound signaling and HTTP responses. These switches keep the
// process responsive while the window is behind other apps.
// The GPU process cannot initialize in this session and its repeated crash/
// retry cycle stalls the main event loop. Software rendering is sufficient for
// stream diagnostics.
//
// Hardware acceleration is OFF by default (the known-safe setting on the
// machines this was developed on). Setting IODEV_HW_ACCEL=1 opts in so GPU
// video decode can be benchmarked on the production computer. The default must
// not change until that benchmark has been done.
const hardwareAcceleration = process.env.IODEV_HW_ACCEL === "1";
if (!hardwareAcceleration) {
  app.disableHardwareAcceleration();
}

app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");

const isDev = !app.isPackaged;

// One source of truth for ICE: desktop renderer gets it over IPC, the mobile
// client reads it from GET /ice-config. Override with ICE_SERVERS (JSON array).
const iceServers: IceServerConfig[] = parseIceServers(process.env.ICE_SERVERS);

// Cameras one production session accepts. The signaling server enforces it; the
// desktop uses the same value to size the multiview until the server confirms.
const maxCameras = parseMaxCameras(process.env.MAX_CAMERAS);

let mainWindow: BrowserWindow | null = null;

// Static host for the built mobile app. The signaling server owns 8787.
let httpServer: http.Server | null = null;
let httpsServer: https.Server | null = null;
let httpsPort = 8443;
/** Names in the LAN certificate, or why HTTPS is off. Never key material. */
let tlsSans: string[] = [];
let tlsProblem: string | null = null;

// Pairing is a client of the signaling server. A packaged install hosts the
// server inside this process (no separate terminal or Node.js); in development
// it stays a separate process unless IODEV_EMBED_SIGNALING=1. An explicit
// SIGNALING_URL always means "use that external server".
let signalingConnection: SignalingConnection | null = null;
let embeddedSignaling: EmbeddedSignaling | null = null;
const wantEmbeddedSignaling =
  !process.env.SIGNALING_URL && (app.isPackaged || process.env.IODEV_EMBED_SIGNALING === "1");

// Where the mobile web app is served from (resources/mobile when packaged).
const mobileDir = resolveMobileDir({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  mainDir: __dirname,
});

// ---------------------------------------------------------------
// Legacy self-signed certificate generator. NOT USED: it needed the `selfsigned`
// package (not a dependency) and produced no SAN, so phones could never trust
// it. LAN HTTPS now uses an mkcert certificate stored outside the repo (see
// ./tls-config.ts and docs/HTTPS-LAN-SETUP.md). Kept only so history is intact.
// ---------------------------------------------------------------
export function setupCertificate(): { certPath: string; keyPath: string } | null {
  const userDataPath = app.getPath("userData");
  const certDir = join(userDataPath, "certs");
  const certPath = join(certDir, "cert.pem");
  const keyPath = join(certDir, "key.pem");

  if (!fs.existsSync(certDir)) {
    fs.mkdirSync(certDir, { recursive: true });
  }

  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    try {
      const selfsigned = require("selfsigned");
      const pems = selfsigned.generate(
        {
          key: { modulusLength: 2048 },
          cert: { days: 365 },
          subject: "/CN=localhost",
        },
        { Algorithm: "RSASSA-PKCS1-v1_5" }
      );
      fs.writeFileSync(certPath, pems.cert);
      fs.writeFileSync(keyPath, pems.private);
    } catch (err) {
      console.error("Failed to generate certificate:", err);
      return null;
    }
  }

  return { certPath, keyPath };
}

// Opt-in (IODEV_DEBUG_ICE=1): log full candidate lines, which contain LAN
// addresses. Off by default; for diagnosing connections that never form a pair.
const debugIce = process.env.IODEV_DEBUG_ICE === "1";

function describeCandidate(candidate: unknown): string {
  if (candidate === null || candidate === undefined) return "end-of-candidates";
  if (debugIce) return JSON.stringify(candidate);
  const text = (candidate as { candidate?: unknown }).candidate;
  if (typeof text !== "string" || text.length === 0) return "empty";
  const type = / typ (\w+)/.exec(text)?.[1] ?? "unknown";
  const protocol = /^candidate:\S+ \d+ (\w+)/.exec(text)?.[1]?.toLowerCase() ?? "?";
  return `${type} ${protocol}`;
}

// ---------------------------------------------------------------
// Signaling socket adapter
// ---------------------------------------------------------------
function createWebSocketAdapter(url: string): SignalingSocket {
  const ws = new WebSocket(url);

  return {
    get readyState() {
      return ws.readyState;
    },
    send: (data: string) => {
      ws.send(data);
    },
    close: () => {
      ws.close();
    },
    onOpen: (handler) => {
      ws.on("open", () => handler());
    },
    onMessage: (handler) => {
      ws.on("message", (data) => {
        const raw = String(data);
        try {
          const parsed = JSON.parse(raw) as { type?: string };
          console.log(`[signaling] recv ${parsed.type ?? "unknown"}`);
        } catch {
          console.log("[signaling] recv <unparseable>");
        }
        handler(raw);
      });
    },
    onError: (handler) => {
      ws.on("error", (error: Error) => handler(error.message));
    },
    onClose: (handler) => {
      ws.on("close", (code: number) => handler(code));
    },
  };
}

// ---------------------------------------------------------------
// Start servers + signaling client
// ---------------------------------------------------------------
async function startServers(): Promise<void[]> {
  const port = parseInt(process.env.PORT || "8080", 10);
  const host = process.env.HOST || "0.0.0.0";

  // HTTP stays on 8080 for localhost development. A phone needs HTTPS to use
  // its camera over the LAN, so the same handler is also served on 8443 when a
  // certificate is available (see docs/HTTPS-LAN-SETUP.md).
  httpServer = createStaticServer(port, host, iceServers, mobileDir);
  httpServer.on("error", (error) => {
    console.error(`[main] HTTP server error on port ${port}:`, error);
  });

  const tlsResult = loadTls(process.env, os.homedir());
  httpsPort = parseInt(process.env.HTTPS_PORT || "8443", 10);
  if (tlsResult.ok) {
    tlsSans = tlsResult.tls.sans;
    try {
      httpsServer = https.createServer(
        { key: tlsResult.tls.key, cert: tlsResult.tls.cert },
        createRequestListener(httpsPort, host, iceServers, mobileDir)
      );
      httpsServer.on("error", (error) => {
        // A bad HTTPS port must never take the desktop app down with it.
        console.error(`[main] HTTPS server error on port ${httpsPort}:`, error);
        httpsServer = null;
      });
    } catch (error) {
      console.error("[main] Failed to create HTTPS server:", error);
      httpsServer = null;
    }
  } else {
    tlsProblem = tlsResult.reason;
    console.log(`[main] HTTPS disabled: ${tlsResult.reason}`);
  }

  if (wantEmbeddedSignaling) {
    try {
      embeddedSignaling = await startEmbeddedSignaling({
        port: parseInt(process.env.SIGNALING_PORT || "8787", 10),
        host,
        wssPort: parseInt(process.env.WSS_PORT || "8788", 10),
        maxCameras,
        tls: tlsResult.ok ? { key: tlsResult.tls.key, cert: tlsResult.tls.cert } : null,
        log: (message) => console.log(message),
      });
    } catch (error) {
      // Typically the port is taken (another server, or a previous copy still
      // shutting down). Fall back to talking to whatever listens there.
      console.error(
        `[main] Embedded signaling could not start: ${(error as Error).message}. ` +
          "Falling back to an external signaling server."
      );
      embeddedSignaling = null;
    }
  }

  connectToSignaling();

  const httpSrv = httpServer;
  const listenPromises: Array<Promise<void>> = [
    new Promise<void>((resolve) => {
      httpSrv.once("error", () => resolve());
      httpSrv.listen(port, host, () => {
        console.log(`[main] HTTP listening on ${host}:${port}`);
        resolve();
      });
    }),
  ];

  const httpsSrv = httpsServer;
  if (httpsSrv) {
    listenPromises.push(
      new Promise<void>((resolve) => {
        httpsSrv.once("error", () => resolve());
        httpsSrv.listen(httpsPort, host, () => {
          console.log(`[main] HTTPS listening on ${host}:${httpsPort}`);
          resolve();
        });
      })
    );
  }

  return Promise.all(listenPromises);
}

function connectToSignaling(): void {
  if (signalingConnection) {
    return;
  }

  const desktopId = process.env.DESKTOP_ID || "desktop-local";
  const desktopName = process.env.DESKTOP_NAME || "IODEV NDI Connect";
  const url = embeddedSignaling
    ? `ws://127.0.0.1:${embeddedSignaling.port}/signaling`
    : process.env.SIGNALING_URL || "ws://127.0.0.1:8787/signaling";

  // Embedded: a per-launch secret held only in memory. External: the shared
  // secret file (or DESKTOP_SECRET). Never logged or sent to the renderer.
  const secret: { ok: true; secret: string } | { ok: false; reason: string } = embeddedSignaling
    ? { ok: true, secret: embeddedSignaling.secret }
    : resolveDesktopSecret(process.env, os.homedir());
  if (!secret.ok) {
    console.warn(`[pairing] ${secret.reason}`);
  }

  signalingConnection = createSignalingConnection({
    url,
    desktopId,
    desktopName,
    maxCameras,
    ...(secret.ok ? { registrationKey: secret.secret } : {}),
    createSocket: createWebSocketAdapter,
    onStateChange: (state) => {
      mainWindow?.webContents.send("pairing-state", state);

      if (state.status === "waiting" && state.pairingCode) {
        const expires = new Date(state.expiresAt ?? 0).toLocaleTimeString();
        console.log(`[pairing] Waiting for a camera (code expires ${expires})`);
      }
      if (state.status === "error" && state.lastError) {
        console.warn(`[pairing] ${state.lastError}`);
      }
    },
    onPaired: (info) => {
      console.log(`[pairing] Paired with ${info.mobilePeerId}`);
      mainWindow?.webContents.send("peer-joined", {
        id: info.mobilePeerId,
        label: info.mobileName ?? "Mobile camera",
      });
    },
    onSignal: (signal) => {
      // Candidate TYPE only (host/srflx/relay): enough to explain a connection
      // that never gets a usable candidate, without logging any address.
      const detail =
        signal.type === "ice"
          ? ` (${describeCandidate(signal.candidate)})`
          : "";
      console.log(`[pairing] signal ${signal.type} from ${signal.from}${detail}`);
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("webrtc-signal", signal);
    },
    onMobileLeft: (peerId) => {
      console.log(`[pairing] Mobile ${peerId} disconnected`);
      mainWindow?.webContents.send("peer-disconnected", peerId);
    },
    log: (message) => console.log(message),
  });

  signalingConnection.start();
}

// ---------------------------------------------------------------
// IPC Handlers
// ---------------------------------------------------------------
ipcMain.handle("get-app-info", () => ({
  name: "IODEV NDI Connect",
  version: "1.0.0",
  isPackaged: app.isPackaged,
}));
ipcMain.handle("get-server-url", () => ({
  http: "http://localhost:8080",
  https: "https://localhost:8080",
  ws: "ws://localhost:8787/signaling",
  wss: "wss://localhost:8787/signaling",
}));
ipcMain.handle("get-device-id", () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
ipcMain.handle("get-desktop-id", () => process.env.DESKTOP_ID || "desktop-local");
ipcMain.handle("get-pairing-state", () => signalingConnection?.getState() ?? null);
ipcMain.handle("get-ice-servers", () => iceServers);

// Negotiation is addressed to one camera at a time; the signaling connection
// refuses an unaddressed send while several cameras are live, and these
// handlers never expose arbitrary socket access.
function validPeerId(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length > 0 && value.length <= 64);
}

ipcMain.handle("webrtc-send-answer", (_event, sdp: unknown, peerId?: unknown) => {
  if (typeof sdp !== "string" || sdp.trim().length === 0) {
    return { ok: false, error: "An SDP answer is required." };
  }
  if (!validPeerId(peerId)) {
    return { ok: false, error: "Invalid camera id." };
  }
  if (!signalingConnection) {
    return { ok: false, error: "Not connected to the signaling server." };
  }
  return signalingConnection.sendAnswer(sdp, peerId)
    ? { ok: true }
    : { ok: false, error: "That camera is not connected." };
});

ipcMain.handle("webrtc-send-ice", (_event, candidate: unknown, peerId?: unknown) => {
  if (candidate !== null && (typeof candidate !== "object" || Array.isArray(candidate))) {
    return { ok: false, error: "An ICE candidate is required." };
  }
  if (!validPeerId(peerId)) {
    return { ok: false, error: "Invalid camera id." };
  }
  if (!signalingConnection) {
    return { ok: false, error: "Not connected to the signaling server." };
  }
  const sent = signalingConnection.sendIce(candidate as IceCandidateInit, peerId);
  console.log(`[ipc] send-ice to ${peerId ?? "(sole camera)"} (${describeCandidate(candidate)}) -> ${sent ? "sent" : "REFUSED"}`);
  return sent ? { ok: true } : { ok: false, error: "That camera is not connected." };
});

ipcMain.handle("disconnect-camera", (_event, peerId: unknown) => {
  if (typeof peerId !== "string" || !validPeerId(peerId) || !signalingConnection) {
    return { ok: false, error: "Invalid camera id." };
  }
  return signalingConnection.disconnectCamera(peerId)
    ? { ok: true }
    : { ok: false, error: "That camera is not connected." };
});

ipcMain.handle("request-camera-quality", (_event, peerId: unknown, profile: unknown) => {
  if (typeof peerId !== "string" || !validPeerId(peerId) || !isVideoProfileName(profile)) {
    return { ok: false, error: "Invalid camera or profile." };
  }
  if (!signalingConnection) {
    return { ok: false, error: "Not connected to the signaling server." };
  }
  return signalingConnection.requestQuality(peerId, profile)
    ? { ok: true }
    : { ok: false, error: "That camera is not connected." };
});

// Where phones should connect. Addresses are read from the OS, never hard-coded.
ipcMain.handle("get-network-info", () => {
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  const primary = addresses[0] ?? null;
  const httpPort = parseInt(process.env.PORT || "8080", 10);
  const secure = httpsServer !== null && httpsServer.listening;

  // The phone validates the certificate against the address it connects to, so
  // an address missing from the certificate means the phone will refuse it.
  let tlsWarning: string | null = null;
  if (secure && primary && !certCoversHost(tlsSans, primary)) {
    tlsWarning = `The HTTPS certificate does not include ${primary}. Run "pnpm certs:dev" again so phones can trust this address.`;
  } else if (!secure && tlsProblem) {
    tlsWarning = `Phone camera access needs HTTPS, which is off: ${tlsProblem}`;
  }

  return {
    addresses,
    primary,
    httpPort,
    httpsPort: secure ? httpsPort : null,
    mobileUrl: primary ? (secure ? `https://${primary}:${httpsPort}` : `http://${primary}:${httpPort}`) : null,
    secure,
    tlsWarning,
  };
});

ipcMain.handle("get-system-info", () => ({
  mobileBundleWarning: checkMobileBundle(
    mobileDir,
    join(__dirname, "..", "..", "..", "mobile", "dist")
  ).message,
  hardwareAcceleration,
  maxCameras,
  platform: process.platform,
  cpuCount: os.cpus().length,
  totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
}));

ipcMain.handle("get-performance", () => {
  const metrics = app.getAppMetrics();
  return {
    cpuPercent: Math.round(
      metrics.reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0) * 10
    ) / 10,
    memoryMb: Math.round(
      metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024
    ),
  };
});
ipcMain.handle("get-camera-permissions", () => ({ granted: true }));
ipcMain.handle("open-external", (_event, url: string) => shell.openExternal(url));
ipcMain.handle("request-theme", () => (nativeTheme.shouldUseDarkColors ? "dark" : "light"));
ipcMain.handle("set-theme", (_event, theme: "dark" | "light") => {
  nativeTheme.themeSource = theme;
});

// Pairing codes are issued and validated by the signaling server; these legacy
// renderer calls must not report a success that never happened.
ipcMain.handle("register-pairing-code", () => ({
  ok: false,
  error: "Pairing codes are issued by the signaling server.",
}));
ipcMain.handle("unregister-pairing-code", () => ({
  ok: false,
  error: "Pairing codes are managed by the signaling server.",
}));

// Video transport is not part of this build.
ipcMain.handle("update-stream-info", () => ({
  ok: false,
  error: "Video previews are not available in this build.",
}));
ipcMain.handle("close-stream", () => ({
  ok: false,
  error: "Video previews are not available in this build.",
}));
ipcMain.handle("watch-stream", () => ({
  ok: false,
  error: "Video previews are not available in this build.",
}));
ipcMain.handle("get-preview-window-positions", () => []);
ipcMain.handle("set-preview-window-position", () => ({
  ok: false,
  error: "Video previews are not available in this build.",
}));

// ---------------------------------------------------------------
// Window Management
// ---------------------------------------------------------------
function createMainWindow(): BrowserWindow {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "IODEV NDI Connect",
    // Diagnostic build: the window is shown explicitly, never hidden/minimized.
    show: true,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      preload: join(__dirname, "..", "preload", "preload.js"),
    },
  });

  console.log(`[main] window created (visible=${mainWindow.isVisible()})`);

  mainWindow.webContents.on("did-finish-load", () => {
    console.log("[main] renderer finished loading");
  });
  mainWindow.webContents.on("console-message", (event) => {
    const { level, message, lineNumber } = event as unknown as {
      level: string;
      message: string;
      lineNumber: number;
    };
    console.log(`[web:${level}] ${message} (line ${lineNumber})`);
  });
  mainWindow.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`[main] preload error ${preloadPath}: ${error.message}`);
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error(`[main] renderer failed to load ${url} (${code} ${description})`);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[main] renderer process gone: ${details.reason} (exit ${details.exitCode})`);
  });
  mainWindow.on("unresponsive", () => console.error("[main] window unresponsive"));

  mainWindow.on("closed", () => {
    console.log("[main] window closed");
    mainWindow = null;
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devUrl) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  }

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  return mainWindow;
}

// ---------------------------------------------------------------
// Application Lifecycle
// ---------------------------------------------------------------
app.whenReady().then(async () => {
  // A second launch must not start servers or windows; it only focuses the first.
  if (!gotTheLock) return;
  console.log("[main] app ready");
  if (process.platform === "win32") {
    // Needed for correct taskbar grouping and shortcuts on Windows.
    app.setAppUserModelId("ng.iodev.ndiconnect");
  }
  await startServers();
  createMainWindow();

  // Proves the Node event loop is alive while the window is being driven.
  app.focus({ steal: true });
  mainWindow?.focus();
  app.dock?.show();

  // macOS App Nap suspended the main process after ~40 s in the background,
  // which froze signaling and HTTP. Keep the app exempt while it runs.
  powerSaveBlocker.start("prevent-app-suspension");

  const heartbeat = setInterval(() => console.log(`[main] heartbeat ${Date.now()}`), 10_000);
  heartbeat.unref?.();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// Orderly shutdown: stop pairing, then close every listener (including idle
// keep-alive and WebSocket connections) so the ports are free immediately.
let shuttingDown = false;

async function shutdownServices(): Promise<void> {
  signalingConnection?.stop();
  signalingConnection = null;

  const closeHttp = (server: http.Server | https.Server | null) =>
    new Promise<void>((resolve) => {
      if (!server || !server.listening) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  const servers = [httpServer, httpsServer];
  httpServer = null;
  httpsServer = null;

  const embedded = embeddedSignaling;
  embeddedSignaling = null;
  await Promise.all([...servers.map(closeHttp), embedded?.stop()]);
}

app.on("before-quit", (event) => {
  if (shuttingDown) return;
  shuttingDown = true;
  event.preventDefault();

  // Never let a stuck socket keep the app alive.
  const forced = setTimeout(() => app.exit(0), 5000);
  forced.unref?.();
  shutdownServices()
    .catch((error) => console.error("[main] shutdown error:", error))
    .finally(() => {
      console.log("[main] shutdown complete");
      clearTimeout(forced);
      // app.quit() here re-enters the quit flow and, with a window open, can
      // leave the process alive; everything is already closed, so exit.
      app.exit(0);
    });
});

// Ctrl+C / `kill` / the Windows shutdown path all take the same orderly route.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => app.quit());
}

// Prevent multiple instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}
