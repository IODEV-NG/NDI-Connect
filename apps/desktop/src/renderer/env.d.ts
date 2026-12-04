export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface DesktopCameraInfo {
  peerId: string;
  name: string | null;
  slot: number | null;
  connection: "connected" | "reconnecting";
  reservedUntil: number | null;
}

export interface DesktopPairingState {
  status: "idle" | "registering" | "waiting" | "paired" | "error";
  desktopId: string;
  sessionId: string | null;
  pairingCode: string | null;
  expiresAt: number | null;
  /** Mirror of the most recently paired live camera (single-camera consumers). */
  mobilePeerId: string | null;
  mobileName: string | null;
  lastError: string | null;
  cameras: DesktopCameraInfo[];
  maxCameras: number;
}

export interface WebRtcSignal {
  type: "offer" | "answer" | "ice";
  from: string;
  to: string;
  sdp?: string;
  candidate?: unknown;
}

export interface NetworkInfo {
  addresses: string[];
  primary: string | null;
  httpPort: number;
  httpsPort: number | null;
  /** Base URL a phone should open, e.g. https://192.168.1.20:8443 */
  mobileUrl: string | null;
  secure: boolean;
  /** Why phone camera access may not work (certificate missing or not covering the LAN IP). */
  tlsWarning?: string | null;
}

export interface SystemInfo {
  /** Set when phones would be served an old or missing mobile build. */
  mobileBundleWarning?: string | null;
  hardwareAcceleration: boolean;
  maxCameras: number;
  platform: string;
  cpuCount: number;
  totalMemoryMb: number;
}

export interface PerformanceInfo {
  cpuPercent: number;
  memoryMb: number;
}

export type VideoProfileId = "eco" | "standard" | "high";

export interface PairingBridge {
  getPairingState: () => Promise<DesktopPairingState | null>;
  onPairingState: (callback: (state: DesktopPairingState) => void) => () => void;
  onPeerJoined: (callback: (peer: { id: string; label: string }) => void) => () => void;
  onDisconnectPeer: (callback: (peerId: string) => void) => () => void;
  getIceServers: () => Promise<IceServerConfig[]>;
  onWebRtcSignal: (callback: (signal: WebRtcSignal) => void) => () => void;
  sendWebRtcAnswer: (sdp: string, peerId?: string) => Promise<{ ok: boolean; error?: string }>;
  sendWebRtcIce: (candidate: unknown, peerId?: string) => Promise<{ ok: boolean; error?: string }>;
  disconnectCamera?: (peerId: string) => Promise<{ ok: boolean; error?: string }>;
  requestCameraQuality?: (
    peerId: string,
    profile: VideoProfileId
  ) => Promise<{ ok: boolean; error?: string }>;
  getNetworkInfo?: () => Promise<NetworkInfo>;
  getSystemInfo?: () => Promise<SystemInfo>;
  getPerformance?: () => Promise<PerformanceInfo>;
}

declare global {
  interface Window {
    electronAPI?: PairingBridge;
    /**
     * Read-only diagnostics for the simulation harness and support: per-camera
     * connection state and decoded-frame counters. Contains no secrets.
     */
    __iodevDiagnostics?: () => Array<{
      peerId: string;
      connectionState: string | null;
      iceState: string | null;
      framesDecoded: number;
      iceApplied: number;
      iceRejected: number;
      iceSent: number;
      iceSendFailed: number;
      lastIceError: string | null;
      width: number;
      height: number;
      fps: number;
      bitrateKbps: number;
    }>;
  }
}
