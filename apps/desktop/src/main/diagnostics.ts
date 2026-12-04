import * as nodeFs from "node:fs";
import nodeOs from "node:os";
import path from "node:path";

/**
 * Main-process diagnostics: redaction of secrets and a best-effort log file.
 * Nothing here may ever prevent the app from starting.
 */

const REDACTED = "[redacted]";

const REDACTIONS: Array<[RegExp, string]> = [
  // key: value / key=value / "key":"value" for credential-like names
  [
    /("?(?:resumeToken|registrationKey|desktopSecret|desktop_secret|secret|token|authorization)"?\s*[:=]\s*)("[^"]*"|[^\s,;&}]+)/gi,
    `$1${REDACTED}`,
  ],
  // pairing codes in URLs and prose
  [/([?&]code=)[^\s&#]*/gi, `$1${REDACTED}`],
  [/(pairing code\s*:?\s*)\d{4,8}/gi, `$1${REDACTED}`],
  // anything that looks like a random credential (base64url, 40+ chars)
  [/\b[A-Za-z0-9_-]{40,}\b/g, REDACTED],
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of REDACTIONS) result = result.replace(pattern, replacement);
  return result;
}

/** `DIAG_LOG` when set, otherwise a file in the OS temp folder (works on Windows). */
export function defaultDiagLogPath(
  env: NodeJS.ProcessEnv = process.env,
  tmpdir: () => string = nodeOs.tmpdir
): string {
  const override = env.DIAG_LOG?.trim();
  return override && override.length > 0 ? override : path.join(tmpdir(), "iodev-desktop.log");
}

export interface DiagFs {
  writeFileSync(file: string, data: string): void;
  appendFileSync(file: string, data: string): void;
}

export interface DiagLog {
  /** The file being written, or null when file logging is off. */
  path: string | null;
  enabled: boolean;
  /** Why file logging is off, if it is. */
  failure: string | null;
}

type ConsoleLike = Pick<Console, "log" | "warn" | "error">;

/**
 * Mirrors console output (redacted) to a file. If the file cannot be created or
 * later written, mirroring switches off with one warning and everything else
 * keeps running.
 */
export function installDiagLog(
  options: {
    path?: string;
    fs?: DiagFs;
    console?: ConsoleLike;
    clock?: () => Date;
  } = {}
): DiagLog {
  const file = options.path ?? defaultDiagLogPath();
  const fs = options.fs ?? nodeFs;
  const target = options.console ?? console;
  const clock = options.clock ?? (() => new Date());

  const state: DiagLog = { path: file, enabled: true, failure: null };

  const disable = (error: unknown): void => {
    if (!state.enabled) return;
    state.enabled = false;
    state.path = null;
    state.failure = error instanceof Error ? error.message : String(error);
  };

  try {
    fs.writeFileSync(file, "");
  } catch (error) {
    disable(error);
  }

  for (const level of ["log", "warn", "error"] as const) {
    const original = target[level].bind(target) as (...args: unknown[]) => void;
    target[level] = (...args: unknown[]) => {
      const text = redactSecrets(
        args
          .map((value) => {
            if (typeof value === "string") return value;
            try {
              return JSON.stringify(value) ?? String(value);
            } catch {
              return String(value);
            }
          })
          .join(" ")
      );
      original(text);
      if (!state.enabled) return;
      try {
        fs.appendFileSync(file, `[${clock().toISOString()}] ${level.toUpperCase()} ${text}\n`);
      } catch (error) {
        disable(error);
      }
    };
  }

  if (!state.enabled) {
    target.warn(`[main] file logging disabled (${state.failure ?? "unknown"}); continuing`);
  }
  return state;
}
