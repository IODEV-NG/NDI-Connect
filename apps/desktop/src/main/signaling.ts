import { WebSocket } from "ws";
import { getSession, destroySession, createSession, startCamera, stopCamera, getActiveSessions } from "./camera";
import type { SignalingMessage, SignalingProtocol, MessageCallback } from "../../shared/protocol";
import { v4 as uuidv4 } from "uuid";

// We use a simple singleton model for the signaling WebSocket in the main process.
// In production, we would use a dedicated signaling service with proper authentication.
// For the MVP, we assume localhost:8787 signaling server.

export interface DesktopSignalingState {
  ws: WebSocket | null;
  sessionId: string | null;
  pairingCode: string | null;
  connected: boolean;
  peerIds: string[];
  pendingOffers: Map<string, RTCSessionDescriptionInit>;
  pendingAnswers: Map<string, RTCSessionDescriptionInit>;
  pendingIceCandidates: Map<string, RTCIceCandidateInit[]>;
}

export const state: DesktopSignalingState = {
  ws: null,
  sessionId: null,
  pairingCode: null,
  connected: false,
  peerIds: [],
  pendingOffers: new Map(),
  pendingAnswers: new Map(),
  pendingIceCandidates: new Map(),
};

let reconnectTimer: NodeJS.Timeout | null = null;

export function startSignaling(wsUrl: string, onMessage: MessageCallback) {
  if (state.ws) {
    state.ws.close();
  }

  const ws = new WebSocket(wsUrl);

  ws.on("open", () => {
    state.connected = true;
    console.log("[signaling] WebSocket connected");

    // Generate a new session and pairing code
    state.sessionId = uuidv4();
    state.pairingCode = Math.random().toString(36).substring(2, 8).padStart(6, "0");

    // Notify the signaling server that we are the desktop
    broadcast({
      type: "register-desktop",
      sessionId: state.sessionId,
      pairingCode: state.pairingCode,
    });
  });

  ws.on("message", (data: WebSocket.Data) => {
    try {
      const msg: SignalingMessage = JSON.parse(data.toString());
      onMessage(msg);
    } catch (err) {
      console.warn("[signaling] Failed to parse message:", err);
    }
  });

  ws.on("close", (code: number, reason: Buffer) => {
    state.connected = false;
    console.log(`[signaling] WebSocket closed: ${code} ${reason.toString()}`);
    scheduleReconnect(wsUrl, onMessage);
  });

  ws.on("error", (err: Error) => {
    console.warn("[signaling] WebSocket error:", err.message);
  });

  state.ws = ws;
  return ws;
}

export function broadcast(msg: SignalingMessage) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(msg));
  } else {
    console.warn("[signaling] Cannot broadcast: WebSocket not open");
  }
}

export function scheduleReconnect(wsUrl: string, onMessage: MessageCallback) {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }

  reconnectTimer = setTimeout(() => {
    console.log("[signaling] Attempting reconnect...");
    startSignaling(wsUrl, onMessage);
  }, 3000);
}

export function registerPeer(peerId: string, session: { id: string }) {
  if (!state.peerIds.includes(peerId)) {
    state.peerIds.push(peerId);
  }

  // Create a camera session for this peer
  const cameraSession = createSession(peerId);
  if (cameraSession) {
    console.log(`[signaling] Created camera session for peer ${peerId}`);
  }
}

export function unregisterPeer(peerId: string) {
  state.peerIds = state.peerIds.filter((id) => id !== peerId);
  destroySession(peerId);
  state.pendingOffers.delete(peerId);
  state.pendingAnswers.delete(peerId);
  state.pendingIceCandidates.delete(peerId);

  console.log(`[signaling] Peer ${peerId} unregistered`);
}

export function disconnectPeer(peerId: string) {
  broadcast({ type: "disconnect-peer", sessionId: state.sessionId, peerId });
  unregisterPeer(peerId);
}

export function getPairingCode(): string | null {
  return state.pairingCode;
}

export function getSessionId(): string | null {
  return state.sessionId;
}

export function getConnectedPeers(): string[] {
  return [...state.peerIds];
}

export function getCameraSession(peerId: string) {
  const cameraSession = getSession(peerId);
  if (!cameraSession) {
    throw new Error(`No camera session for peer ${peerId}`);
  }
  return cameraSession;
}

export async function startTransmit(peerId: string, constraints?: MediaStreamConstraints) {
  const cameraSession = await startCamera(peerId, constraints);
  return cameraSession;
}

export async function stopTransmit(peerId: string) {
  return stopCamera(peerId);
}

export function getActiveCameraSessions() {
  return getActiveSessions();
}

// Initialize WebRTC peer connection for a given peer
export function createPeerConnection(peerId: string, constraints: RTCPeerConnectionConstraints = {}): RTCPeerConnection {
  const pc = new RTCPeerConnection(constraints);

  // Handle ICE candidates
  pc.onicecandidate = (event) => {
    if (event.candidate) {
      broadcast({
        type: "ice",
        sessionId: state.sessionId!,
        peerId,
        candidate: event.candidate.toJSON(),
      });
    }
  };

  // Handle track reception
  pc.ontrack = (event) => {
    const track = event.streams[0]?.getVideoTracks()[0];
    if (track) {
      console.log(`[signaling] Received video track from ${peerId}`);
    }
  };

  // Handle connection state changes
  pc.onconnectionstatechange = () => {
    console.log(`[signaling] Connection state for ${peerId}: ${pc.connectionState}`);
  };

  return pc;
}

// Exchange offer/answer
export function sendOffer(peerId: string, sdp: RTCSessionDescriptionInit) {
  broadcast({
    type: "offer",
    sessionId: state.sessionId!,
    peerId,
    sdp,
  });
}

export function sendAnswer(peerId: string, sdp: RTCSessionDescriptionInit) {
  broadcast({
    type: "answer",
    sessionId: state.sessionId!,
    peerId,
    sdp,
  });
}

export function handleMessage(msg: SignalingMessage) {
  // This function will be wired up by the main process
  console.log("[signaling] Handling message:", msg.type);
}