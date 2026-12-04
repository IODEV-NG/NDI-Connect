/**
 * Spike replacement for apps/mobile/src/lib/signaling-url.ts, swapped in at
 * build time (see vite.config.mjs). Same exports; the difference is that the
 * desktop address is the separately configured LAN address, not window.location
 * (inside the Capacitor WebView the page origin is always http://localhost).
 *
 * Plain ws:// and http:// only: the spike deliberately uses the desktop's
 * plain LAN ports, on a controlled test network.
 */
import { loadDesktopAddress } from "./address";

/** Never fall back to 127.0.0.1: on a phone that is the phone itself, not the desktop. */
const UNSET_HOST = "desktop-address-not-set.invalid";

export const SIGNALING_PORT = 8787;
export const SECURE_SIGNALING_PORT = 8788;
export const HTTP_PORT = 8080;
export const HTTPS_PORT = 8443;
export const SIGNALING_PATH = "/signaling";

export interface PageLocation {
  protocol: string;
  hostname: string;
}

export function deriveSignalingUrl(_page: PageLocation | null, configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return explicit;
  const host = loadDesktopAddress();
  return `ws://${host ?? UNSET_HOST}:${SIGNALING_PORT}${SIGNALING_PATH}`;
}

export function deriveIceConfigUrl(_page: PageLocation): string {
  const host = loadDesktopAddress();
  return `http://${host ?? UNSET_HOST}:${HTTP_PORT}/ice-config`;
}
