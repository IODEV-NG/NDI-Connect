/**
 * The single place ICE servers are defined.
 *
 * The main process serves this configuration to the desktop renderer over IPC
 * and to the mobile client at GET /ice-config, so neither app hardcodes its own
 * copy. Override with ICE_SERVERS as a JSON array, e.g.
 * ICE_SERVERS='[{"urls":"stun:stun.example.com:19302"}]'.
 */
export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

function isIceServer(value: unknown): value is IceServerConfig {
  if (typeof value !== "object" || value === null) return false;
  const urls = (value as Record<string, unknown>).urls;
  if (typeof urls === "string") return urls.length > 0;
  return (
    Array.isArray(urls) &&
    urls.length > 0 &&
    urls.every((url) => typeof url === "string" && url.length > 0)
  );
}

/** Parses ICE_SERVERS JSON, falling back to the default on any bad input. */
export function parseIceServers(raw?: string | null): IceServerConfig[] {
  if (!raw) return DEFAULT_ICE_SERVERS;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_ICE_SERVERS;
    const servers = parsed.filter(isIceServer);
    return servers.length > 0 ? servers : DEFAULT_ICE_SERVERS;
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
}
