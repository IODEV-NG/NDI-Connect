import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_ICE_SERVERS, type IceServerConfig } from "./ice-config";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(__dirname, "..", "..", "mobile", "dist");

export function serveStaticFile(res: ServerResponse, filePath: string, contentType: string): boolean {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return false;
  }

  const content = readFileSync(filePath);
  res.writeHead(200, { "Content-Type": contentType });
  res.end(content);
  return true;
}

export function getContentType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".html": "text/html",
    ".js": "application/javascript",
    ".mjs": "application/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * The request handler shared by the plain HTTP server (localhost development,
 * port 8080) and the HTTPS server (LAN phones, port 8443), so both serve exactly
 * the same mobile bundle and ICE configuration.
 */
export function createRequestListener(
  port: number,
  host: string = "0.0.0.0",
  iceServers: IceServerConfig[] = DEFAULT_ICE_SERVERS,
  distDir: string = DIST_DIR
): (req: IncomingMessage, res: ServerResponse) => void {
  void host;
  void port;
  return (req, res) => {
    try {
      handleRequest(req, res, iceServers, distDir);
    } catch (error) {
      // A throwing handler would leave the response open forever (the phone just
      // spins), so any failure must still end the response.
      console.error("[http] request failed:", error);
      if (!res.headersSent) res.writeHead(500);
      res.end("Internal Server Error");
    }
  };
}

function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  iceServers: IceServerConfig[],
  distDir: string
): void {
    // Path only: the query string can carry a pairing code (?code=).
    console.log(`[http] ${req.method} ${(req.url ?? "").split("?")[0]}`);
    if (handleHealthCheck(req, res)) return;

    // Only the path matters here. The Host header is NOT used to build the URL:
    // browsers send "host:port", so appending the port again produced an invalid
    // URL ("http://1.2.3.4:8080:8080") that threw and hung every non-health request.
    const parsedUrl = new URL(req.url || "/", "http://localhost");

    // The mobile client is served by this process, so it reads the desktop's
    // ICE configuration from here instead of hardcoding its own copy.
    if (parsedUrl.pathname === "/ice-config") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ iceServers }));
      return;
    }

    let filePath = parsedUrl.pathname;

    // Normalize path
    if (filePath === "/") {
      filePath = "/index.html";
    }

    // Security: prevent directory traversal
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(filePath);
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }
    if (decodedPath.includes("..") || decodedPath.startsWith("/..")) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const fullPath = join(distDir, decodedPath);

    // Ensure we're still within the dist directory
    if (!fullPath.startsWith(distDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const contentType = getContentType(fullPath);
    if (!serveStaticFile(res, fullPath, contentType)) {
      res.writeHead(404);
      res.end("Not Found");
    }
}

export function createStaticServer(
  port: number,
  host: string = "0.0.0.0",
  iceServers: IceServerConfig[] = DEFAULT_ICE_SERVERS,
  distDir: string = DIST_DIR
): ReturnType<typeof createServer> {
  return createServer(createRequestListener(port, host, iceServers, distDir));
}

export async function startStaticServer(port: number, host: string = "0.0.0.0"): Promise<ReturnType<typeof createServer>> {
  const server = createStaticServer(port, host);
  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      console.log(`[http] Static server listening on http://${host}:${port}`);
      resolve(server);
    });
    server.on("error", reject);
  });
}

// Health check endpoint
export function handleHealthCheck(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.url === "/health" || req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", timestamp: Date.now() }));
    return true;
  }
  return false;
}