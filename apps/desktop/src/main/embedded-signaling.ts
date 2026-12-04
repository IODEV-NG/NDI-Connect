import { randomBytes } from "node:crypto";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { WebSocketServer } from "ws";
import { createSignalingServer } from "@iodev/signaling/server";

/**
 * The signaling server running inside the desktop app, so a packaged install
 * needs no separate process. The desktop registers with it over loopback using
 * a secret that exists only in this process's memory for this launch.
 */
export interface EmbeddedSignaling {
  /** Plain WebSocket port (loopback desktop client and plain-LAN clients). */
  port: number;
  /** True when the secure (WSS) listener is up. */
  secure: boolean;
  /** The registration credential. Never log it or send it to the renderer. */
  secret: string;
  stop(): Promise<void>;
}

export interface EmbeddedSignalingOptions {
  port: number;
  host: string;
  wssPort: number;
  maxCameras: number;
  /** LAN certificate (mkcert) for WSS; omitted means WSS stays off. */
  tls?: { key: string | Buffer; cert: string | Buffer } | null;
  log?: (message: string) => void;
}

export async function startEmbeddedSignaling(
  options: EmbeddedSignalingOptions
): Promise<EmbeddedSignaling> {
  const log = options.log ?? (() => undefined);
  const secret = randomBytes(32).toString("base64url");

  const secureServer: HttpsServer | null = options.tls
    ? createHttpsServer({ key: options.tls.key, cert: options.tls.cert })
    : null;

  const wss: WebSocketServer = createSignalingServer({
    port: options.port,
    host: options.host,
    maxCameras: options.maxCameras,
    desktopSecret: secret,
    ...(secureServer ? { secureServer } : {}),
  });

  // Resolves once the plain listener is up; rejects (e.g. EADDRINUSE) so the
  // caller can decide what to do instead of the app dying.
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", (error: Error) => reject(error));
  });

  let secure = false;
  if (secureServer) {
    secureServer.on("error", (error) => {
      // The plain listener keeps working; only the secure LAN listener is lost.
      log(`[signaling] WSS failed on port ${options.wssPort}: ${error.message}`);
      secure = false;
    });
    await new Promise<void>((resolve) => {
      secureServer.once("error", () => resolve());
      secureServer.listen(options.wssPort, options.host, () => {
        secure = true;
        log(`[signaling] WSS listening on ${options.host}:${options.wssPort}`);
        resolve();
      });
    });
  }

  const address = wss.address();
  const port = address && typeof address !== "string" ? address.port : options.port;
  log(`[signaling] listening on ${options.host}:${port} (max ${options.maxCameras} cameras)`);

  let stopped: Promise<void> | null = null;
  return {
    port,
    get secure() {
      return secure;
    },
    secret,
    stop() {
      stopped ??= (async () => {
        for (const client of wss.clients) client.terminate();
        secureServer?.closeAllConnections();
        await Promise.all([
          new Promise<void>((resolve) => wss.close(() => resolve())),
          new Promise<void>((resolve) => {
            if (!secureServer || !secureServer.listening) return resolve();
            secureServer.close(() => resolve());
          }),
        ]);
      })();
      return stopped;
    },
  };
}
