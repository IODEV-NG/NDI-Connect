import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface SignalingClientProviderProps {
  children: ReactNode;
}

export type SignalingMode = 'sender' | 'receiver';

export type SignalingStatus =
  | 'init'
  | 'connecting'
  | 'registered'
  | 'paired'
  | 'connected'
  | 'sending'
  | 'receiving'
  | 'stopped'
  | 'error';

export interface PeerInfo {
  peerId: string;
  name: string | null;
  role: 'desktop' | 'mobile';
  sessionId: string | null;
}

export interface ConnectionInfo {
  peerId: string;
  sessionId: string | null;
  connectedAt: number;
  peerName: string | null;
}

export interface WebSocketState {
  readyState: number;
  lastMessageAt: number | null;
  reconnectAttempts: number;
  lastError: string | null;
}

export interface SignalingClientState {
  status: SignalingStatus;
  mode: SignalingMode | null;
  peerId: string | null;
  sessionId: string | null;
  connectedAt: number | null;
  disconnectedAt: number | null;
  lastHeartbeatAt: number | null;
  heartbeatCount: number;
  reconnectAttempts: number;
  maxReconnectAttempts: number;
  lastError: string | null;
  lastMessageAt: number | null;
  wsState: WebSocketState;
  pendingOffers: Record<string, RTCSessionDescriptionInit>;
  pendingAnswers: Record<string, RTCSessionDescriptionInit>;
  pendingIceCandidates: Record<string, RTCIceCandidateInit[]>;
  remoteStream: MediaStream | null;
  localStream: MediaStream | null;
  localTrack: MediaStreamTrack | null;
  selectedDeviceId: string | null;
  facingMode: 'user' | 'environment';
  isReceiverReady: boolean;
  isPairingCodeUsed: boolean;
  lastPeerInfo: PeerInfo | null;
  lastConnectionInfo: ConnectionInfo | null;
}

/** Reasons the signaling server can reject a pairing attempt with. */
export type ServerPairFailureReason =
  | 'invalid-code'
  | 'expired-code'
  | 'code-already-used'
  | 'desktop-offline'
  | 'already-paired'
  | 'invalid-request';

export type PairFailureReason = ServerPairFailureReason | 'timeout' | 'network';

export type PairResult =
  | { ok: true; sessionId: string; desktopPeerId: string }
  | { ok: false; reason: PairFailureReason; message: string };

interface SignalingClientContextValue {
  state: SignalingClientState;
  setStatus: (status: SignalingStatus) => void;
  /**
   * Resolves only after the server confirms pairing with a `paired` message.
   * An open WebSocket on its own is never treated as a successful pairing.
   */
  pair: (code: string) => Promise<PairResult>;
  connect: (params?: { mode?: SignalingMode; code?: string; peerId?: string }) => Promise<void>;
  disconnect: () => Promise<void>;
  sendStop: () => Promise<void>;
  /** Sends the camera offer to the paired desktop. False when it cannot be sent. */
  sendOffer: (sdp: string) => boolean;
  /** Sends one ICE candidate to the paired desktop. False when it cannot be sent. */
  sendIce: (candidate: RTCIceCandidateInit | null) => boolean;
  register: (peerId: string, mode: SignalingMode) => Promise<void>;
  unregister: () => Promise<void>;
  onMessage: (handler: (message: unknown) => void) => () => void;
  setLocalStream: (stream: MediaStream | null) => void;
  setLocalTrack: (track: MediaStreamTrack | null) => void;
  setRemoteStream: (stream: MediaStream | null) => void;
  setMode: (mode: SignalingMode) => void;
  setPeerId: (peerId: string) => void;
  setSessionId: (sessionId: string) => void;
  setSelectedDeviceId: (deviceId: string | null) => void;
  setFacingMode: (facingMode: 'user' | 'environment') => void;
  setIsReceiverReady: (ready: boolean) => void;
  setIsPairingCodeUsed: (used: boolean) => void;
  setLastPeerInfo: (info: PeerInfo | null) => void;
  setLastConnectionInfo: (info: ConnectionInfo | null) => void;
  getStatus: () => SignalingStatus;
  getPeerId: () => string | null;
  getSessionId: () => string | null;
  getConnectedAt: () => number | null;
  getLastHeartbeatAt: () => number | null;
  getReconnectAttempts: () => number;
  getIsConnected: () => boolean;
  getIsRegistered: () => boolean;
  getIsPaired: () => boolean;
  getIsSending: () => boolean;
  getIsReceiving: () => boolean;
  getLastError: () => string | null;
  clearError: () => void;
}

const DEFAULT_SIGNALING_PORT = 8787;
const SIGNALING_PATH = '/signaling';
const CONNECT_TIMEOUT_MS = 8000;
const PAIR_TIMEOUT_MS = 10000;

/**
 * The signaling server address comes from VITE_SIGNALING_URL when provided.
 * Otherwise it is derived from the page host, so a phone that loaded the dev
 * server over the LAN connects to the development machine on port 8787
 * without any per-device configuration.
 */
export function resolveSignalingUrl(): string {
  const configured = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (configured) {
    return configured;
  }

  if (typeof window !== 'undefined' && window.location.hostname) {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${window.location.hostname}:${DEFAULT_SIGNALING_PORT}${SIGNALING_PATH}`;
  }

  return `ws://127.0.0.1:${DEFAULT_SIGNALING_PORT}${SIGNALING_PATH}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function toServerReason(value: unknown): ServerPairFailureReason {
  switch (value) {
    case 'invalid-code':
    case 'expired-code':
    case 'code-already-used':
    case 'desktop-offline':
    case 'already-paired':
    case 'invalid-request':
      return value;
    default:
      return 'invalid-request';
  }
}

const PAIR_REASON_MESSAGES: Record<ServerPairFailureReason, string> = {
  'invalid-code': 'That pairing code is not valid.',
  'expired-code': 'That pairing code has expired. Ask the desktop for a new one.',
  'code-already-used': 'That pairing code has already been used.',
  'desktop-offline': 'The desktop is not connected to the signaling server.',
  'already-paired': 'This desktop is already paired with a device.',
  'invalid-request': 'The pairing request was rejected.',
};

const initialState: SignalingClientState = {
  status: 'init',
  mode: null,
  peerId: null,
  sessionId: null,
  connectedAt: null,
  disconnectedAt: null,
  lastHeartbeatAt: null,
  heartbeatCount: 0,
  reconnectAttempts: 0,
  maxReconnectAttempts: 5,
  lastError: null,
  lastMessageAt: null,
  wsState: { readyState: 0, lastMessageAt: null, reconnectAttempts: 0, lastError: null },
  pendingOffers: {},
  pendingAnswers: {},
  pendingIceCandidates: {},
  remoteStream: null,
  localStream: null,
  localTrack: null,
  selectedDeviceId: null,
  facingMode: 'user',
  isReceiverReady: false,
  isPairingCodeUsed: false,
  lastPeerInfo: null,
  lastConnectionInfo: null,
};

interface PendingPair {
  resolve: (result: PairResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

const SignalingClientContext = createContext<SignalingClientContextValue | null>(null);

export function SignalingClientProvider({ children }: SignalingClientProviderProps) {
  const [state, setState] = useState<SignalingClientState>(initialState);
  const wsRef = useRef<WebSocket | null>(null);
  const messageHandlersRef = useRef(new Set<(message: unknown) => void>());
  const pendingPairRef = useRef<PendingPair | null>(null);
  const intentionalCloseRef = useRef(false);
  const mobilePeerIdRef = useRef(`mobile-${Math.random().toString(36).slice(2, 10)}`);
  const desktopPeerIdRef = useRef<string | null>(null);

  const setStatus = useCallback((status: SignalingStatus) => {
    setState((prev) => ({ ...prev, status }));
  }, []);

  const setWsState = useCallback((wsState: Partial<WebSocketState>) => {
    setState((prev) => ({
      ...prev,
      wsState: { ...prev.wsState, ...wsState },
    }));
  }, []);

  const settlePair = useCallback((result: PairResult) => {
    const pending = pendingPairRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingPairRef.current = null;
    pending.resolve(result);
  }, []);

  const handleMessage = useCallback(
    (raw: unknown) => {
      const message = asRecord(raw);
      if (!message) {
        setState((prev) => ({ ...prev, lastError: 'Received a malformed signaling message' }));
        return;
      }

      setWsState({ lastMessageAt: Date.now() });

      switch (message.type) {
        case 'paired': {
          const sessionId = message.sessionId;
          const desktopPeerId = message.desktopPeerId;
          const mobilePeerId = message.mobilePeerId;
          if (!isString(sessionId) || !isString(desktopPeerId) || !isString(mobilePeerId)) {
            setState((prev) => ({ ...prev, lastError: 'Received an incomplete pairing confirmation' }));
            return;
          }

          const connectedAt = Date.now();
          desktopPeerIdRef.current = desktopPeerId;
          setState((prev) => ({
            ...prev,
            status: 'paired',
            sessionId,
            connectedAt,
            lastError: null,
            lastPeerInfo: {
              peerId: desktopPeerId,
              name: isString(message.desktopName) ? message.desktopName : null,
              role: 'desktop',
              sessionId,
            },
            lastConnectionInfo: {
              peerId: desktopPeerId,
              sessionId,
              connectedAt,
              peerName: isString(message.desktopName) ? message.desktopName : null,
            },
            isPairingCodeUsed: true,
          }));
          settlePair({ ok: true, sessionId, desktopPeerId });
          break;
        }
        case 'pair-error': {
          const reason = toServerReason(message.reason);
          const detail = isString(message.message) ? message.message : PAIR_REASON_MESSAGES[reason];
          setState((prev) => ({ ...prev, status: 'error', lastError: detail }));
          settlePair({ ok: false, reason, message: detail });
          break;
        }
        case 'error': {
          const detail = isString(message.message) ? message.message : 'Signaling server error';
          setState((prev) => ({ ...prev, lastError: detail }));
          settlePair({ ok: false, reason: 'invalid-request', message: detail });
          break;
        }
        case 'peer-left': {
          if (message.role === 'desktop') {
            setState((prev) => ({
              ...prev,
              status: 'stopped',
              sessionId: null,
              connectedAt: null,
              lastError: 'The desktop disconnected.',
            }));
            settlePair({
              ok: false,
              reason: 'desktop-offline',
              message: 'The desktop disconnected.',
            });
          }
          break;
        }
        case 'offer': {
          const from = message.from;
          const sdp = message.sdp;
          if (!isString(from) || !isString(sdp) || sdp.length === 0) {
            setState((prev) => ({ ...prev, lastError: 'Received a malformed offer' }));
            break;
          }
          setState((prev) => ({
            ...prev,
            pendingOffers: { ...prev.pendingOffers, [from]: { type: 'offer', sdp } },
          }));
          break;
        }
        case 'answer': {
          const from = message.from;
          const sdp = message.sdp;
          if (!isString(from) || !isString(sdp) || sdp.length === 0) {
            setState((prev) => ({ ...prev, lastError: 'Received a malformed answer' }));
            break;
          }
          setState((prev) => ({
            ...prev,
            pendingAnswers: { ...prev.pendingAnswers, [from]: { type: 'answer', sdp } },
          }));
          break;
        }
        case 'ice': {
          const from = message.from;
          const candidate = message.candidate;
          if (!isString(from) || (candidate !== null && typeof candidate !== 'object')) {
            setState((prev) => ({ ...prev, lastError: 'Received a malformed ICE candidate' }));
            break;
          }
          setState((prev) => ({
            ...prev,
            pendingIceCandidates: {
              ...prev.pendingIceCandidates,
              [from]: [
                ...(prev.pendingIceCandidates[from] ?? []),
                candidate as RTCIceCandidateInit,
              ],
            },
          }));
          break;
        }
        default:
          break;
      }

      for (const handler of messageHandlersRef.current) {
        handler(raw);
      }
    },
    [settlePair, setWsState]
  );

  const openSocket = useCallback(async (): Promise<WebSocket> => {
    const existing = wsRef.current;
    if (existing && existing.readyState === WebSocket.OPEN) {
      return existing;
    }
    if (existing) {
      existing.close();
      wsRef.current = null;
    }

    const url = resolveSignalingUrl();
    const ws = new WebSocket(url);
    wsRef.current = ws;
    intentionalCloseRef.current = false;

    ws.onmessage = (event: MessageEvent) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        setState((prev) => ({ ...prev, lastError: 'Received a malformed signaling message' }));
        return;
      }
      handleMessage(parsed);
    };

    ws.onerror = () => {
      setWsState({ lastError: 'WebSocket error' });
    };

    ws.onclose = () => {
      setWsState({ readyState: ws.readyState, lastMessageAt: null });
      wsRef.current = null;
      desktopPeerIdRef.current = null;
      if (intentionalCloseRef.current) {
        intentionalCloseRef.current = false;
        return;
      }
      setState((prev) => ({
        ...prev,
        status: 'stopped',
        lastError: prev.lastError ?? 'The signaling connection closed.',
      }));
      settlePair({
        ok: false,
        reason: 'network',
        message: 'The signaling connection closed.',
      });
    };

    setState((prev) => ({ ...prev, status: 'connecting', lastError: null }));

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out connecting to ${url}`));
        }, CONNECT_TIMEOUT_MS);

        ws.addEventListener(
          'open',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );

        ws.addEventListener(
          'error',
          () => {
            clearTimeout(timer);
            reject(new Error(`Could not reach the signaling server at ${url}`));
          },
          { once: true }
        );
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : `Could not reach the signaling server at ${url}`;
      setState((prev) => ({ ...prev, status: 'error', lastError: message }));
      throw new Error(message);
    }

    setWsState({ readyState: ws.readyState, lastMessageAt: Date.now() });
    return ws;
  }, [handleMessage, settlePair, setWsState]);

  const pair = useCallback(
    async (code: string): Promise<PairResult> => {
      const pairingCode = code.trim();
      if (!/^\d{6}$/.test(pairingCode)) {
        return {
          ok: false,
          reason: 'invalid-request',
          message: 'Enter the 6-digit code shown on the desktop.',
        };
      }

      if (pendingPairRef.current) {
        return {
          ok: false,
          reason: 'already-paired',
          message: 'A pairing attempt is already in progress.',
        };
      }

      let ws: WebSocket;
      try {
        ws = await openSocket();
      } catch (error) {
        return {
          ok: false,
          reason: 'network',
          message:
            error instanceof Error ? error.message : 'Could not reach the signaling server.',
        };
      }

      setState((prev) => ({
        ...prev,
        status: 'connecting',
        mode: 'sender',
        lastError: null,
      }));

      const confirmation = new Promise<PairResult>((resolve) => {
        const timer = setTimeout(() => {
          pendingPairRef.current = null;
          resolve({
            ok: false,
            reason: 'timeout',
            message: 'The desktop did not confirm pairing in time.',
          });
        }, PAIR_TIMEOUT_MS);

        pendingPairRef.current = { resolve, timer };
      });

      ws.send(
        JSON.stringify({
          type: 'pair',
          pairingCode,
          mobilePeerId: mobilePeerIdRef.current,
          mobileName: 'Mobile',
        })
      );

      return confirmation;
    },
    [openSocket]
  );

  const connect = useCallback(
    async (params?: {
      mode?: SignalingMode;
      code?: string;
      peerId?: string;
    }): Promise<void> => {
      const mode = params?.mode;
      const peerId = params?.peerId;
      if (mode) {
        setState((prev) => ({ ...prev, mode: prev.mode ?? mode }));
      }
      if (peerId) {
        setState((prev) => ({ ...prev, peerId: prev.peerId ?? peerId }));
      }
      await openSocket();
    },
    [openSocket]
  );

  const disconnect = useCallback(async (): Promise<void> => {
    settlePair({ ok: false, reason: 'network', message: 'Pairing cancelled.' });

    intentionalCloseRef.current = true;
    desktopPeerIdRef.current = null;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.close();
    }

    setState((prev) => ({
      ...prev,
      status: 'stopped',
      sessionId: null,
      connectedAt: null,
      disconnectedAt: Date.now(),
      lastPeerInfo: null,
      lastConnectionInfo: null,
      remoteStream: null,
      localStream: null,
      localTrack: null,
    }));
    return Promise.resolve();
  }, [settlePair]);

  const sendStop = useCallback(async (): Promise<void> => {
    const ws = wsRef.current;
    const desktopPeerId = desktopPeerIdRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && desktopPeerId) {
      ws.send(JSON.stringify({ type: 'disconnect-peer', peerId: desktopPeerId }));
    }
    setState((prev) => ({ ...prev, status: 'stopped' }));
    return Promise.resolve();
  }, []);

  const sendToDesktop = useCallback((message: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    const desktopPeerId = desktopPeerIdRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !desktopPeerId) {
      return false;
    }
    ws.send(JSON.stringify({ ...message, from: mobilePeerIdRef.current, to: desktopPeerId }));
    return true;
  }, []);

  const sendOffer = useCallback(
    (sdp: string): boolean => {
      if (sdp.trim().length === 0) {
        return false;
      }
      return sendToDesktop({ type: 'offer', sdp });
    },
    [sendToDesktop]
  );

  const sendIce = useCallback(
    (candidate: RTCIceCandidateInit | null): boolean => sendToDesktop({ type: 'ice', candidate }),
    [sendToDesktop]
  );

  const register = useCallback(async (peerId: string, mode: SignalingMode): Promise<void> => {
    // Identity is assigned locally; the server identifies the mobile by the
    // mobilePeerId sent with the pairing request.
    setState((prev) => ({
      ...prev,
      peerId,
      mode,
      status: prev.status === 'paired' ? prev.status : 'registered',
    }));
    return Promise.resolve();
  }, []);

  const unregister = useCallback(async (): Promise<void> => {
    setState((prev) => ({
      ...prev,
      status: 'init',
      peerId: null,
      sessionId: null,
    }));
    return Promise.resolve();
  }, []);

  const onMessage = useCallback((handler: (message: unknown) => void): (() => void) => {
    // Multiple consumers (UI, WebRTC) may listen at the same time.
    messageHandlersRef.current.add(handler);
    return () => {
      messageHandlersRef.current.delete(handler);
    };
  }, []);

  const setLocalStream = useCallback((stream: MediaStream | null) => {
    setState((prev) => ({ ...prev, localStream: stream }));
  }, []);

  const setLocalTrack = useCallback((track: MediaStreamTrack | null) => {
    setState((prev) => ({ ...prev, localTrack: track }));
  }, []);

  const setRemoteStream = useCallback((stream: MediaStream | null) => {
    setState((prev) => ({ ...prev, remoteStream: stream }));
  }, []);

  const setMode = useCallback((mode: SignalingMode) => {
    setState((prev) => ({ ...prev, mode }));
  }, []);

  const setPeerId = useCallback((peerId: string) => {
    setState((prev) => ({ ...prev, peerId }));
  }, []);

  const setSessionId = useCallback((sessionId: string) => {
    setState((prev) => ({ ...prev, sessionId }));
  }, []);

  const setSelectedDeviceId = useCallback((deviceId: string | null) => {
    setState((prev) => ({ ...prev, selectedDeviceId: deviceId }));
  }, []);

  const setFacingMode = useCallback((facingMode: 'user' | 'environment') => {
    setState((prev) => ({ ...prev, facingMode }));
  }, []);

  const setIsReceiverReady = useCallback((ready: boolean) => {
    setState((prev) => ({ ...prev, isReceiverReady: ready }));
  }, []);

  const setIsPairingCodeUsed = useCallback((used: boolean) => {
    setState((prev) => ({ ...prev, isPairingCodeUsed: used }));
  }, []);

  const setLastPeerInfo = useCallback((info: PeerInfo | null) => {
    setState((prev) => ({ ...prev, lastPeerInfo: info }));
  }, []);

  const setLastConnectionInfo = useCallback((info: ConnectionInfo | null) => {
    setState((prev) => ({ ...prev, lastConnectionInfo: info }));
  }, []);

  const getStatus = useCallback(() => state.status, [state.status]);
  const getPeerId = useCallback(() => state.peerId, [state.peerId]);
  const getSessionId = useCallback(() => state.sessionId, [state.sessionId]);
  const getConnectedAt = useCallback(() => state.connectedAt, [state.connectedAt]);
  const getLastHeartbeatAt = useCallback(() => state.lastHeartbeatAt, [state.lastHeartbeatAt]);
  const getReconnectAttempts = useCallback(() => state.reconnectAttempts, [state.reconnectAttempts]);
  const getIsConnected = useCallback(
    () =>
      state.status === 'paired' ||
      state.status === 'connected' ||
      state.status === 'sending' ||
      state.status === 'receiving',
    [state.status]
  );
  const getIsRegistered = useCallback(() => state.status === 'registered', [state.status]);
  const getIsPaired = useCallback(() => state.status === 'paired', [state.status]);
  const getIsSending = useCallback(() => state.status === 'sending', [state.status]);
  const getIsReceiving = useCallback(() => state.status === 'receiving', [state.status]);
  const getLastError = useCallback(() => state.lastError, [state.lastError]);

  const clearError = useCallback(() => {
    setState((prev) => ({ ...prev, lastError: null }));
  }, []);

  useEffect(() => {
    return () => {
      const ws = wsRef.current;
      wsRef.current = null;
      intentionalCloseRef.current = true;
      const pending = pendingPairRef.current;
      if (pending) {
        clearTimeout(pending.timer);
        pendingPairRef.current = null;
      }
      ws?.close();
    };
  }, []);

  return (
    <SignalingClientContext.Provider
      value={{
        state,
        setStatus,
        pair,
        connect,
        disconnect,
        sendStop,
        sendOffer,
        sendIce,
        register,
        unregister,
        onMessage,
        setLocalStream,
        setLocalTrack,
        setRemoteStream,
        setMode,
        setPeerId,
        setSessionId,
        setSelectedDeviceId,
        setFacingMode,
        setIsReceiverReady,
        setIsPairingCodeUsed,
        setLastPeerInfo,
        setLastConnectionInfo,
        getStatus,
        getPeerId,
        getSessionId,
        getConnectedAt,
        getLastHeartbeatAt,
        getReconnectAttempts,
        getIsConnected,
        getIsRegistered,
        getIsPaired,
        getIsSending,
        getIsReceiving,
        getLastError,
        clearError,
      }}
    >
      {children}
    </SignalingClientContext.Provider>
  );
}

export function useSignaling(): SignalingClientContextValue {
  const context = useContext(SignalingClientContext);
  if (!context) {
    throw new Error('useSignaling must be used within a SignalingClientProvider');
  }
  return context;
}

export { SignalingClientContext };
export type { SignalingClientContextValue };
