/** Which of the six phone screens to show. Pure, so every state is tested. */
import type { LinkState } from "./camera-link";

export type PhoneScreen =
  | "pairing" // 1. enter code
  | "waiting" // 2. connected, camera not ready yet
  | "preview" // 3. camera preview, not transmitting
  | "transmitting" // 4. live
  | "reconnecting" // 5. link dropped, resuming
  | "disconnected"; // 6. ended / error

export function deriveScreen(input: {
  link: LinkState;
  hasCameraStream: boolean;
  wantTransmit: boolean;
}): PhoneScreen {
  const { link, hasCameraStream, wantTransmit } = input;
  switch (link.phase) {
    case "idle":
    case "connecting":
      return "pairing";
    case "reconnecting":
      return "reconnecting";
    case "ended":
      return "disconnected";
    case "paired":
      if (!hasCameraStream) return "waiting";
      return wantTransmit ? "transmitting" : "preview";
    default:
      return "pairing";
  }
}

/** Reads a pairing code from a URL query (`?code=123456`), or null. */
export function parseCodeFromSearch(search: string): string | null {
  try {
    const value = new URLSearchParams(search).get("code");
    return value && /^\d{6}$/.test(value.trim()) ? value.trim() : null;
  } catch {
    return null;
  }
}
