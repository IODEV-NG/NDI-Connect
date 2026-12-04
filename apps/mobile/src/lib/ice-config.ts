/**
 * ICE servers for the mobile client.
 *
 * The desktop process serves the effective configuration at /ice-config, so
 * the default lives only in @iodev/shared. A VITE_ICE_SERVERS value overrides
 * it for standalone development. If the desktop cannot be reached we fall back
 * to no servers: host candidates still connect peers on the same LAN.
 */
import { deriveIceConfigUrl } from "./signaling-url";

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

let cached: Promise<IceServerConfig[]> | null = null;

export function loadIceServers(): Promise<IceServerConfig[]> {
  cached ??= resolveIceServers();
  return cached;
}

async function resolveIceServers(): Promise<IceServerConfig[]> {
  const configured = import.meta.env.VITE_ICE_SERVERS?.trim();
  if (configured) {
    try {
      const parsed: unknown = JSON.parse(configured);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as IceServerConfig[];
      }
    } catch {
      // Fall through to the desktop-provided configuration.
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);

  try {
    const response = await fetch(deriveIceConfigUrl(window.location), {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return [];

    const body: unknown = await response.json();
    const iceServers = (body as { iceServers?: unknown }).iceServers;
    return Array.isArray(iceServers) ? (iceServers as IceServerConfig[]) : [];
  } catch {
    // Host candidates are enough on the same LAN, so a missing config is fine.
    return [];
  } finally {
    clearTimeout(timer);
  }
}
