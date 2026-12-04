/**
 * When the phone's video connection fails (a Wi-Fi hiccup, a dropped first
 * connectivity check), the phone discards it and negotiates a fresh one. This
 * pure rule decides when, with backoff and a cap, so a bad connection heals
 * itself without the operator touching the phone, and never retries forever.
 */
export const CONNECT_TIMEOUT_MS = 8_000;
export const MAX_RECOVERY_ATTEMPTS = 5;
export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 8_000;

export type RecoveryDecision =
  | { action: "wait" }
  | { action: "restart"; reason: "failed" | "timeout"; delayMs: number; attempt: number }
  | { action: "give-up" };

export interface RecoveryInput {
  connectionState: string | null;
  iceState: string | null;
  /** Milliseconds since this connection attempt was started. */
  sinceStartMs: number;
  /** Restarts already performed since the last healthy connection. */
  attempts: number;
}

export function recoveryDelay(attempt: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
}

export function decideRecovery(input: RecoveryInput): RecoveryDecision {
  const { connectionState, iceState, sinceStartMs, attempts } = input;

  if (connectionState === "connected") return { action: "wait" };

  const failed = connectionState === "failed" || iceState === "failed";
  const timedOut = sinceStartMs >= CONNECT_TIMEOUT_MS;
  if (!failed && !timedOut) return { action: "wait" };

  if (attempts >= MAX_RECOVERY_ATTEMPTS) return { action: "give-up" };

  const attempt = attempts + 1;
  return {
    action: "restart",
    reason: failed ? "failed" : "timeout",
    delayMs: recoveryDelay(attempt),
    attempt,
  };
}
