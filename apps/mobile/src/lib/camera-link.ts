/**
 * The phone's connection to the desktop's signaling session.
 *
 * Framework-free and dependency-injected (socket factory, storage, timers) so
 * pairing, resume and reconnect behaviour is tested against the real signaling
 * server under plain Node. One CameraLink is exactly one camera: it never
 * knows about, or can affect, any other camera in the session.
 */
import type { SessionStore } from "./session-store";

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type EndReason =
  | "desktop-left"
  | "removed-by-desktop"
  | "connection-lost"
  | "pair-failed"
  | "user";

export type LinkState =
  | { phase: "idle" }
  | { phase: "connecting" }
  | {
      phase: "paired";
      slot: number | null;
      cameraCount: number | null;
      maxCameras: number | null;
      desktopName: string | null;
      resumed: boolean;
    }
  | { phase: "reconnecting"; attempt: number; sinceMs: number; deadlineMs: number }
  | { phase: "ended"; reason: EndReason; message: string };

export type PairFailureReason =
  | "invalid-code"
  | "expired-code"
  | "code-already-used"
  | "desktop-offline"
  | "already-paired"
  | "invalid-request"
  | "capacity-full"
  | "rate-limited"
  | "invalid-resume"
  | "timeout"
  | "network";

export type PairResult =
  | { ok: true; slot: number | null }
  | { ok: false; reason: PairFailureReason; message: string; retryAfterMs?: number };

export interface CameraLinkOptions {
  url: string;
  store: SessionStore;
  createSocket?: (url: string) => SocketLike;
  /** Total time a dropped camera keeps trying to resume. Server holds the slot 30 s. */
  reconnectWindowMs?: number;
  connectTimeoutMs?: number;
  pairTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface CameraLink {
  getState(): LinkState;
  onState(handler: (state: LinkState) => void): () => void;
  onMessage(handler: (message: Record<string, unknown>) => void): () => void;
  pair(code: string, name: string): Promise<PairResult>;
  /** Tries to resume a saved session (page reload). Resolves false when there is none. */
  resumeSaved(): boolean;
  hasSavedSession(): boolean;
  sendOffer(sdp: string): boolean;
  sendIce(candidate: unknown): boolean;
  /** Tells the desktop this camera deliberately stopped transmitting (it stays paired). */
  sendCameraStopped(): boolean;
  /** Deliberate leave: tells the desktop, forgets the credentials, closes the socket. */
  leave(): void;
  /** Resets an `ended` link to idle so a new pairing can start. */
  reset(): void;
  /** Hint that the network came back: retry resume right away. */
  networkOnline(): void;
  dispose(): void;
}

const OPEN = 1;

/** Backoff for reconnect attempt n (1-based): 0.5s, 1s, 2s, 4s, then capped. */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

export function describePairFailure(
  reason: PairFailureReason,
  retryAfterMs?: number
): string {
  switch (reason) {
    case "invalid-code":
      return "That code is not valid. Check the number on the desktop.";
    case "expired-code":
      return "That code has expired. Use the new code on the desktop.";
    case "code-already-used":
      return "That code was already used. Each camera needs its own new code from the desktop.";
    case "desktop-offline":
      return "The desktop is not connected. Check the desktop app is running.";
    case "already-paired":
      return "This phone is already paired to a desktop.";
    case "capacity-full":
      return "The desktop already has all its camera slots in use.";
    case "rate-limited": {
      const seconds = retryAfterMs ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : null;
      return seconds
        ? `Too many wrong codes. Wait ${seconds} seconds and try again.`
        : "Too many wrong codes. Wait a moment and try again.";
    }
    case "invalid-resume":
      return "This phone could not rejoin its session. Pair again with a new code.";
    case "timeout":
      return "The desktop did not answer in time. Try again.";
    case "network":
      return "Cannot reach the desktop. Check you are on the same Wi-Fi.";
    default:
      return "The pairing request was rejected.";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function newPeerId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `cam-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function createCameraLink(options: CameraLinkOptions): CameraLink {
  const reconnectWindowMs = options.reconnectWindowMs ?? 35_000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 8_000;
  const pairTimeoutMs = options.pairTimeoutMs ?? 10_000;
  const backoffBaseMs = options.backoffBaseMs ?? 500;
  const backoffMaxMs = options.backoffMaxMs ?? 4_000;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const createSocket =
    options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);

  let state: LinkState = { phase: "idle" };
  let socket: SocketLike | null = null;
  let desktopPeerId: string | null = null;
  let peerId: string = options.store.load()?.peerId ?? newPeerId();
  let cameraName = options.store.load()?.name ?? "Camera";
  let disposed = false;
  let intentional = false;

  const stateHandlers = new Set<(state: LinkState) => void>();
  const messageHandlers = new Set<(message: Record<string, unknown>) => void>();

  // Reconnect bookkeeping.
  let reconnecting = false;
  let reconnectStartedAt = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: unknown = null;

  // A pair/resume request awaiting the server's answer.
  let pending: {
    resolve: (result: PairResult) => void;
    timer: unknown;
  } | null = null;

  function setState(next: LinkState): void {
    state = next;
    for (const handler of [...stateHandlers]) handler(state);
  }

  function settle(result: PairResult): void {
    if (!pending) return;
    clearTimer(pending.timer);
    const { resolve } = pending;
    pending = null;
    resolve(result);
  }

  function closeSocket(): void {
    const current = socket;
    socket = null;
    if (current) {
      current.onopen = null;
      current.onmessage = null;
      current.onclose = null;
      current.onerror = null;
      try {
        current.close();
      } catch {
        // Already closed.
      }
    }
  }

  function end(reason: EndReason, message: string, forget: boolean): void {
    reconnecting = false;
    if (reconnectTimer !== null) {
      clearTimer(reconnectTimer);
      reconnectTimer = null;
    }
    if (forget) options.store.clear();
    desktopPeerId = null;
    closeSocket();
    settle({ ok: false, reason: "network", message });
    setState({ phase: "ended", reason, message });
  }

  /** Opens a socket and resolves once it is open (or rejects on error/timeout). */
  function openSocket(): Promise<SocketLike> {
    return new Promise<SocketLike>((resolve, reject) => {
      let done = false;
      const ws = createSocket(options.url);
      socket = ws;
      const timer = setTimer(() => {
        if (done) return;
        done = true;
        reject(new Error("timeout"));
      }, connectTimeoutMs);

      ws.onopen = () => {
        if (done) return;
        done = true;
        clearTimer(timer);
        resolve(ws);
      };
      ws.onerror = () => {
        if (done) return;
        done = true;
        clearTimer(timer);
        reject(new Error("network"));
      };
      ws.onmessage = (event) => handleRaw(event.data);
      ws.onclose = () => handleClose(ws);
    });
  }

  function handleRaw(data: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      return;
    }
    const message = asRecord(parsed);
    if (!message) return;

    switch (message.type) {
      case "paired": {
        const sessionId = message.sessionId;
        const desktop = message.desktopPeerId;
        const token = message.resumeToken;
        if (typeof sessionId !== "string" || typeof desktop !== "string") return;

        desktopPeerId = desktop;
        if (typeof token === "string" && token.length > 0) {
          // Tokens rotate on every pairing/resume; always keep the newest one.
          options.store.save({
            peerId,
            sessionId,
            resumeToken: token,
            desktopPeerId: desktop,
            name: cameraName,
          });
        }
        reconnecting = false;
        reconnectAttempt = 0;
        const slot = typeof message.slot === "number" ? message.slot : null;
        setState({
          phase: "paired",
          slot,
          cameraCount: typeof message.cameraCount === "number" ? message.cameraCount : null,
          maxCameras: typeof message.maxCameras === "number" ? message.maxCameras : null,
          desktopName: typeof message.desktopName === "string" ? message.desktopName : null,
          resumed: message.resumed === true,
        });
        settle({ ok: true, slot });
        return;
      }
      case "pair-error": {
        const reason = ((): PairFailureReason => {
          const value = message.reason;
          switch (value) {
            case "invalid-code":
            case "expired-code":
            case "code-already-used":
            case "desktop-offline":
            case "already-paired":
            case "invalid-request":
            case "capacity-full":
            case "rate-limited":
            case "invalid-resume":
              return value;
            default:
              return "invalid-request";
          }
        })();
        const retryAfterMs = typeof message.retryAfterMs === "number" ? message.retryAfterMs : undefined;
        const failure: PairResult = {
          ok: false,
          reason,
          message: describePairFailure(reason, retryAfterMs),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        };

        if (reconnecting) {
          // A rejected resume is final unless the server only asked us to slow down.
          if (reason === "rate-limited") {
            settle(failure);
            return;
          }
          end("connection-lost", failure.message, true);
          return;
        }
        closeSocket();
        setState({ phase: "idle" });
        settle(failure);
        return;
      }
      case "peer-left": {
        if (message.role === "desktop") {
          end("desktop-left", "The desktop disconnected.", true);
        }
        return;
      }
      case "disconnect-peer": {
        end("removed-by-desktop", "The desktop disconnected this camera.", true);
        return;
      }
      default:
        for (const handler of [...messageHandlers]) handler(message);
    }
  }

  function handleClose(ws: SocketLike): void {
    if (socket !== ws) return; // a stale socket must not affect the current one
    socket = null;

    if (intentional || disposed) return;

    if (pending && !reconnecting) {
      settle({ ok: false, reason: "network", message: describePairFailure("network") });
      setState({ phase: "idle" });
      return;
    }

    if (state.phase === "paired" || reconnecting) {
      startReconnect();
    }
  }

  function startReconnect(): void {
    if (!options.store.load()) {
      end("connection-lost", "Lost connection to the desktop.", true);
      return;
    }
    if (!reconnecting) {
      reconnecting = true;
      reconnectStartedAt = now();
      reconnectAttempt = 0;
    }
    scheduleAttempt(reconnectAttempt === 0 ? backoffBaseMs : undefined);
  }

  function scheduleAttempt(delayOverride?: number): void {
    if (disposed || intentional || !reconnecting) return;
    if (reconnectTimer !== null) return;

    const elapsed = now() - reconnectStartedAt;
    if (elapsed >= reconnectWindowMs) {
      end("connection-lost", "Could not reconnect to the desktop.", true);
      return;
    }

    reconnectAttempt += 1;
    setState({
      phase: "reconnecting",
      attempt: reconnectAttempt,
      sinceMs: reconnectStartedAt,
      deadlineMs: reconnectStartedAt + reconnectWindowMs,
    });

    const delay = delayOverride ?? backoffDelay(reconnectAttempt, backoffBaseMs, backoffMaxMs);
    reconnectTimer = setTimer(() => {
      reconnectTimer = null;
      void attemptResume();
    }, delay);
  }

  async function attemptResume(): Promise<void> {
    if (disposed || intentional || !reconnecting) return;
    const saved = options.store.load();
    if (!saved) {
      end("connection-lost", "Lost connection to the desktop.", true);
      return;
    }

    closeSocket();
    try {
      const ws = await openSocket();
      const answered = new Promise<PairResult>((resolve) => {
        pending = {
          resolve,
          timer: setTimer(() => {
            pending = null;
            resolve({ ok: false, reason: "timeout", message: describePairFailure("timeout") });
          }, pairTimeoutMs),
        };
      });
      ws.send(
        JSON.stringify({
          type: "pair",
          mobilePeerId: saved.peerId,
          sessionId: saved.sessionId,
          resumeToken: saved.resumeToken,
        })
      );
      const result = await answered;
      if (result.ok || !reconnecting) return;
      // timeout or rate-limited: try again after backoff
      closeSocket();
      scheduleAttempt(result.reason === "rate-limited" ? result.retryAfterMs : undefined);
    } catch {
      closeSocket();
      scheduleAttempt();
    }
  }

  async function pair(code: string, name: string): Promise<PairResult> {
    const trimmed = code.trim();
    if (!/^\d{6}$/.test(trimmed)) {
      return { ok: false, reason: "invalid-request", message: "Enter the 6-digit code shown on the desktop." };
    }
    if (pending) {
      return { ok: false, reason: "invalid-request", message: "A pairing attempt is already in progress." };
    }

    intentional = false;
    cameraName = name.trim().slice(0, 40) || "Camera";
    setState({ phase: "connecting" });

    let ws: SocketLike;
    try {
      ws = await openSocket();
    } catch (error) {
      closeSocket();
      setState({ phase: "idle" });
      return {
        ok: false,
        reason: error instanceof Error && error.message === "timeout" ? "timeout" : "network",
        message: describePairFailure("network"),
      };
    }

    const answered = new Promise<PairResult>((resolve) => {
      pending = {
        resolve,
        timer: setTimer(() => {
          pending = null;
          closeSocket();
          setState({ phase: "idle" });
          resolve({ ok: false, reason: "timeout", message: describePairFailure("timeout") });
        }, pairTimeoutMs),
      };
    });

    ws.send(
      JSON.stringify({ type: "pair", pairingCode: trimmed, mobilePeerId: peerId, mobileName: cameraName })
    );
    return answered;
  }

  function sendToDesktop(message: Record<string, unknown>): boolean {
    const ws = socket;
    if (!ws || ws.readyState !== OPEN || !desktopPeerId || state.phase !== "paired") return false;
    ws.send(JSON.stringify({ ...message, from: peerId, to: desktopPeerId }));
    return true;
  }

  return {
    getState: () => state,
    onState(handler) {
      stateHandlers.add(handler);
      return () => {
        stateHandlers.delete(handler);
      };
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => {
        messageHandlers.delete(handler);
      };
    },
    pair,
    resumeSaved() {
      const saved = options.store.load();
      if (!saved || state.phase !== "idle") return false;
      peerId = saved.peerId;
      cameraName = saved.name;
      intentional = false;
      reconnecting = true;
      reconnectStartedAt = now();
      reconnectAttempt = 0;
      scheduleAttempt(0);
      return true;
    },
    hasSavedSession: () => options.store.load() !== null,
    sendOffer: (sdp) => (sdp.trim().length === 0 ? false : sendToDesktop({ type: "offer", sdp })),
    sendIce: (candidate) => sendToDesktop({ type: "ice", candidate }),
    sendCameraStopped() {
      const ws = socket;
      if (!ws || ws.readyState !== OPEN || state.phase !== "paired") return false;
      ws.send(JSON.stringify({ type: "camera-stop" }));
      return true;
    },
    leave() {
      intentional = true;
      const ws = socket;
      if (ws && ws.readyState === OPEN && desktopPeerId) {
        try {
          ws.send(JSON.stringify({ type: "disconnect-peer", peerId: desktopPeerId }));
        } catch {
          // The socket is going away anyway.
        }
      }
      options.store.clear();
      desktopPeerId = null;
      reconnecting = false;
      if (reconnectTimer !== null) {
        clearTimer(reconnectTimer);
        reconnectTimer = null;
      }
      settle({ ok: false, reason: "network", message: "Pairing cancelled." });
      closeSocket();
      setState({ phase: "idle" });
    },
    reset() {
      if (state.phase === "ended") {
        intentional = false;
        setState({ phase: "idle" });
      }
    },
    networkOnline() {
      if (!reconnecting || disposed) return;
      if (reconnectTimer !== null) {
        clearTimer(reconnectTimer);
        reconnectTimer = null;
      }
      void attemptResume();
    },
    dispose() {
      disposed = true;
      intentional = true;
      if (reconnectTimer !== null) clearTimer(reconnectTimer);
      reconnectTimer = null;
      settle({ ok: false, reason: "network", message: "Pairing cancelled." });
      closeSocket();
      stateHandlers.clear();
      messageHandlers.clear();
    },
  };
}
