export interface QualityStats {
  peerId: string;
  timestamp: number;
  rttMs?: number;
  packetLoss?: number;
  jitterMs?: number;
  fps?: number;
  bitrateKbps?: number;
  framesDropped?: number;
  width?: number;
  height?: number;
  availableOutgoingBitrate?: number;
}

export interface PairingCode {
  code: string;
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
}

export interface SessionPolledState {
  sessionId: string;
  pairingCode: string;
  registeredAt: number;
  lastHeartbeat: number;
  heartbeatCount: number;
  registrationState: "offline" | "online" | "pending";
  registrationStatus:
    | "unregistered"
    | "pending"
    | "registered"
    | "connected"
    | "disconnected"
    | "error";
  usedForPairing: boolean;
  receiverSessionId: string | null;
  mobilePeerId: string | null;
  cameraResource: unknown;
  connectedToSignaling: boolean;
  connectionAttemptCount: number;
  replayed: boolean;
  lastError: string | null;
  lastStatusMessage: string | null;
  lastUsedAsDesktop: "yes" | "no";
  lastUsedForReceiving: "yes" | "no";
  lastUsedForSending: "yes" | "no";
}

export interface IceCandidateInit {
  candidate: string | null;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment: string | null;
}

export type Role = "desktop" | "mobile";

export interface PeerInfo {
  id: string;
  role: Role;
  name?: string | undefined;
  sessionId: string;
  joinedAt: number;
}

export interface SignalingRegisterDesktop {
  readonly type: "register-desktop";
  readonly desktopId: string;
  readonly desktopName?: string | undefined;
  /**
   * The desktop registration credential. The server rejects registrations
   * without a valid one; it is never echoed back or logged.
   */
  readonly registrationKey?: string | undefined;
}

/**
 * Pairs a mobile with a desktop session. Exactly one credential is supplied:
 * a one-use `pairingCode`, or (for reconnects) `sessionId` + `resumeToken`.
 */
export interface SignalingPair {
  readonly type: "pair";
  readonly pairingCode?: string | undefined;
  readonly mobilePeerId: string;
  readonly mobileName?: string | undefined;
  /** Reconnect credentials, issued in `paired` and rotated on every resume. */
  readonly sessionId?: string | undefined;
  readonly resumeToken?: string | undefined;
}

export type PairErrorReason =
  | "invalid-code"
  | "expired-code"
  | "code-already-used"
  | "desktop-offline"
  | "already-paired"
  | "invalid-request"
  /** The desktop session already has its maximum number of cameras. */
  | "capacity-full"
  /** Too many failed attempts from this address; retry after `retryAfterMs`. */
  | "rate-limited"
  /** The resume credentials are unknown, expired, or do not match. */
  | "invalid-resume";

export interface SignalingOffer {
  readonly type: "offer";
  readonly from: string;
  readonly to: string;
  readonly sdp: string;
}

export interface SignalingAnswer {
  readonly type: "answer";
  readonly from: string;
  readonly to: string;
  readonly sdp: string;
}

export interface SignalingIce {
  readonly type: "ice";
  readonly from: string;
  readonly to: string;
  readonly candidate: unknown;
}

/**
 * A camera tells the desktop it deliberately stopped transmitting (the operator
 * tapped Stop). The camera stays paired and keeps its slot; only video ends.
 */
export interface SignalingCameraStop {
  readonly type: "camera-stop";
}

/** The desktop's view of {@link SignalingCameraStop}, addressed by the server. */
export interface SignalingCameraStopped {
  readonly type: "camera-stopped";
  readonly peerId: string;
  readonly slot?: number | undefined;
}

export interface SignalingQuality {
  readonly type: "quality";
  readonly from: string;
  readonly stats: QualityStats;
}

export interface SignalingDisconnectPeer {
  readonly type: "disconnect-peer";
  readonly peerId: string;
}

export interface SignalingError {
  readonly type: "error";
  readonly message: string;
}

export interface SignalingPairError {
  readonly type: "pair-error";
  readonly reason: PairErrorReason;
  readonly message?: string | undefined;
  readonly retryAfterMs?: number | undefined;
}

/** Desktop asks one specific mobile to use a different video profile. */
export interface SignalingQualityRequest {
  readonly type: "quality-request";
  readonly to: string;
  readonly profile: VideoProfileName;
}

export interface SignalingDesktopRegistered {
  readonly type: "desktop-registered";
  readonly sessionId: string;
  readonly desktopId: string;
  readonly pairingCode: string;
  readonly expiresAt: number;
  /** Cameras currently holding a slot (including reserved ones). */
  readonly cameraCount?: number | undefined;
  readonly maxCameras?: number | undefined;
}

export interface SignalingPaired {
  readonly type: "paired";
  readonly sessionId: string;
  readonly desktopPeerId: string;
  readonly mobilePeerId: string;
  readonly desktopName?: string | undefined;
  readonly mobileName?: string | undefined;
  /** Stable camera slot, 1..maxCameras ("CAM 1"). */
  readonly slot?: number | undefined;
  readonly cameraCount?: number | undefined;
  readonly maxCameras?: number | undefined;
  /** True when an existing slot was re-attached with a resume token. */
  readonly resumed?: boolean | undefined;
  /**
   * Secret reconnect credential. Only ever sent to the mobile it belongs to;
   * never present in the copy sent to the desktop. Must not be logged.
   */
  readonly resumeToken?: string | undefined;
}

export interface SignalingPeerLeft {
  readonly type: "peer-left";
  readonly peerId: string;
  readonly role: Role;
  readonly slot?: number | undefined;
  /** The slot is held for a reconnect until `reservedUntil` (epoch ms). */
  readonly reserved?: boolean | undefined;
  readonly reservedUntil?: number | undefined;
}

export type SignalingMessage =
  | SignalingRegisterDesktop
  | SignalingPair
  | SignalingOffer
  | SignalingAnswer
  | SignalingIce
  | SignalingQuality
  | SignalingCameraStop
  | SignalingCameraStopped
  | SignalingQualityRequest
  | SignalingDisconnectPeer
  | SignalingError
  | SignalingPairError
  | SignalingDesktopRegistered
  | SignalingPaired
  | SignalingPeerLeft;

export const DEFAULT_VIDEO = {
  width: 1280,
  height: 720,
  frameRate: 30,
  bitrateKbps: 2500,
} as const;

/**
 * Conservative per-camera video profiles for a shared LAN. "standard" is the
 * default for five simultaneous cameras. None of these is benchmarked on the
 * production machine yet; treat them as starting points, not guarantees.
 */
export type VideoProfileName = "eco" | "standard" | "high";

export interface VideoProfile {
  readonly name: VideoProfileName;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly maxBitrateKbps: number;
}

export const VIDEO_PROFILES: Readonly<Record<VideoProfileName, VideoProfile>> = {
  eco: { name: "eco", width: 640, height: 360, frameRate: 24, maxBitrateKbps: 600 },
  standard: { name: "standard", width: 960, height: 540, frameRate: 30, maxBitrateKbps: 1200 },
  high: { name: "high", width: 1280, height: 720, frameRate: 30, maxBitrateKbps: 2500 },
};

export const DEFAULT_VIDEO_PROFILE: VideoProfileName = "standard";

export function isVideoProfileName(value: unknown): value is VideoProfileName {
  return value === "eco" || value === "standard" || value === "high";
}

/** Number of simultaneous cameras one desktop session accepts by default. */
export const DEFAULT_MAX_CAMERAS = 5;
/** Hard ceiling for the configurable camera limit. */
export const MAX_CAMERAS_LIMIT = 16;
/** How long a dropped camera's slot is held for a reconnect. */
export const RECONNECT_GRACE_MS = 30_000;

/** Parses a camera limit from configuration; falls back to the default. */
export function parseMaxCameras(value: string | number | undefined | null): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MAX_CAMERAS;
  return Math.min(parsed, MAX_CAMERAS_LIMIT);
}

export const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
export const PAIRING_CODE_LENGTH = 6;
export const SESSION_TTL_MS = 30 * 60 * 1000;
export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 15000;
export const ttlMs = SESSION_TTL_MS;
export function now(): number {
  return Date.now();
}

/**
 * A uniformly random 6-digit code from the platform CSPRNG (WebCrypto exists in
 * Node and browsers). Rejection sampling removes modulo bias.
 */
export function generatePairingCode(): string {
  const limit = 4_294_000_000; // largest multiple of 1_000_000 below 2^32
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    globalThis.crypto.getRandomValues(buffer);
    value = buffer[0] ?? limit;
  } while (value >= limit);
  return (value % 1_000_000).toString().padStart(PAIRING_CODE_LENGTH, "0");
}

export function generateId(prefix = "p"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

/**
 * Structural stand-in for the browser RTCIceCandidate, so this helper can be
 * used from Node processes (Electron main) that do not include DOM typings.
 */
export interface IceCandidateLike {
  readonly candidate: string;
  readonly sdpMid: string | null;
  readonly sdpMLineIndex: number | null;
  readonly usernameFragment?: string | null;
}

export function iceCandidateToInit(candidate: IceCandidateLike): IceCandidateInit {
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment ?? null,
  };
}

export function parseIceCandidateInit(candidateStr: string): IceCandidateInit | null {
  try {
    const parsed = JSON.parse(candidateStr);
    if (parsed && typeof parsed === "object" && parsed.candidate) {
      return parsed as IceCandidateInit;
    }
  } catch {
    // Not JSON
  }
  return null;
}

export function buildSessionPolledState(params: {
  sessionId: string;
  pairingCode: string;
  registeredAt?: number;
  lastHeartbeat?: number;
  heartbeatCount?: number;
  registrationState?: SessionPolledState["registrationState"];
  registrationStatus?: SessionPolledState["registrationStatus"];
  usedForPairing?: boolean;
  receiverSessionId?: string | null;
  mobilePeerId?: string | null;
  cameraResource?: unknown;
  connectedToSignaling?: boolean;
  connectionAttemptCount?: number;
  replayed?: boolean;
  lastError?: string;
  lastStatusMessage?: string;
  lastUsedAsDesktop?: "yes" | "no";
  lastUsedForReceiving?: "yes" | "no";
  lastUsedForSending?: "yes" | "no";
}): SessionPolledState {
  const t = Date.now();
  return {
    sessionId: params.sessionId,
    pairingCode: params.pairingCode,
    registeredAt: params.registeredAt ?? t,
    lastHeartbeat: params.lastHeartbeat ?? t,
    heartbeatCount: params.heartbeatCount ?? 0,
    registrationState: params.registrationState ?? "offline",
    registrationStatus: params.registrationStatus ?? "unregistered",
    usedForPairing: params.usedForPairing ?? false,
    receiverSessionId: params.receiverSessionId ?? null,
    mobilePeerId: params.mobilePeerId ?? null,
    cameraResource: params.cameraResource ?? null,
    connectedToSignaling: params.connectedToSignaling ?? false,
    connectionAttemptCount: params.connectionAttemptCount ?? 0,
    replayed: params.replayed ?? false,
    lastError: params.lastError ?? null,
    lastStatusMessage: params.lastStatusMessage ?? null,
    lastUsedAsDesktop: params.lastUsedAsDesktop ?? "no",
    lastUsedForReceiving: params.lastUsedForReceiving ?? "no",
    lastUsedForSending: params.lastUsedForSending ?? "no",
  };
}

export function sessionsMatch(a: SessionPolledState, b: SessionPolledState): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.pairingCode === b.pairingCode &&
    a.registeredAt === b.registeredAt &&
    a.lastHeartbeat === b.lastHeartbeat &&
    a.heartbeatCount === b.heartbeatCount &&
    a.registrationState === b.registrationState &&
    a.registrationStatus === b.registrationStatus &&
    a.usedForPairing === b.usedForPairing &&
    a.receiverSessionId === b.receiverSessionId &&
    a.mobilePeerId === b.mobilePeerId &&
    a.connectedToSignaling === b.connectedToSignaling &&
    a.connectionAttemptCount === b.connectionAttemptCount &&
    a.replayed === b.replayed &&
    a.lastError === b.lastError &&
    a.lastStatusMessage === b.lastStatusMessage &&
    a.lastUsedAsDesktop === b.lastUsedAsDesktop &&
    a.lastUsedForReceiving === b.lastUsedForReceiving &&
    a.lastUsedForSending === b.lastUsedForSending
  );
}
