import { join } from "node:path";

/**
 * Where the mobile web app is served from.
 *
 * Packaged: electron-builder copies it to `<resources>/mobile` (outside the
 * asar archive, so it is plain files). Development: the synced copy at
 * `apps/desktop/mobile/dist`, relative to the built main bundle (`out/main`).
 */
export function resolveMobileDir(options: {
  isPackaged: boolean;
  resourcesPath: string;
  mainDir: string;
}): string {
  return options.isPackaged
    ? join(options.resourcesPath, "mobile")
    : join(options.mainDir, "..", "..", "mobile", "dist");
}
