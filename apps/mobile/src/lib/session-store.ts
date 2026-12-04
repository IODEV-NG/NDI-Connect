/**
 * Persists the camera's reconnect credentials for the lifetime of the browser
 * tab (sessionStorage), so a reload or a Wi-Fi drop resumes the same camera
 * slot instead of creating a duplicate. The resume token is a secret: it is
 * never logged and is cleared on any deliberate leave.
 */
export interface SavedSession {
  peerId: string;
  sessionId: string;
  resumeToken: string;
  desktopPeerId: string;
  name: string;
}

export interface SessionStore {
  load(): SavedSession | null;
  save(session: SavedSession): void;
  clear(): void;
}

const KEY = "iodev.camera-session";

function isSaved(value: unknown): value is SavedSession {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.peerId === "string" &&
    typeof v.sessionId === "string" &&
    typeof v.resumeToken === "string" &&
    typeof v.desktopPeerId === "string" &&
    typeof v.name === "string"
  );
}

/** sessionStorage-backed store; every access is guarded (private mode, blocked storage). */
export function createBrowserSessionStore(storage?: Storage): SessionStore {
  const area = (): Storage | null => {
    try {
      return storage ?? window.sessionStorage;
    } catch {
      return null;
    }
  };

  return {
    load() {
      try {
        const raw = area()?.getItem(KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return isSaved(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    save(session) {
      try {
        area()?.setItem(KEY, JSON.stringify(session));
      } catch {
        // Without storage the camera simply cannot resume after a reload.
      }
    },
    clear() {
      try {
        area()?.removeItem(KEY);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

export function createMemorySessionStore(initial: SavedSession | null = null): SessionStore {
  let current = initial;
  return {
    load: () => current,
    save: (session) => {
      current = session;
    },
    clear: () => {
      current = null;
    },
  };
}
