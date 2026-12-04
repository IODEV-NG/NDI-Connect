import { useCallback, useEffect, useRef } from 'react';
import {
  useSignaling as useSignalingContext,
  type PairResult,
} from '../services/SignalingClientProvider';

interface UseSignalingReturn {
  localPeerId: string | null;
  remotePeerId: string | null;
  localSessionId: string | null;
  remoteSessionId: string | null;
  localRole: 'sender' | 'receiver' | null;
  remoteRole: 'sender' | 'receiver' | null;
  localName: string | null;
  remoteName: string | null;
  isConnected: boolean;
  isReconnecting: boolean;
  connectionState: globalThis.RTCPeerConnectionState | null;
  signalingState: globalThis.RTCSignalingState | null;
  isRegistered: boolean;
  isPaired: boolean;
  isSending: boolean;
  isReceiving: boolean;
  isTransmitting: boolean;
  lastHeartbeatAt: number | null;
  heartbeatCount: number;
  reconnectAttempts: number;
  peerId: string | null;
  sessionId: string | null;
  status: 'init' | 'connecting' | 'registered' | 'paired' | 'connected' | 'sending' | 'receiving' | 'stopped' | 'error';
  error: string | null;
  lastError: string | null;
  lastMessageAt: number | null;
  wsState: {
    readyState: number;
    lastMessageAt: number | null;
    reconnectAttempts: number;
    lastError: string | null;
  };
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
  lastPeerInfo: {
    peerId: string;
    name: string | null;
    role: 'desktop' | 'mobile';
    sessionId: string | null;
  } | null;
  lastConnectionInfo: {
    peerId: string;
    sessionId: string | null;
    connectedAt: number;
    peerName: string | null;
  } | null;
  pair: (code: string) => Promise<PairResult>;
  connect: (params?: { mode?: 'sender' | 'receiver'; code?: string; peerId?: string }) => Promise<void>;
  disconnect: () => Promise<void>;
  sendStop: () => Promise<void>;
  sendOffer: (sdp: string) => boolean;
  sendIce: (candidate: RTCIceCandidateInit | null) => boolean;
  register: (peerId: string, mode: 'sender' | 'receiver') => Promise<void>;
  unregister: () => Promise<void>;
  onMessage: (handler: (message: unknown) => void) => () => void;
  setLocalStream: (stream: MediaStream | null) => void;
  setLocalTrack: (track: MediaStreamTrack | null) => void;
  setRemoteStream: (stream: MediaStream | null) => void;
  setMode: (mode: 'sender' | 'receiver') => void;
  setPeerId: (peerId: string) => void;
  setSessionId: (sessionId: string) => void;
  setSelectedDeviceId: (deviceId: string | null) => void;
  setFacingMode: (facingMode: 'user' | 'environment') => void;
  setIsReceiverReady: (ready: boolean) => void;
  setIsPairingCodeUsed: (used: boolean) => void;
  setLastPeerInfo: (info: {
    peerId: string;
    name: string | null;
    role: 'desktop' | 'mobile';
    sessionId: string | null;
  } | null) => void;
  setLastConnectionInfo: (info: {
    peerId: string;
    sessionId: string | null;
    connectedAt: number;
    peerName: string | null;
  } | null) => void;
  startTransmitting: () => Promise<void>;
  stopTransmitting: () => Promise<void>;
  getStatus: () => 'init' | 'connecting' | 'registered' | 'paired' | 'connected' | 'sending' | 'receiving' | 'stopped' | 'error';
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

declare global {
  interface Window {
    electronAPI?: {
      send?: (channel: string, data: unknown) => void;
      on?: (channel: string, handler: (event: { data: unknown }) => void) => void;
      removeAllListeners?: (channel: string) => void;
    };
  }
}

export function useSignaling(): UseSignalingReturn {
  const signaling = useSignalingContext();
  const { state, setStatus, pair: pairWithServer, connect, disconnect, sendStop, sendOffer, sendIce, register, unregister, onMessage, setLocalStream, setLocalTrack, setRemoteStream, setMode, setPeerId, setSessionId, setSelectedDeviceId, setFacingMode, setIsReceiverReady, setIsPairingCodeUsed, setLastPeerInfo, setLastConnectionInfo, getStatus, getPeerId, getSessionId, getConnectedAt, getLastHeartbeatAt, getReconnectAttempts, getIsConnected, getIsRegistered, getIsPaired, getIsSending, getIsReceiving, getLastError, clearError } = signaling;

  const messageRef = useRef<(message: unknown) => void>(() => {});

  const handleSignalingMessage = useCallback((raw: unknown) => {
    messageRef.current(raw);
  }, []);

  useEffect(() => {
    const unsubscribe = onMessage(handleSignalingMessage);
    return unsubscribe;
  }, [onMessage, handleSignalingMessage]);

  useEffect(() => {
    const electronAPI = window.electronAPI;
    if (!electronAPI) return;

    electronAPI.on?.('signaling:message', (event: { data: unknown }) => {
      handleSignalingMessage(event.data);
    });
    return () => {
      electronAPI.removeAllListeners?.('signaling:message');
    };
  }, [handleSignalingMessage]);

  const pair = useCallback(
    (code: string): Promise<PairResult> => pairWithServer(code),
    [pairWithServer]
  );

  const startTransmitting = useCallback(async (): Promise<void> => {
    setStatus('sending');
  }, [setStatus]);

  const stopTransmitting = useCallback(async (): Promise<void> => {
    // Stopping the camera stream must not tear down the pairing; the WebRTC
    // sender is closed by the caller.
    setStatus('paired');
  }, [setStatus]);

  return {
    localPeerId: state.peerId,
    remotePeerId: null,
    localSessionId: state.sessionId,
    remoteSessionId: null,
    localRole: state.mode,
    remoteRole: null,
    localName: null,
    remoteName: null,
    isConnected: getIsConnected(),
    isReconnecting: state.status === 'connecting',
    connectionState: null,
    signalingState: null,
    isRegistered: getIsRegistered(),
    isPaired: getIsPaired(),
    isSending: getIsSending(),
    isReceiving: getIsReceiving(),
    isTransmitting: state.status === 'sending',
    lastHeartbeatAt: state.lastHeartbeatAt,
    heartbeatCount: state.heartbeatCount,
    reconnectAttempts: state.reconnectAttempts,
    peerId: state.peerId,
    sessionId: state.sessionId,
    status: state.status,
    error: state.lastError,
    lastError: state.lastError,
    lastMessageAt: state.wsState.lastMessageAt,
    wsState: state.wsState,
    pendingOffers: state.pendingOffers,
    pendingAnswers: state.pendingAnswers,
    pendingIceCandidates: state.pendingIceCandidates,
    remoteStream: state.remoteStream,
    localStream: state.localStream,
    localTrack: state.localTrack,
    selectedDeviceId: state.selectedDeviceId,
    facingMode: state.facingMode,
    isReceiverReady: state.isReceiverReady,
    isPairingCodeUsed: state.isPairingCodeUsed,
    lastPeerInfo: state.lastPeerInfo,
    lastConnectionInfo: state.lastConnectionInfo,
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
    startTransmitting,
    stopTransmitting,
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
  };
}
