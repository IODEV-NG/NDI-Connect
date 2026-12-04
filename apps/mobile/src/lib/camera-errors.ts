/** Turns getUserMedia failures into something an operator can act on. */
export type CameraErrorKind =
  | "insecure-context"
  | "permission-denied"
  | "no-camera"
  | "in-use"
  | "constraints"
  | "unknown";

export interface CameraError {
  kind: CameraErrorKind;
  title: string;
  message: string;
  /** True when pressing "Try again" can plausibly succeed. */
  retryable: boolean;
}

export const INSECURE_CONTEXT_ERROR: CameraError = {
  kind: "insecure-context",
  title: "Camera needs a secure connection",
  message:
    "This page was opened over plain http, so the browser blocks the camera. Open the https:// address shown on the desktop instead.",
  retryable: false,
};

export function describeCameraError(error: unknown): CameraError {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: unknown }).name)
      : "";

  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
    case "PermissionDeniedError":
      return {
        kind: "permission-denied",
        title: "Camera access is blocked",
        message:
          "Allow camera access for this page: tap the lock icon in the address bar, choose Permissions, set Camera to Allow, then try again.",
        retryable: true,
      };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return {
        kind: "no-camera",
        title: "No camera found",
        message: "This phone did not report a camera. Check that no case or cover is blocking it.",
        retryable: true,
      };
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return {
        kind: "in-use",
        title: "Camera is busy",
        message: "Another app is using the camera. Close other camera or video apps, then try again.",
        retryable: true,
      };
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return {
        kind: "constraints",
        title: "Camera settings not supported",
        message: "This camera cannot do the requested quality. Choose a lower quality and try again.",
        retryable: true,
      };
    default:
      return {
        kind: "unknown",
        title: "Camera could not start",
        message: error instanceof Error && error.message ? error.message : "Unknown camera error.",
        retryable: true,
      };
  }
}

/** True when the page may use the camera (https, localhost, or a secure context). */
export function cameraAvailable(env: {
  isSecureContext?: boolean;
  hasMediaDevices: boolean;
}): boolean {
  return env.hasMediaDevices && env.isSecureContext !== false;
}
