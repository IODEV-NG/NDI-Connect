import { broadcast } from "./signaling";
import { getSessionId, getDesktopId, getPeerId } from "./peer";

export function sendToSession(message: object) {
  const sessionId = getSessionId();
  if (!sessionId) {
    console.warn("[session] No active session");
    return;
  }
  broadcast({ ...message, sessionId });
}

export function isSessionActive(): boolean {
  return getSessionId() != null;
}

export function getSessionInfo() {
  return {
    id: getSessionId() ?? "",
    desktopId: getDesktopId(),
    peerId: getPeerId(),
  };
}

// Register a peer in the current session
export function registerPeerInSession(peerId: string, role: "sender" | "receiver") {
  const sessionId = getSessionId();
  if (!sessionId) {
    console.warn("[session] No active session");
    return;
  }
  broadcast({
    type: "peer-registered",
    sessionId,
    peerId,
    role,
  });
}