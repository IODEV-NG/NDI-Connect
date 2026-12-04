import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import path from "node:path";

/**
 * The desktop registration credential.
 *
 * Only the desktop app on the operator's PC may register a desktop session, so
 * registration needs a secret that LAN clients cannot guess or read. It is a
 * random value generated on first use and kept in a file in the user's profile
 * (outside the repository), or supplied explicitly through DESKTOP_SECRET. The
 * signaling server and the desktop app resolve it the same way.
 *
 * Mirrored in apps/desktop/src/main/desktop-secret.ts (the two apps are
 * packaged separately); a test keeps them in step.
 */

export const MIN_DESKTOP_SECRET_LENGTH = 24;
export const DESKTOP_SECRET_DIR = ".iodev-ndi";
export const DESKTOP_SECRET_FILE = "desktop-secret";

export type DesktopSecretResult =
  | { ok: true; secret: string; source: "env" | "file"; path?: string }
  | { ok: false; reason: string };

export interface SecretFs {
  readFileSync(file: string, encoding: "utf8"): string;
  writeFileSync(file: string, data: string, options: { flag: string; mode: number }): void;
  mkdirSync(dir: string, options: { recursive: true; mode: number }): unknown;
}

function valid(secret: string): boolean {
  return secret.length >= MIN_DESKTOP_SECRET_LENGTH && secret.length <= 256 && /^\S+$/.test(secret);
}

export function desktopSecretPath(env: NodeJS.ProcessEnv, homeDir: string): string {
  const override = env.DESKTOP_SECRET_FILE?.trim();
  return override && override.length > 0
    ? override
    : path.join(homeDir, DESKTOP_SECRET_DIR, DESKTOP_SECRET_FILE);
}

/**
 * Finds the credential, creating the file (mode 0600, never overwriting) when
 * it does not exist yet. Never logs or returns anything but the result object.
 */
export function resolveDesktopSecret(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  fs: SecretFs = nodeFs
): DesktopSecretResult {
  const fromEnv = env.DESKTOP_SECRET?.trim();
  if (fromEnv) {
    return valid(fromEnv)
      ? { ok: true, secret: fromEnv, source: "env" }
      : {
          ok: false,
          reason: `DESKTOP_SECRET must be ${MIN_DESKTOP_SECRET_LENGTH}+ characters with no whitespace`,
        };
  }

  const file = desktopSecretPath(env, homeDir);

  const read = (): DesktopSecretResult | null => {
    try {
      const secret = fs.readFileSync(file, "utf8").trim();
      return valid(secret)
        ? { ok: true, secret, source: "file", path: file }
        : { ok: false, reason: `The desktop secret file ${file} is empty or malformed` };
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : fail(error);
    }
  };
  const fail = (error: unknown): DesktopSecretResult => ({
    ok: false,
    reason: `Cannot access the desktop secret file ${file}: ${(error as Error).message}`,
  });

  const existing = read();
  if (existing) return existing;

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${randomBytes(32).toString("base64url")}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    // Another process (the desktop app or the server) may have created it first.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return fail(error);
  }
  return read() ?? { ok: false, reason: `Could not create the desktop secret file ${file}` };
}
