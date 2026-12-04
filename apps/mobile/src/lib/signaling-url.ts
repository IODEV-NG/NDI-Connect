/**
 * Where the phone finds the signaling server and the desktop's ICE config.
 *
 * Plain pages use ws:// on 8787 and http:// on 8080. Pages served over HTTPS
 * (required for camera access over the LAN) must use wss:// on 8788 and the
 * HTTPS static server on 8443, because browsers block mixed content.
 */
export const SIGNALING_PORT = 8787;
export const SECURE_SIGNALING_PORT = 8788;
export const HTTP_PORT = 8080;
export const HTTPS_PORT = 8443;
export const SIGNALING_PATH = "/signaling";

export interface PageLocation {
  protocol: string;
  hostname: string;
}

export function deriveSignalingUrl(page: PageLocation | null, configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return explicit;
  if (page && page.hostname) {
    const secure = page.protocol === "https:";
    return `${secure ? "wss" : "ws"}://${page.hostname}:${secure ? SECURE_SIGNALING_PORT : SIGNALING_PORT}${SIGNALING_PATH}`;
  }
  return `ws://127.0.0.1:${SIGNALING_PORT}${SIGNALING_PATH}`;
}

export function deriveIceConfigUrl(page: PageLocation): string {
  const secure = page.protocol === "https:";
  return `${secure ? "https" : "http"}://${page.hostname}:${secure ? HTTPS_PORT : HTTP_PORT}/ice-config`;
}
