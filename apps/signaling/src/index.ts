import { createServer as createHttpsServer } from "node:https";
import os from "node:os";
import { parseMaxCameras } from "@iodev/shared";
import { createSignalingServer } from "./server.js";
import { loadTls } from "./tls.js";
import { resolveDesktopSecret } from "./desktop-secret.js";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";
const wssPort = Number(process.env.WSS_PORT ?? 8788);
const maxCameras = parseMaxCameras(process.env.MAX_CAMERAS);

// Secure LAN signaling (WSS) is optional: it needs a mkcert certificate stored
// outside the repository. Without one, only the plain localhost listener runs.
const tlsResult = loadTls(process.env, os.homedir());
const secureServer = tlsResult.ok
  ? createHttpsServer({ key: tlsResult.tls.key, cert: tlsResult.tls.cert })
  : undefined;

// Only the desktop app may register a desktop session, and it proves it with a
// random secret kept in the user's profile. The value is never logged.
const secretResult = resolveDesktopSecret(process.env, os.homedir());
if (!secretResult.ok) {
  console.error(`Signaling cannot start: ${secretResult.reason}`);
  process.exit(1);
}
console.log(
  secretResult.source === "env"
    ? "Desktop registration credential: from DESKTOP_SECRET"
    : `Desktop registration credential: ${secretResult.path}`
);

const server = createSignalingServer({
  port,
  host,
  maxCameras,
  desktopSecret: secretResult.secret,
  ...(secureServer ? { secureServer } : {}),
});

server.on("listening", () => {
  const addr = server.address();
  if (addr && typeof addr !== "string") {
    console.log(`Signaling listening on ${addr.address}:${addr.port} (max ${maxCameras} cameras)`);
  }
});

server.on("error", (err: unknown) => {
  console.error("Signaling failed to start:", err);
  process.exit(1);
});

if (secureServer) {
  secureServer.on("error", (err: unknown) => {
    // Plain signaling keeps working; only the secure LAN listener is lost.
    console.error(`Secure signaling (WSS) failed on port ${wssPort}:`, err);
  });
  secureServer.listen(wssPort, host, () => {
    console.log(`Secure signaling (WSS) listening on ${host}:${wssPort}`);
  });
} else if (!tlsResult.ok) {
  console.log(`Secure signaling (WSS) disabled: ${tlsResult.reason}`);
}

process.on("SIGINT", () => {
  secureServer?.close();
  server.close();
});
process.on("SIGTERM", () => {
  secureServer?.close();
  server.close();
});
