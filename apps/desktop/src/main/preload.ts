import { contextBridge, ipcRenderer } from "electron";
import type { DesktopPairingState } from "./pairing-service";

export interface WebRtcSignalMessage {
  type: "offer" | "answer" | "ice" | "camera-stopped";
  from: string;
  to: string;
  sdp?: string;
  candidate?: unknown;
}

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object.
export interface ElectronAPI {
  // App info
  getAppInfo: () => Promise<{ name: string; version: string; isPackaged: boolean }>;
  getServerUrl: () => Promise<{ http: string; https: string; ws: string; wss: string }>;
  getDeviceId: () => Promise<string>;
  getDesktopId: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;

  // Camera / media
  getCameraPermissions: () => Promise<{ granted: boolean }>;
  startCamera: (constraints: MediaStreamConstraints) => Promise<{ stream: MediaStream | null; error?: string }>;
  stopCamera: () => Promise<{ ok: boolean }>;
  listVideoDevices: () => Promise<{ ok: boolean; devices?: MediaDeviceInfo[]; error?: string }>;

  // WebRTC negotiation (signaling stays owned by the main process)
  getIceServers: () => Promise<Array<{ urls: string | string[]; username?: string; credential?: string }>>;
  onWebRtcSignal: (callback: (signal: WebRtcSignalMessage) => void) => () => void;
  sendWebRtcAnswer: (sdp: string, peerId?: string) => Promise<{ ok: boolean; error?: string }>;
  sendWebRtcIce: (candidate: unknown, peerId?: string) => Promise<{ ok: boolean; error?: string }>;
  disconnectCamera: (peerId: string) => Promise<{ ok: boolean; error?: string }>;
  requestCameraQuality: (peerId: string, profile: "eco" | "standard" | "high") => Promise<{ ok: boolean; error?: string }>;

  // Environment
  getNetworkInfo: () => Promise<{
    addresses: string[];
    primary: string | null;
    httpPort: number;
    httpsPort: number | null;
    mobileUrl: string | null;
    secure: boolean;
    tlsWarning: string | null;
  }>;
  getSystemInfo: () => Promise<{
    mobileBundleWarning: string | null;
    hardwareAcceleration: boolean;
    maxCameras: number;
    platform: string;
    cpuCount: number;
    totalMemoryMb: number;
  }>;
  getPerformance: () => Promise<{ cpuPercent: number; memoryMb: number }>;

  // Pairing
  getPairingState: () => Promise<DesktopPairingState | null>;
  onPairingState: (callback: (state: DesktopPairingState) => void) => () => void;
  registerPairingCode: (code: string) => Promise<{ ok: boolean; error?: string }>;
  unregisterPairingCode: () => Promise<{ ok: boolean; error?: string }>;

  // Theme
  requestTheme: () => Promise<"dark" | "light">;
  setTheme: (theme: "dark" | "light") => Promise<void>;

  // Streaming
  updateStreamInfo: (info: { peerId: string; label: string; streamUrl: string }) => Promise<{ ok: boolean }>;
  closeStream: (peerId: string) => Promise<{ ok: boolean }>;
  watchStream: (peerId: string) => Promise<{ ok: boolean }>;

  // Window management
  getPreviewWindowPositions: () => Promise<Array<{ peerId: string; bounds: Electron.Rectangle }>>;
  setPreviewWindowPosition: (data: { peerId: string; bounds: Electron.Rectangle }) => Promise<{ ok: boolean }>;

  // Connection
  isOnline: () => boolean;
  onOnlineChange: (callback: (online: boolean) => void) => void;
  onDisconnectPeer: (callback: (peerId: string) => void) => () => void;
  onPeerJoined: (callback: (peer: { id: string; label: string; stream?: MediaStream }) => void) => () => void;
}

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => {
    callback(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const electronAPI: ElectronAPI = {
  getAppInfo: () => ipcRenderer.invoke("get-app-info"),
  getServerUrl: () => ipcRenderer.invoke("get-server-url"),
  getDeviceId: () => ipcRenderer.invoke("get-device-id"),
  getDesktopId: () => ipcRenderer.invoke("get-desktop-id"),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),

  getCameraPermissions: () => ipcRenderer.invoke("get-camera-permissions"),
  startCamera: async (constraints) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      return { stream };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      return { stream: null, error: errorMessage };
    }
  },
  stopCamera: async () => {
    return { ok: true };
  },
  listVideoDevices: async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices.filter((d) => d.kind === "videoinput");
      return { ok: true, devices: videoDevices };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },

  getIceServers: () => ipcRenderer.invoke("get-ice-servers"),
  onWebRtcSignal: (callback) => subscribe("webrtc-signal", callback),
  sendWebRtcAnswer: (sdp, peerId) => ipcRenderer.invoke("webrtc-send-answer", sdp, peerId),
  sendWebRtcIce: (candidate, peerId) => ipcRenderer.invoke("webrtc-send-ice", candidate, peerId),
  disconnectCamera: (peerId) => ipcRenderer.invoke("disconnect-camera", peerId),
  requestCameraQuality: (peerId, profile) => ipcRenderer.invoke("request-camera-quality", peerId, profile),

  getNetworkInfo: () => ipcRenderer.invoke("get-network-info"),
  getSystemInfo: () => ipcRenderer.invoke("get-system-info"),
  getPerformance: () => ipcRenderer.invoke("get-performance"),

  getPairingState: () => ipcRenderer.invoke("get-pairing-state"),
  onPairingState: (callback) => subscribe("pairing-state", callback),
  registerPairingCode: (code) => ipcRenderer.invoke("register-pairing-code", code),
  unregisterPairingCode: () => ipcRenderer.invoke("unregister-pairing-code"),

  requestTheme: () => ipcRenderer.invoke("request-theme"),
  setTheme: (theme) => ipcRenderer.invoke("set-theme", theme),

  updateStreamInfo: (info) => ipcRenderer.invoke("update-stream-info", info),
  closeStream: (peerId) => ipcRenderer.invoke("close-stream", peerId),
  watchStream: (peerId) => ipcRenderer.invoke("watch-stream", peerId),

  getPreviewWindowPositions: () => ipcRenderer.invoke("get-preview-window-positions"),
  setPreviewWindowPosition: (data) => ipcRenderer.invoke("set-preview-window-position", data),

  isOnline: () => navigator.onLine,
  onOnlineChange: (callback) => {
    window.addEventListener("online", () => callback(true));
    window.addEventListener("offline", () => callback(false));
  },
  onDisconnectPeer: (callback) => subscribe("peer-disconnected", callback),
  onPeerJoined: (callback) => subscribe("peer-joined", callback),
};

contextBridge.exposeInMainWorld("electronAPI", electronAPI);
console.log("[preload] bridge exposed");

// Type declaration for renderer process
declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
