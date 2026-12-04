/**
 * The desktop serves a COPY of the mobile build (apps/desktop/mobile/dist). If
 * the mobile app was rebuilt but not re-copied, phones silently get the old
 * app. This compares the two build outputs so the operator is told.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export interface BundleStatus {
  /** The served copy is older than the latest mobile build. */
  stale: boolean;
  /** Nothing is being served at all. */
  missing: boolean;
  message: string | null;
}

/** Pure rule: stale when the source build is meaningfully newer than the served copy. */
export function bundleStatus(sourceMtimeMs: number | null, servedMtimeMs: number | null): BundleStatus {
  if (servedMtimeMs === null) {
    return {
      stale: false,
      missing: true,
      message: 'No mobile app is available to serve. Run "pnpm sync:mobile".',
    };
  }
  if (sourceMtimeMs !== null && sourceMtimeMs - servedMtimeMs > 2000) {
    return {
      stale: true,
      missing: false,
      message: 'Phones are being served an older mobile build. Run "pnpm sync:mobile".',
    };
  }
  return { stale: false, missing: false, message: null };
}

function mtime(path: string): number | null {
  try {
    return existsSync(path) ? statSync(path).mtimeMs : null;
  } catch {
    return null;
  }
}

/** Compares apps/mobile/dist (when present, i.e. in development) with the served copy. */
export function checkMobileBundle(servedDist: string, sourceDist: string): BundleStatus {
  return bundleStatus(mtime(join(sourceDist, "index.html")), mtime(join(servedDist, "index.html")));
}
