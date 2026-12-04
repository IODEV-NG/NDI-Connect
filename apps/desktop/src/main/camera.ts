import { createSession, destroySession, getSession, getActiveSessions } from "./sessions";
import { getPeerId } from "./peer";

export {
  createSession,
  destroySession,
  getSession,
  getActiveSessions,
  getPeerId,
};

// Start transmitting from a peer's camera
export async function startTransmit(peerId: string, constraints?: MediaStreamConstraints): Promise<{ ok: boolean; error?: string }> {
  // The actual camera access is handled by the renderer process
  // This function just broadcasts the intent to start transmitting
  const sessionId = await import("./peer").then(m => m.getSessionId());
  if (!sessionId) {
    return { ok: false, error: "No active session" };
  }

  broadcast({
    type: "start-transmit",
    sessionId,
    peerId,
  });

  return { ok: true };
}

// Stop transmitting from a peer's camera
export async function stopTransmit(peerId: string): Promise<{ ok: boolean; error?: string }> {
  const sessionId = await import("./peer").then(m => m.getSessionId());
  if (!sessionId) {
    return { ok: false, error: "No active session" };
  }

  broadcast({
    type: "stop-transmit",
    sessionId,
    peerId,
  });

  // Stop the camera stream in the renderer
  if (getPeerId() === peerId) {
    const tracks = await navigator.mediaDevices.getUserMedia({ video: true })
      .then(stream => {
        stream.getTracks().forEach(track => track.stop());
        return true;
      })
      .catch(() => false);
  }

  return { ok: true };
}

// Get camera constraints for the given configuration
export function getCameraConstraints(
  width: number = 1280,
  height: number = 720,
  frameRate: number = 30,
  facingMode: "user" | "environment" = "user"
): MediaStreamConstraints {
  return {
    video: {
      width: { ideal: width, min: 640, max: 1920 },
      height: { ideal: height, min: 480, max: 1080 },
      frameRate: { ideal: frameRate, min: 15, max: 30 },
      facingMode: facingMode,
    },
    audio: false,
  };
}