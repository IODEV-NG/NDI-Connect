/**
 * TLS material for the LAN HTTPS/WSS listeners.
 *
 * Certificates live OUTSIDE the repository (default `~/.iodev-ndi/certs`) and
 * are produced by mkcert; nothing here generates or stores key material. This
 * file is mirrored by apps/desktop/src/main/tls-config.ts (a test keeps the two
 * identical in behaviour). Key contents are never logged.
 */
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface TlsMaterial {
  key: Buffer;
  cert: Buffer;
  /** Subject alternative names the certificate is valid for. */
  sans: string[];
  notAfter: Date;
}

export type TlsLoad =
  | { ok: true; tls: TlsMaterial; certFile: string; keyFile: string }
  | { ok: false; reason: string };

export interface TlsFs {
  existsSync(path: string): boolean;
  readFileSync(path: string): Buffer;
}

export function defaultCertDir(home: string): string {
  return join(home, ".iodev-ndi", "certs");
}

export function resolveTlsPaths(
  env: Record<string, string | undefined>,
  home: string
): { certFile: string; keyFile: string } {
  const dir = defaultCertDir(home);
  return {
    certFile: env.TLS_CERT_FILE?.trim() || join(dir, "lan.pem"),
    keyFile: env.TLS_KEY_FILE?.trim() || join(dir, "lan-key.pem"),
  };
}

/** "DNS:localhost, IP Address:192.168.1.20" -> ["localhost", "192.168.1.20"] */
export function parseSans(subjectAltName: string | undefined): string[] {
  if (!subjectAltName) return [];
  return subjectAltName
    .split(",")
    .map((part) => part.trim())
    .map((part) => part.replace(/^(DNS|IP Address|IP):\s*/i, ""))
    .filter((part) => part.length > 0);
}

export function certCoversHost(sans: readonly string[], host: string): boolean {
  return sans.some((san) => san.toLowerCase() === host.toLowerCase());
}

const NODE_FS: TlsFs = { existsSync, readFileSync };

export function loadTls(
  env: Record<string, string | undefined>,
  home: string,
  fs: TlsFs = NODE_FS
): TlsLoad {
  const { certFile, keyFile } = resolveTlsPaths(env, home);

  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    return {
      ok: false,
      reason: `No certificate found (expected ${certFile} and ${keyFile}). Run "pnpm certs:dev".`,
    };
  }

  try {
    const cert = fs.readFileSync(certFile);
    const key = fs.readFileSync(keyFile);
    const parsed = new X509Certificate(cert);
    const notAfter = new Date(parsed.validTo);
    if (Number.isNaN(notAfter.getTime()) || notAfter.getTime() < Date.now()) {
      return { ok: false, reason: "The certificate has expired. Run \"pnpm certs:dev\" again." };
    }
    return {
      ok: true,
      certFile,
      keyFile,
      tls: { key, cert, sans: parseSans(parsed.subjectAltName), notAfter },
    };
  } catch (error) {
    return {
      ok: false,
      reason: `The certificate could not be read: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}
