/** Pure display helpers for pairing and signaling status (unit-tested). */
import type { DesktopPairingState } from "./env";

export type SignalingTone = "ok" | "warn" | "bad" | "idle";

export interface SignalingView {
  label: string;
  tone: SignalingTone;
  connected: boolean;
}

export function signalingView(status: DesktopPairingState["status"] | null): SignalingView {
  switch (status) {
    case "waiting":
    case "paired":
      return { label: "Signaling connected", tone: "ok", connected: true };
    case "registering":
      return { label: "Signaling connecting…", tone: "warn", connected: false };
    case "error":
      return { label: "Signaling error", tone: "bad", connected: false };
    default:
      return { label: "Signaling offline", tone: "bad", connected: false };
  }
}

/** The address a phone opens. `?code=` lets the phone pre-fill the pairing code. */
export function buildConnectUrl(base: string | null, code: string | null): string | null {
  if (!base) return null;
  const trimmed = base.replace(/\/+$/, "");
  return code ? `${trimmed}/?code=${encodeURIComponent(code)}` : `${trimmed}/`;
}

export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** Splits a pairing code for readability: 123456 -> "123 456". */
export function groupCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}
