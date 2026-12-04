import type { IceCandidateInit, SignalingMessage, VideoProfileName } from "@iodev/shared";
import {
  createDesktopPairingSession,
  liveCameras,
  type DesktopPairedInfo,
  type DesktopPairingState,
  type DesktopPeerSignal,
} from "./pairing-service";

/**
 * Owns the desktop's signaling socket lifecycle.
 *
 * Kept free of Electron and `ws` types so the reconnect/shutdown rules can be
 * tested with a fake socket. `index.ts` supplies the real `ws` adapter.
 */

export interface SignalingSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onOpen(handler: () => void): void;
  onMessage(handler: (raw: string) => void): void;
  onError(handler: (message: string) => void): void;
  onClose(handler: (code: number) => void): void;
}

export type SignalingSocketFactory = (url: string) => SignalingSocket;

export interface SignalingConnectionOptions {
  url: string;
  desktopId: string;
  desktopName?: string;
  maxCameras?: number;
  /** Credential the signaling server requires to register this desktop. */
  registrationKey?: string;
  createSocket: SignalingSocketFactory;
  reconnectDelayMs?: number;
  onStateChange?: (state: DesktopPairingState) => void;
  onPaired?: (info: DesktopPairedInfo) => void;
  onSignal?: (signal: DesktopPeerSignal) => void;
  onMobileLeft?: (peerId: string) => void;
  log?: (message: string) => void;
}

export interface SignalingConnection {
  start: () => void;
  stop: () => void;
  getState: () => DesktopPairingState;
  isRunning: () => boolean;
  /**
   * Sends the SDP answer to one camera. `peerId` may be omitted only while
   * exactly one camera is live (the original single-camera behaviour); with
   * several cameras an unaddressed send is refused rather than guessed.
   */
  sendAnswer: (sdp: string, peerId?: string) => boolean;
  /** Sends an ICE candidate to one camera, with the same addressing rule. */
  sendIce: (candidate: IceCandidateInit, peerId?: string) => boolean;
  /** Ends one camera. The session and all other cameras are unaffected. */
  disconnectCamera: (peerId: string) => boolean;
  /** Asks one camera to switch to a different video profile. */
  requestQuality: (peerId: string, profile: VideoProfileName) => boolean;
}

const READY_STATE_OPEN = 1;
const SUPERSEDED_CLOSE_CODE = 4001;
/** The server refused the desktop registration credential. */
const UNAUTHORIZED_CLOSE_CODE = 4003;

export function createSignalingConnection(
  options: SignalingConnectionOptions
): SignalingConnection {
  const reconnectDelayMs = options.reconnectDelayMs ?? 3000;

  let activeSocket: SignalingSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let superseded = false;

  const pairing = createDesktopPairingSession({
    desktopId: options.desktopId,
    ...(options.desktopName ? { desktopName: options.desktopName } : {}),
    ...(options.maxCameras !== undefined ? { maxCameras: options.maxCameras } : {}),
    ...(options.registrationKey ? { registrationKey: options.registrationKey } : {}),
    send: (message) => {
      const socket = activeSocket;
      if (socket && socket.readyState === READY_STATE_OPEN) {
        socket.send(JSON.stringify(message));
      }
    },
    onStateChange: (state) => options.onStateChange?.(state),
    onPaired: (info) => options.onPaired?.(info),
    onSignal: (signal) => options.onSignal?.(signal),
    onMobileLeft: (peerId) => options.onMobileLeft?.(peerId),
  });

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(): void {
    if (!running || superseded) return;
    // A pending attempt means one is already on the way; never stack them.
    if (reconnectTimer !== null) return;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, reconnectDelayMs);
  }

  function connect(): void {
    if (!running || superseded) return;
    // One socket at a time, even if start() or a timer fires twice.
    if (activeSocket !== null) return;

    const socket = options.createSocket(options.url);
    activeSocket = socket;

    socket.onOpen(() => {
      if (activeSocket === socket) {
        pairing.handleOpen();
      }
    });

    socket.onMessage((raw) => {
      if (activeSocket === socket) {
        pairing.handleMessage(raw);
      }
    });

    socket.onError((message) => {
      if (activeSocket === socket) {
        options.log?.(`[signaling] ${message}`);
      }
    });

    socket.onClose((code) => {
      // A stale socket (already replaced or stopped) must never touch the
      // current socket or the current pairing state.
      if (activeSocket !== socket) {
        return;
      }

      activeSocket = null;

      if (code === SUPERSEDED_CLOSE_CODE) {
        superseded = true;
        clearReconnectTimer();
        pairing.handleClose("Another desktop session replaced this one.");
        options.log?.("[signaling] Replaced by another desktop session; not reconnecting.");
        return;
      }

      if (code === UNAUTHORIZED_CLOSE_CODE) {
        // Retrying the same credential cannot succeed and only feeds the
        // server's rate limit. Stop and tell the operator what to fix.
        running = false;
        clearReconnectTimer();
        pairing.handleClose(
          "The signaling server rejected this desktop's registration credential. " +
            "Check that the desktop and the signaling server use the same desktop secret."
        );
        options.log?.("[signaling] Registration rejected; not reconnecting.");
        return;
      }

      pairing.handleClose();
      scheduleReconnect();
    });
  }

  /** Resolves the camera a message is for; null when it cannot be decided safely. */
  function resolveCamera(peerId?: string): string | null {
    const live = liveCameras(pairing.getState());
    if (peerId !== undefined) {
      return live.some((camera) => camera.peerId === peerId) ? peerId : null;
    }
    return live.length === 1 ? (live[0]?.peerId ?? null) : null;
  }

  function sendOnSocket(message: SignalingMessage): boolean {
    const socket = activeSocket;
    if (!socket || socket.readyState !== READY_STATE_OPEN) {
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  return {
    start: () => {
      if (running) return;
      running = true;
      superseded = false;
      connect();
    },
    stop: () => {
      running = false;
      clearReconnectTimer();

      const socket = activeSocket;
      activeSocket = null;

      // Deliberate shutdown is a disconnect, and the stale close handler below
      // must not schedule a reconnect for it.
      pairing.handleClose();

      if (socket) {
        // Closing is asynchronous; its close handler now sees activeSocket === null
        // and therefore neither clears anything nor schedules a reconnect.
        socket.close();
      }
    },
    getState: () => pairing.getState(),
    isRunning: () => running,
    sendAnswer: (sdp, peerId) => {
      const target = resolveCamera(peerId);
      if (!target || sdp.trim().length === 0) {
        return false;
      }
      return sendOnSocket({ type: "answer", from: options.desktopId, to: target, sdp });
    },
    sendIce: (candidate, peerId) => {
      const target = resolveCamera(peerId);
      if (!target) {
        return false;
      }
      return sendOnSocket({ type: "ice", from: options.desktopId, to: target, candidate });
    },
    disconnectCamera: (peerId) => {
      const known = pairing.getState().cameras.some((camera) => camera.peerId === peerId);
      if (!known) return false;
      return sendOnSocket({ type: "disconnect-peer", peerId });
    },
    requestQuality: (peerId, profile) => {
      const target = resolveCamera(peerId);
      if (!target) return false;
      return sendOnSocket({ type: "quality-request", to: target, profile });
    },
  };
}
