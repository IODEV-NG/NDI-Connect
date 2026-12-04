import {
  DEFAULT_MAX_CAMERAS,
  type SignalingAnswer,
  type SignalingIce,
  type SignalingMessage,
  type SignalingOffer,
} from "@iodev/shared";

/** Negotiation messages the desktop can receive from a paired mobile. */
export type DesktopPeerSignal =
  | SignalingOffer
  | SignalingAnswer
  | SignalingIce
  | { type: "camera-stopped"; from: string; to: string };

/**
 * Desktop-side pairing state machine.
 *
 * The signaling server is the authority for pairing codes and camera slots: it
 * issues and consumes codes, assigns slots and enforces the camera limit. This
 * module only mirrors the state the desktop must display and reports when a
 * mobile actually paired.
 *
 * One desktop session can hold several cameras. `cameras` is the full list;
 * `mobilePeerId` / `mobileName` remain as a mirror of the most recently paired
 * live camera so the original single-camera consumers keep working.
 *
 * It deliberately owns no socket: the Electron main process feeds it socket
 * events, which keeps the pairing logic testable without an Electron runtime.
 */

export type DesktopPairingStatus = "idle" | "registering" | "waiting" | "paired" | "error";

export type DesktopCameraConnection = "connected" | "reconnecting";

export interface DesktopCamera {
  peerId: string;
  name: string | null;
  /** Stable 1-based camera number assigned by the server, or null if unknown. */
  slot: number | null;
  connection: DesktopCameraConnection;
  /** While reconnecting: epoch ms at which the reserved slot is released. */
  reservedUntil: number | null;
}

export interface DesktopPairingState {
  status: DesktopPairingStatus;
  desktopId: string;
  sessionId: string | null;
  pairingCode: string | null;
  expiresAt: number | null;
  /** Mirror of the most recently paired live camera (single-camera consumers). */
  mobilePeerId: string | null;
  mobileName: string | null;
  lastError: string | null;
  cameras: DesktopCamera[];
  maxCameras: number;
}

export interface DesktopPairedInfo {
  sessionId: string;
  mobilePeerId: string;
  mobileName: string | null;
}

export interface DesktopPairingSessionOptions {
  desktopId: string;
  desktopName?: string;
  maxCameras?: number;
  /** Credential the server requires to register a desktop. Never logged. */
  registrationKey?: string;
  send: (message: SignalingMessage) => void;
  onStateChange?: (state: DesktopPairingState) => void;
  onPaired?: (info: DesktopPairedInfo) => void;
  onSignal?: (signal: DesktopPeerSignal) => void;
  onMobileLeft?: (peerId: string) => void;
}

export interface DesktopPairingSession {
  getState: () => DesktopPairingState;
  handleOpen: () => void;
  handleMessage: (raw: string) => void;
  handleClose: (reason?: string) => void;
  reset: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" ? value : null;
}

function readPositiveInt(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export function liveCameras(state: Pick<DesktopPairingState, "cameras">): DesktopCamera[] {
  return state.cameras.filter((camera) => camera.connection === "connected");
}

export function createDesktopPairingSession(
  options: DesktopPairingSessionOptions
): DesktopPairingSession {
  const initialMax = options.maxCameras ?? DEFAULT_MAX_CAMERAS;
  let lastPairedPeerId: string | null = null;

  let state: DesktopPairingState = {
    status: "idle",
    desktopId: options.desktopId,
    sessionId: null,
    pairingCode: null,
    expiresAt: null,
    mobilePeerId: null,
    mobileName: null,
    lastError: null,
    cameras: [],
    maxCameras: initialMax,
  };

  function update(patch: Partial<DesktopPairingState>): void {
    state = { ...state, ...patch };
    options.onStateChange?.(state);
  }

  /** Derives status and the single-camera mirror from the camera list. */
  function withCameras(
    cameras: DesktopCamera[],
    patch: Partial<DesktopPairingState> = {}
  ): Partial<DesktopPairingState> {
    const live = cameras.filter((camera) => camera.connection === "connected");
    const mirror =
      live.find((camera) => camera.peerId === lastPairedPeerId) ?? live[live.length - 1] ?? null;
    return {
      ...patch,
      cameras,
      status: live.length > 0 ? "paired" : "waiting",
      mobilePeerId: mirror?.peerId ?? null,
      mobileName: mirror?.name ?? null,
    };
  }

  function handleOpen(): void {
    update({ status: "registering", lastError: null });

    options.send({
      type: "register-desktop",
      desktopId: options.desktopId,
      ...(options.desktopName ? { desktopName: options.desktopName } : {}),
      ...(options.registrationKey ? { registrationKey: options.registrationKey } : {}),
    });
  }

  function handleRegistered(message: Record<string, unknown>): void {
    const sessionId = readString(message, "sessionId");
    const pairingCode = readString(message, "pairingCode");
    const expiresAt = message.expiresAt;

    if (!sessionId || !pairingCode || typeof expiresAt !== "number") {
      update({ status: "error", lastError: "Received an incomplete registration confirmation." });
      return;
    }

    // The server re-sends this on every code rotation (after each pairing), so
    // it refreshes the code and must never discard the cameras already paired.
    const sessionChanged = state.sessionId !== null && state.sessionId !== sessionId;
    const cameras = sessionChanged ? [] : state.cameras;

    update(
      withCameras(cameras, {
        sessionId,
        pairingCode,
        expiresAt,
        maxCameras: readPositiveInt(message, "maxCameras") ?? state.maxCameras,
        lastError: null,
      })
    );
  }

  function handlePaired(message: Record<string, unknown>): void {
    const sessionId = readString(message, "sessionId");
    const mobilePeerId = readString(message, "mobilePeerId");
    const mobileName = readString(message, "mobileName");

    if (!sessionId || !mobilePeerId) {
      update({ status: "error", lastError: "Received an incomplete pairing confirmation." });
      return;
    }

    const existing = state.cameras.find((camera) => camera.peerId === mobilePeerId);
    const camera: DesktopCamera = {
      peerId: mobilePeerId,
      name: mobileName ?? existing?.name ?? null,
      slot: readPositiveInt(message, "slot") ?? existing?.slot ?? null,
      connection: "connected",
      reservedUntil: null,
    };

    // Upsert by peer id: a camera that re-pairs or resumes never gets a second entry.
    const cameras = existing
      ? state.cameras.map((entry) => (entry.peerId === mobilePeerId ? camera : entry))
      : [...state.cameras, camera];

    lastPairedPeerId = mobilePeerId;
    update(
      withCameras(cameras, {
        sessionId,
        maxCameras: readPositiveInt(message, "maxCameras") ?? state.maxCameras,
        lastError: null,
      })
    );
    options.onPaired?.({ sessionId, mobilePeerId, mobileName: camera.name });
  }

  function handleMobileLeft(message: Record<string, unknown>): void {
    const peerId = readString(message, "peerId");
    if (!peerId) return;

    const reserved = message.reserved === true;
    const reservedUntil = typeof message.reservedUntil === "number" ? message.reservedUntil : null;

    // Only this camera changes; every other camera keeps its state.
    const cameras = reserved
      ? state.cameras.map((camera) =>
          camera.peerId === peerId
            ? { ...camera, connection: "reconnecting" as const, reservedUntil }
            : camera
        )
      : state.cameras.filter((camera) => camera.peerId !== peerId);

    update(withCameras(cameras));
    options.onMobileLeft?.(peerId);
  }

  function handlePeerSignal(message: Record<string, unknown>): void {
    const from = readString(message, "from");
    const to = readString(message, "to");

    // Negotiation is only meaningful for a camera that is live right now;
    // anything from an unknown, reconnecting or departed peer is dropped.
    const camera = from ? state.cameras.find((entry) => entry.peerId === from) : undefined;
    if (!from || !camera || camera.connection !== "connected") {
      return;
    }

    const routing = { from, to: to ?? options.desktopId };

    if (message.type === "ice") {
      options.onSignal?.({ type: "ice", ...routing, candidate: message.candidate });
      return;
    }

    if (message.type !== "offer" && message.type !== "answer") {
      return;
    }

    const sdp = readString(message, "sdp");
    if (!sdp) {
      update({ lastError: "Received a malformed signaling message." });
      return;
    }

    options.onSignal?.(
      message.type === "offer"
        ? { type: "offer", ...routing, sdp }
        : { type: "answer", ...routing, sdp }
    );
  }

  function handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      update({ lastError: "Received a malformed signaling message." });
      return;
    }

    if (!isRecord(parsed)) {
      update({ lastError: "Received a malformed signaling message." });
      return;
    }

    switch (parsed.type) {
      case "desktop-registered":
        handleRegistered(parsed);
        break;
      case "paired":
        handlePaired(parsed);
        break;
      case "peer-left":
        if (parsed.role === "mobile") {
          handleMobileLeft(parsed);
        }
        break;
      case "camera-stopped": {
        // Only meaningful for a camera that is live right now.
        const from = readString(parsed, "peerId");
        const camera = from ? state.cameras.find((entry) => entry.peerId === from) : undefined;
        if (from && camera && camera.connection === "connected") {
          options.onSignal?.({ type: "camera-stopped", from, to: options.desktopId });
        }
        break;
      }
      case "offer":
      case "answer":
      case "ice":
        handlePeerSignal(parsed);
        break;
      case "error": {
        const message = readString(parsed, "message") ?? "Signaling server error.";
        update({ status: "error", lastError: message });
        break;
      }
      default:
        break;
    }
  }

  function clear(lastError: string | null): void {
    lastPairedPeerId = null;
    update({
      status: "idle",
      sessionId: null,
      pairingCode: null,
      expiresAt: null,
      mobilePeerId: null,
      mobileName: null,
      lastError,
      cameras: [],
    });
  }

  function handleClose(reason?: string): void {
    clear(reason ?? "Disconnected from the signaling server.");
  }

  function reset(): void {
    clear(null);
  }

  return {
    getState: () => state,
    handleOpen,
    handleMessage,
    handleClose,
    reset,
  };
}
