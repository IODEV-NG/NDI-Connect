import { WebSocketServer, WebSocket } from "ws";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type {
  PeerInfo,
  QualityStats,
  SignalingMessage,
  SignalingPairError,
} from "@iodev/shared";
import {
  DEFAULT_MAX_CAMERAS,
  MAX_CAMERAS_LIMIT,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
  RECONNECT_GRACE_MS,
  isVideoProfileName,
  now,
  ttlMs,
} from "@iodev/shared";

export interface SignalingServerOptions {
  port?: number;
  host?: string;
  signalingPath?: string;
  handleHealth?: boolean;
  /** Lifetime of an issued pairing code. Defaults to PAIRING_CODE_TTL_MS. */
  pairingCodeTtlMs?: number;
  /** Cameras one desktop session accepts at once. Defaults to 5 (max 16). */
  maxCameras?: number;
  /** How long a dropped camera's slot is reserved for a reconnect. */
  reconnectGraceMs?: number;
  /** Idle time after which a session without liveness proof is expired. */
  sessionTtlMs?: number;
  /** Interval between WebSocket pings. Defaults to 15 s. */
  heartbeatIntervalMs?: number;
  /** Failed pairing attempts allowed per address within the window. */
  pairFailureLimit?: number;
  pairFailureWindowMs?: number;
  /**
   * The credential a desktop must present to register. When omitted a random
   * one is generated that nobody knows, so registration fails closed. Never
   * logged.
   */
  desktopSecret?: string;
  /** Injectable clock (epoch ms) so liveness rules can be tested deterministically. */
  clock?: () => number;
  /**
   * An already-created TLS server. When given, the same signaling service is
   * also served over WSS on it; sessions are shared with the plain listener.
   */
  secureServer?: HttpsServer | HttpServer;
  onPeerJoined?: (info: PeerInfo) => void;
  onPeerLeft?: (peerId: string) => void;
  onQualityReport?: (peerId: string, stats: QualityStats) => void;
}

/** One camera's place in a desktop session. */
export interface MobileSlot {
  peerId: string;
  name: string | null;
  /** Null while the slot is reserved for a reconnect. */
  ws: WebSocket | null;
  /** Stable 1-based camera number. */
  slot: number;
  /** SHA-256 of the current resume token; the token itself is never stored. */
  tokenHash: Buffer;
  /** Epoch ms until which a dropped camera may resume; null while connected. */
  reservedUntil: number | null;
  joinedAt: number;
}

/**
 * A desktop session. The signaling server is the single authority for pairing
 * codes: codes are issued here, expire here, are consumed here.
 */
export interface Session {
  id: string;
  desktopId: string;
  desktopName: string | null;
  desktopWs: WebSocket | null;
  mobiles: Map<string, MobileSlot>;
  pairingCode: string;
  codeExpiresAt: number;
  createdAt: number;
  lastActiveAt: number;
}

export interface SignalingServerControls {
  /** Runs one heartbeat round: terminates silent sockets, pings the rest. */
  heartbeatTick(): void;
  /** Runs one maintenance sweep: session expiry, reservations, code rotation. */
  sweep(): void;
  stats(): { sessions: number; cameras: number; reservedCameras: number };
  /** Sockets pinged by the last heartbeat round that have not answered yet. */
  awaitingPong(): number;
}

export const DEFAULT_SIGNALING_PATH = "/signaling";
export const DEFAULT_HEALTH_PATH = "/health";

/** Largest SDP body accepted from a peer. */
export const MAX_SDP_LENGTH = 256 * 1024;
/** Largest single ICE candidate string accepted from a peer. */
export const MAX_CANDIDATE_LENGTH = 4 * 1024;
/** Largest raw WebSocket frame the server will parse. */
export const MAX_SIGNALING_MESSAGE_BYTES = 512 * 1024;

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_PAIR_FAILURE_LIMIT = 8;
export const DEFAULT_PAIR_FAILURE_WINDOW_MS = 60_000;

/** How long a consumed or expired code keeps its specific error message. */
const RETIRED_CODE_MEMORY_MS = 10 * 60 * 1000;
const MAX_PEER_ID_LENGTH = 64;
const MAX_NAME_LENGTH = 40;
const MAX_TOKEN_LENGTH = 128;
const PEER_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

const controlsByServer = new WeakMap<WebSocketServer, SignalingServerControls>();

/** Test/ops hook: manual access to the heartbeat and maintenance loops. */
export function getServerControls(server: WebSocketServer): SignalingServerControls {
  const controls = controlsByServer.get(server);
  if (!controls) {
    throw new Error("Not a signaling server created by createSignalingServer");
  }
  return controls;
}

function isOpen(ws: WebSocket | null): ws is WebSocket {
  return ws !== null && ws.readyState === WebSocket.OPEN;
}

function send(ws: WebSocket | null, message: SignalingMessage): void {
  if (isOpen(ws)) {
    ws.send(JSON.stringify(message));
  }
}

function sendError(ws: WebSocket, message: string): void {
  send(ws, { type: "error", message });
}

function sendPairError(
  ws: WebSocket,
  reason: SignalingPairError["reason"],
  message?: string,
  retryAfterMs?: number
): void {
  send(ws, { type: "pair-error", reason, message, retryAfterMs });
}

function isValidPairingCode(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === PAIRING_CODE_LENGTH &&
    /^\d+$/.test(value)
  );
}

/** 6 digits from the Node CSPRNG (uniform, no modulo bias). */
function newPairingCode(): string {
  return randomInt(0, 10 ** PAIRING_CODE_LENGTH).toString().padStart(PAIRING_CODE_LENGTH, "0");
}

const MAX_REGISTRATION_KEY_LENGTH = 256;

function newResumeToken(): string {
  return randomBytes(32).toString("base64url");
}

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function tokenMatches(token: string, expectedHash: Buffer): boolean {
  return timingSafeEqual(hashToken(token), expectedHash);
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, MAX_NAME_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

interface SocketMeta {
  alive: boolean;
  address: string;
}

interface Binding {
  session: Session;
  role: "desktop" | "mobile";
  /** The peer id this socket authenticated as. */
  peerId: string;
}

export function createSignalingServer(options?: SignalingServerOptions): WebSocketServer {
  const port = options?.port ?? 8787;
  const host = options?.host ?? "0.0.0.0";
  const signalingPath = options?.signalingPath ?? DEFAULT_SIGNALING_PATH;
  const handleHealth = options?.handleHealth ?? true;
  const codeTtlMs = options?.pairingCodeTtlMs ?? PAIRING_CODE_TTL_MS;
  const maxCameras = Math.min(
    Math.max(1, Math.floor(options?.maxCameras ?? DEFAULT_MAX_CAMERAS)),
    MAX_CAMERAS_LIMIT
  );
  const graceMs = options?.reconnectGraceMs ?? RECONNECT_GRACE_MS;
  const sessionTtlMs = options?.sessionTtlMs ?? ttlMs;
  const heartbeatMs = options?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const failureLimit = options?.pairFailureLimit ?? DEFAULT_PAIR_FAILURE_LIMIT;
  const failureWindowMs = options?.pairFailureWindowMs ?? DEFAULT_PAIR_FAILURE_WINDOW_MS;
  const clock = options?.clock ?? now;
  const desktopSecretHash = hashToken(options?.desktopSecret ?? randomBytes(32).toString("base64url"));

  const wss = new WebSocketServer({ port, host, maxPayload: MAX_SIGNALING_MESSAGE_BYTES });
  const secureWss = options?.secureServer
    ? new WebSocketServer({
        server: options.secureServer,
        maxPayload: MAX_SIGNALING_MESSAGE_BYTES,
      })
    : null;

  const sessions = new Map<string, Session>();
  const sessionsByDesktopId = new Map<string, Session>();
  const sessionsByCode = new Map<string, Session>();
  /** peerId -> session, including cameras whose slot is only reserved. */
  const sessionsByMobilePeerId = new Map<string, Session>();
  const retiredCodes = new Map<string, { reason: "used" | "expired"; until: number }>();
  const bindings = new Map<WebSocket, Binding>();
  const socketMeta = new WeakMap<WebSocket, SocketMeta>();
  const failures = new Map<string, number[]>();

  let nextSessionSeq = 1;

  // ----- Pairing-attempt rate limiting ------------------------------------

  function recentFailures(address: string): number[] {
    const cutoff = clock() - failureWindowMs;
    const recent = (failures.get(address) ?? []).filter((at) => at > cutoff);
    if (recent.length > 0) {
      failures.set(address, recent);
    } else {
      failures.delete(address);
    }
    return recent;
  }

  /** Milliseconds until another attempt is allowed; 0 when not limited. */
  function retryAfterMs(address: string): number {
    const recent = recentFailures(address);
    if (recent.length < failureLimit) return 0;
    const oldest = recent[0] ?? clock();
    return Math.max(1, oldest + failureWindowMs - clock());
  }

  function recordFailure(address: string): void {
    const recent = recentFailures(address);
    recent.push(clock());
    failures.set(address, recent);
  }

  // ----- Session helpers ---------------------------------------------------

  function counts(session: Session): { cameraCount: number; maxCameras: number } {
    return { cameraCount: session.mobiles.size, maxCameras };
  }

  function retireCode(session: Session, reason: "used" | "expired"): void {
    if (!session.pairingCode) return;
    sessionsByCode.delete(session.pairingCode);
    retiredCodes.set(session.pairingCode, {
      reason,
      until: clock() + RETIRED_CODE_MEMORY_MS,
    });
  }

  function issuePairingCode(session: Session, retiredAs: "used" | "expired" = "used"): void {
    retireCode(session, retiredAs);

    let code = newPairingCode();
    let attempts = 0;
    while ((sessionsByCode.has(code) || retiredCodes.has(code)) && attempts < 100) {
      code = newPairingCode();
      attempts += 1;
    }

    session.pairingCode = code;
    session.codeExpiresAt = clock() + codeTtlMs;
    // Rotating a code is server housekeeping, not proof the peers are alive,
    // so it must never refresh lastActiveAt.
    sessionsByCode.set(code, session);
  }

  function sendDesktopRegistered(session: Session): void {
    send(session.desktopWs, {
      type: "desktop-registered",
      sessionId: session.id,
      desktopId: session.desktopId,
      pairingCode: session.pairingCode,
      expiresAt: session.codeExpiresAt,
      ...counts(session),
    });
  }

  function desktopPeerInfo(session: Session): PeerInfo {
    return {
      id: session.desktopId,
      role: "desktop",
      name: session.desktopName ?? undefined,
      sessionId: session.id,
      joinedAt: session.createdAt,
    };
  }

  function mobilePeerInfo(session: Session, slot: MobileSlot): PeerInfo {
    return {
      id: slot.peerId,
      role: "mobile",
      name: slot.name ?? undefined,
      sessionId: session.id,
      joinedAt: slot.joinedAt,
    };
  }

  function touch(session: Session): void {
    session.lastActiveAt = clock();
  }

  function lowestFreeSlot(session: Session): number {
    const used = new Set([...session.mobiles.values()].map((entry) => entry.slot));
    for (let candidate = 1; candidate <= maxCameras; candidate += 1) {
      if (!used.has(candidate)) return candidate;
    }
    return maxCameras + 1;
  }

  /** Removes one camera completely. Other cameras are never touched. */
  function removeMobile(session: Session, peerId: string, notifyDesktop: boolean): void {
    const entry = session.mobiles.get(peerId);
    if (!entry) return;

    session.mobiles.delete(peerId);
    sessionsByMobilePeerId.delete(peerId);
    if (entry.ws) {
      bindings.delete(entry.ws);
    }

    options?.onPeerLeft?.(peerId);

    if (notifyDesktop) {
      send(session.desktopWs, {
        type: "peer-left",
        peerId,
        role: "mobile",
        slot: entry.slot,
        reserved: false,
      });
      // The freed slot changes the camera count the desktop displays.
      sendDesktopRegistered(session);
    }
  }

  function destroySession(session: Session): void {
    sessions.delete(session.id);
    if (sessionsByDesktopId.get(session.desktopId) === session) {
      sessionsByDesktopId.delete(session.desktopId);
    }
    if (sessionsByCode.get(session.pairingCode) === session) {
      sessionsByCode.delete(session.pairingCode);
    }
    for (const [peerId, entry] of session.mobiles) {
      sessionsByMobilePeerId.delete(peerId);
      if (entry.ws) bindings.delete(entry.ws);
    }
    if (session.desktopWs) {
      bindings.delete(session.desktopWs);
    }
  }

  function detachDesktop(session: Session): WebSocket[] {
    const mobileSockets: WebSocket[] = [];
    const peerIds = [...session.mobiles.keys()];

    for (const entry of session.mobiles.values()) {
      if (isOpen(entry.ws)) {
        send(entry.ws, { type: "peer-left", peerId: session.desktopId, role: "desktop" });
        mobileSockets.push(entry.ws);
      }
    }

    destroySession(session);
    for (const peerId of peerIds) {
      options?.onPeerLeft?.(peerId);
    }
    options?.onPeerLeft?.(session.desktopId);
    return mobileSockets;
  }

  /**
   * A camera's socket dropped. Its slot stays reserved for `graceMs` so the
   * phone can resume; the desktop is told so it can show "reconnecting".
   */
  function reserveMobile(session: Session, entry: MobileSlot): void {
    if (entry.ws) {
      bindings.delete(entry.ws);
    }
    entry.ws = null;
    entry.reservedUntil = clock() + graceMs;

    send(session.desktopWs, {
      type: "peer-left",
      peerId: entry.peerId,
      role: "mobile",
      slot: entry.slot,
      reserved: true,
      reservedUntil: entry.reservedUntil,
    });
    options?.onPeerLeft?.(entry.peerId);
  }

  // ----- Registration and pairing -----------------------------------------

  function registerDesktop(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "register-desktop" }>
  ): void {
    const desktopId = typeof msg.desktopId === "string" ? msg.desktopId.trim() : "";
    if (!desktopId) {
      sendError(ws, "desktopId is required");
      return;
    }
    // A camera (or an already registered desktop) can never register as a
    // desktop: identity is fixed when the socket first authenticates.
    if (bindings.has(ws)) {
      sendError(ws, "Socket is already registered");
      return;
    }

    // The credential is checked before anything else can change, so an
    // unauthenticated client has no effect on a live desktop or its cameras.
    const address = socketMeta.get(ws)?.address ?? "unknown";
    const guardKey = `register:${address}`;
    const wait = retryAfterMs(guardKey);
    const key = msg.registrationKey;
    const authorized =
      wait === 0 &&
      typeof key === "string" &&
      key.length > 0 &&
      key.length <= MAX_REGISTRATION_KEY_LENGTH &&
      tokenMatches(key, desktopSecretHash);
    if (!authorized) {
      if (wait === 0) recordFailure(guardKey);
      sendError(ws, "Desktop registration rejected");
      ws.close(4003, "Desktop registration rejected");
      return;
    }

    // A second socket for the same desktop replaces the previous one. The old
    // session is torn down first so no stale code or mobile peer survives.
    const previous = sessionsByDesktopId.get(desktopId);
    if (previous) {
      const previousWs = previous.desktopWs;
      detachDesktop(previous);
      if (isOpen(previousWs) && previousWs !== ws) {
        previousWs.close(4001, "Replaced by a newer desktop connection");
      }
    }

    const sessionId = `s-${nextSessionSeq++}`;
    const session: Session = {
      id: sessionId,
      desktopId,
      desktopName: cleanName(msg.desktopName),
      desktopWs: ws,
      mobiles: new Map(),
      pairingCode: "",
      codeExpiresAt: 0,
      createdAt: clock(),
      lastActiveAt: clock(),
    };

    sessions.set(sessionId, session);
    sessionsByDesktopId.set(desktopId, session);
    bindings.set(ws, { session, role: "desktop", peerId: desktopId });
    issuePairingCode(session);

    sendDesktopRegistered(session);
    options?.onPeerJoined?.(desktopPeerInfo(session));
  }

  /** Binds `ws` as the camera `peerId` and announces it to both sides. */
  function attachMobile(
    session: Session,
    ws: WebSocket,
    peerId: string,
    name: string | null,
    resumed: boolean
  ): void {
    const existing = session.mobiles.get(peerId);
    if (existing?.ws && existing.ws !== ws) {
      // The same camera came back on a new socket: the old one is stale.
      const stale = existing.ws;
      bindings.delete(stale);
      existing.ws = null;
      if (isOpen(stale)) stale.close(4002, "Replaced by a newer connection");
    }

    const token = newResumeToken();
    const entry: MobileSlot = {
      peerId,
      name: name ?? existing?.name ?? null,
      ws,
      slot: existing?.slot ?? lowestFreeSlot(session),
      tokenHash: hashToken(token),
      reservedUntil: null,
      joinedAt: existing?.joinedAt ?? clock(),
    };

    session.mobiles.set(peerId, entry);
    sessionsByMobilePeerId.set(peerId, session);
    bindings.set(ws, { session, role: "mobile", peerId });
    touch(session);

    const base = {
      type: "paired" as const,
      sessionId: session.id,
      desktopPeerId: session.desktopId,
      mobilePeerId: peerId,
      desktopName: session.desktopName ?? undefined,
      mobileName: entry.name ?? undefined,
      slot: entry.slot,
      resumed,
      ...counts(session),
    };

    // The token only ever goes to the camera it belongs to.
    send(ws, { ...base, resumeToken: token });
    send(session.desktopWs, base);
    options?.onPeerJoined?.(mobilePeerInfo(session, entry));

    if (!resumed) {
      // One-use codes: every successful pairing rotates the code.
      issuePairingCode(session, "used");
      sendDesktopRegistered(session);
    }
  }

  function pairWithCode(
    ws: WebSocket,
    address: string,
    peerId: string,
    msg: Extract<SignalingMessage, { type: "pair" }>
  ): void {
    if (!isValidPairingCode(msg.pairingCode)) {
      sendPairError(ws, "invalid-request", "pairingCode must be 6 digits");
      return;
    }
    const code = msg.pairingCode;

    const session = sessionsByCode.get(code);
    if (!session) {
      recordFailure(address);
      const retired = retiredCodes.get(code);
      if (retired && retired.until > clock()) {
        if (retired.reason === "expired") {
          sendPairError(ws, "expired-code", "This pairing code has expired");
        } else {
          sendPairError(ws, "code-already-used", "This pairing code has already been used");
        }
        return;
      }
      sendPairError(ws, "invalid-code", "Invalid pairing code");
      return;
    }

    if (session.codeExpiresAt <= clock()) {
      recordFailure(address);
      issuePairingCode(session, "expired");
      sendDesktopRegistered(session);
      sendPairError(ws, "expired-code", "This pairing code has expired");
      return;
    }

    if (!isOpen(session.desktopWs)) {
      sendPairError(ws, "desktop-offline", "The desktop is no longer connected");
      return;
    }

    const boundElsewhere = sessionsByMobilePeerId.get(peerId);
    if (boundElsewhere && boundElsewhere !== session) {
      sendPairError(ws, "already-paired", "This device is already paired to another desktop");
      return;
    }

    // A camera reusing its own peer id replaces itself instead of taking a
    // second slot; anything else needs a free slot.
    if (!session.mobiles.has(peerId) && session.mobiles.size >= maxCameras) {
      sendPairError(
        ws,
        "capacity-full",
        `This desktop already has ${maxCameras} cameras connected`
      );
      return;
    }

    attachMobile(session, ws, peerId, cleanName(msg.mobileName), false);
  }

  function pairWithResume(
    ws: WebSocket,
    address: string,
    peerId: string,
    msg: Extract<SignalingMessage, { type: "pair" }>
  ): void {
    const token = msg.resumeToken;
    const sessionId = msg.sessionId;
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > MAX_TOKEN_LENGTH ||
      typeof sessionId !== "string"
    ) {
      sendPairError(ws, "invalid-request", "sessionId and resumeToken are required");
      return;
    }

    const session = sessionsByMobilePeerId.get(peerId);
    const entry = session?.mobiles.get(peerId);
    const valid =
      session !== undefined &&
      entry !== undefined &&
      session.id === sessionId &&
      tokenMatches(token, entry.tokenHash) &&
      (entry.reservedUntil === null || entry.reservedUntil > clock());

    // One generic answer: nothing reveals which part of the credential failed.
    if (!valid || !session) {
      recordFailure(address);
      sendPairError(ws, "invalid-resume", "These reconnect credentials are not valid");
      return;
    }

    if (!isOpen(session.desktopWs)) {
      sendPairError(ws, "desktop-offline", "The desktop is no longer connected");
      return;
    }

    attachMobile(session, ws, peerId, null, true);
  }

  function pair(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "pair" }>
  ): void {
    const address = socketMeta.get(ws)?.address ?? "unknown";

    const wait = retryAfterMs(address);
    if (wait > 0) {
      sendPairError(ws, "rate-limited", "Too many failed attempts. Try again shortly.", wait);
      return;
    }

    const peerId = typeof msg.mobilePeerId === "string" ? msg.mobilePeerId.trim() : "";
    if (!peerId) {
      sendPairError(ws, "invalid-request", "mobilePeerId is required");
      return;
    }
    if (peerId.length > MAX_PEER_ID_LENGTH || !PEER_ID_PATTERN.test(peerId)) {
      sendPairError(ws, "invalid-request", "mobilePeerId is malformed");
      return;
    }

    if (bindings.has(ws)) {
      sendPairError(ws, "already-paired", "This connection is already registered");
      return;
    }

    if (msg.resumeToken !== undefined) {
      pairWithResume(ws, address, peerId, msg);
    } else {
      pairWithCode(ws, address, peerId, msg);
    }
  }

  // ----- Relay -------------------------------------------------------------

  function relayQuality(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "quality" }>
  ): void {
    const binding = bindings.get(ws);
    if (!binding) {
      sendError(ws, "Not registered");
      return;
    }
    if (binding.role !== "mobile") {
      sendError(ws, "Only a camera can report quality");
      return;
    }
    const desktopWs = binding.session.desktopWs;
    if (!isOpen(desktopWs)) {
      sendError(ws, "Peer not connected");
      return;
    }

    touch(binding.session);
    const stats = { ...(msg.stats ?? {}), peerId: binding.peerId } as QualityStats;
    send(desktopWs, { type: "quality", from: binding.peerId, stats });
    options?.onQualityReport?.(binding.peerId, stats);
  }

  /**
   * A camera announces a deliberate Stop. Identity comes from the socket, so a
   * camera can only ever stop itself, and nothing else in the session changes.
   */
  function relayCameraStop(ws: WebSocket): void {
    const binding = bindings.get(ws);
    if (!binding) {
      sendError(ws, "Not registered");
      return;
    }
    if (binding.role !== "mobile") {
      sendError(ws, "Only a camera can stop its video");
      return;
    }
    const entry = binding.session.mobiles.get(binding.peerId);
    if (!entry) return;
    touch(binding.session);
    send(binding.session.desktopWs, {
      type: "camera-stopped",
      peerId: entry.peerId,
      slot: entry.slot,
    });
  }

  function relayQualityRequest(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "quality-request" }>
  ): void {
    const binding = bindings.get(ws);
    if (!binding) {
      sendError(ws, "Not registered");
      return;
    }
    if (binding.role !== "desktop") {
      sendError(ws, "Only the desktop can request a quality change");
      return;
    }
    if (!isVideoProfileName(msg.profile)) {
      sendError(ws, "profile is not supported");
      return;
    }
    const target = typeof msg.to === "string" ? binding.session.mobiles.get(msg.to) : undefined;
    if (!target) {
      sendError(ws, "Message is addressed to a different peer");
      return;
    }
    if (!isOpen(target.ws)) {
      sendError(ws, "Peer not connected");
      return;
    }
    touch(binding.session);
    send(target.ws, { type: "quality-request", to: target.peerId, profile: msg.profile });
  }

  /**
   * Ends one camera. From the desktop it names the camera in `peerId`; from a
   * mobile it always means that mobile itself. Either way only that single
   * camera is removed; the session and every other camera keep running.
   */
  function relayDisconnect(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "disconnect-peer" }>
  ): void {
    const binding = bindings.get(ws);
    if (!binding) {
      sendError(ws, "Not registered");
      return;
    }
    touch(binding.session);

    if (binding.role === "mobile") {
      removeMobile(binding.session, binding.peerId, true);
      return;
    }

    const target =
      typeof msg.peerId === "string" ? binding.session.mobiles.get(msg.peerId) : undefined;
    if (!target) {
      sendError(ws, "Peer not connected");
      return;
    }
    send(target.ws, msg);
    removeMobile(binding.session, target.peerId, true);
  }

  function isIceCandidate(value: unknown): boolean {
    if (value === null) return true;
    if (typeof value !== "object" || value === null) return false;

    const candidate = value as Record<string, unknown>;
    const text = candidate.candidate;
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_CANDIDATE_LENGTH) {
      return false;
    }

    const sdpMid = candidate.sdpMid;
    if (sdpMid !== null && sdpMid !== undefined && typeof sdpMid !== "string") {
      return false;
    }

    const sdpMLineIndex = candidate.sdpMLineIndex;
    if (
      sdpMLineIndex !== null &&
      sdpMLineIndex !== undefined &&
      (typeof sdpMLineIndex !== "number" || !Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0)
    ) {
      return false;
    }

    const usernameFragment = candidate.usernameFragment;
    if (
      usernameFragment !== null &&
      usernameFragment !== undefined &&
      typeof usernameFragment !== "string"
    ) {
      return false;
    }

    return true;
  }

  /**
   * Relays WebRTC negotiation inside one session only.
   *
   * Identity is taken from the socket, never from the payload: `from` is
   * rewritten to the authenticated peer id and `to` must name an actual
   * counterpart in this session. A camera can only address the desktop; the
   * desktop addresses exactly one camera per message.
   */
  function relayWebRtc(
    ws: WebSocket,
    msg: Extract<SignalingMessage, { type: "offer" | "answer" | "ice" }>
  ): void {
    const binding = bindings.get(ws);
    if (!binding) {
      sendError(ws, "Not registered");
      return;
    }

    const { session } = binding;
    const isDesktopSocket = binding.role === "desktop";
    const selfId = binding.peerId;

    // The mobile camera is the offerer and the desktop answers; ICE flows both ways.
    if (msg.type === "offer" && isDesktopSocket) {
      sendError(ws, "Only the mobile can send an offer");
      return;
    }
    if (msg.type === "answer" && !isDesktopSocket) {
      sendError(ws, "Only the desktop can send an answer");
      return;
    }

    if (msg.type === "ice") {
      if (!isIceCandidate(msg.candidate)) {
        sendError(ws, "candidate is malformed");
        return;
      }
    } else {
      if (typeof msg.sdp !== "string" || msg.sdp.length === 0) {
        sendError(ws, "sdp is required");
        return;
      }
      if (msg.sdp.length > MAX_SDP_LENGTH) {
        sendError(ws, "sdp exceeds the maximum size");
        return;
      }
    }

    if (typeof msg.to !== "string" || msg.to.length === 0) {
      sendError(ws, "Message is missing a recipient");
      return;
    }

    let targetWs: WebSocket | null;
    if (isDesktopSocket) {
      const target = session.mobiles.get(msg.to);
      if (!target) {
        sendError(ws, "Message is addressed to a different peer");
        return;
      }
      targetWs = target.ws;
    } else {
      if (msg.to !== session.desktopId) {
        sendError(ws, "Message is addressed to a different peer");
        return;
      }
      targetWs = session.desktopWs;
    }

    if (!isOpen(targetWs)) {
      sendError(ws, "Peer not connected");
      return;
    }

    touch(session);
    send(targetWs, { ...msg, from: selfId });
  }

  // ----- Liveness and maintenance -----------------------------------------

  function expireSession(session: Session): void {
    const desktopWs = session.desktopWs;
    const mobileSockets = detachDesktop(session);
    if (isOpen(desktopWs)) desktopWs.close(4000, "Session expired");
    for (const socket of mobileSockets) {
      socket.close(4000, "Session expired");
    }
  }

  /**
   * One maintenance pass. A session is only expired after `sessionTtlMs`
   * without any proof of life: messages and WebSocket pongs both count, so a
   * healthy camera that is streaming media and sending no signaling is alive.
   */
  function sweep(): void {
    const t = clock();

    for (const session of [...sessions.values()]) {
      if (session.lastActiveAt < t - sessionTtlMs) {
        expireSession(session);
        continue;
      }

      for (const entry of [...session.mobiles.values()]) {
        if (entry.reservedUntil !== null && entry.reservedUntil <= t) {
          removeMobile(session, entry.peerId, true);
        }
      }

      if (session.codeExpiresAt <= t) {
        issuePairingCode(session, "expired");
        sendDesktopRegistered(session);
      }
    }

    for (const [code, retired] of retiredCodes) {
      if (retired.until <= t) retiredCodes.delete(code);
    }
    for (const address of [...failures.keys()]) {
      recentFailures(address);
    }
  }

  function heartbeatTick(): void {
    const sockets = new Set<WebSocket>(wss.clients);
    if (secureWss) {
      for (const client of secureWss.clients) sockets.add(client);
    }

    for (const ws of sockets) {
      const meta = socketMeta.get(ws);
      if (!meta) continue;
      if (!meta.alive) {
        // No pong and no message for a whole interval: the peer is gone.
        ws.terminate();
        continue;
      }
      meta.alive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }

  const sweepTimer = setInterval(sweep, 5000);
  const heartbeatTimer = setInterval(heartbeatTick, heartbeatMs);
  sweepTimer.unref?.();
  heartbeatTimer.unref?.();

  controlsByServer.set(wss, {
    heartbeatTick,
    sweep,
    awaitingPong: () => {
      let waiting = 0;
      const all = new Set<WebSocket>(wss.clients);
      if (secureWss) for (const client of secureWss.clients) all.add(client);
      for (const ws of all) {
        if (socketMeta.get(ws)?.alive === false) waiting += 1;
      }
      return waiting;
    },
    stats: () => {
      let cameras = 0;
      let reservedCameras = 0;
      for (const session of sessions.values()) {
        for (const entry of session.mobiles.values()) {
          cameras += 1;
          if (entry.reservedUntil !== null) reservedCameras += 1;
        }
      }
      return { sessions: sessions.size, cameras, reservedCameras };
    },
  });

  wss.on("close", () => {
    clearInterval(sweepTimer);
    clearInterval(heartbeatTimer);
    secureWss?.close();
  });

  // ----- Connections -------------------------------------------------------

  const onConnection = (ws: WebSocket, req: IncomingMessage): void => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;

    if (path === signalingPath) {
      handleSignalingSocket(ws, req);
      return;
    }

    if (path === DEFAULT_HEALTH_PATH && handleHealth) {
      handleHealthCheck(ws);
      return;
    }

    ws.close(1008, "Unknown path");
  };

  wss.on("connection", onConnection);
  secureWss?.on("connection", onConnection);

  function handleSignalingSocket(ws: WebSocket, req: IncomingMessage): void {
    const meta: SocketMeta = {
      alive: true,
      address: req.socket.remoteAddress ?? "unknown",
    };
    socketMeta.set(ws, meta);

    ws.on("pong", () => {
      meta.alive = true;
      const binding = bindings.get(ws);
      if (binding) touch(binding.session);
    });

    ws.on("message", (data) => {
      meta.alive = true;
      const owner = bindings.get(ws);
      if (owner) touch(owner.session);

      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch {
        sendError(ws, "Invalid message");
        return;
      }

      if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
        sendError(ws, "Missing type");
        return;
      }

      const message = parsed as SignalingMessage;

      switch (message.type) {
        case "register-desktop":
          registerDesktop(ws, message);
          break;
        case "pair":
          pair(ws, message);
          break;
        case "offer":
        case "answer":
        case "ice":
          relayWebRtc(ws, message);
          break;
        case "quality":
          relayQuality(ws, message);
          break;
        case "camera-stop":
          relayCameraStop(ws);
          break;
        case "quality-request":
          relayQualityRequest(ws, message);
          break;
        case "disconnect-peer":
          relayDisconnect(ws, message);
          break;
        default:
          sendError(ws, `Unknown message type: ${String((parsed as { type?: unknown }).type)}`);
          break;
      }
    });

    ws.on("close", () => {
      const binding = bindings.get(ws);
      if (!binding) return;

      if (binding.role === "desktop") {
        if (binding.session.desktopWs === ws) {
          detachDesktop(binding.session);
        }
        return;
      }

      const entry = binding.session.mobiles.get(binding.peerId);
      // A replaced socket must not reserve or remove its successor's slot.
      if (entry && entry.ws === ws) {
        reserveMobile(binding.session, entry);
      }
    });
  }

  function handleHealthCheck(ws: WebSocket): void {
    let cameras = 0;
    for (const session of sessions.values()) cameras += session.mobiles.size;
    const payload = JSON.stringify({
      ok: true,
      sessions: sessions.size,
      pairedSessions: [...sessions.values()].filter((session) => session.mobiles.size > 0).length,
      cameras,
      uptime: process.uptime(),
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      ws.close();
    }
  }

  return wss;
}

/** Test helper: the bound port of a server started with `port: 0`. */
export function getBoundPort(server: WebSocketServer): number {
  const address = server.address();
  if (typeof address === "string" || address === null) {
    throw new Error("Signaling server has no bound address");
  }
  return (address as AddressInfo).port;
}
