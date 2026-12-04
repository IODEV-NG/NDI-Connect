import { useEffect } from "react";

/** Keeps the screen on while `active` (a sleeping phone stops sending video). Best effort. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const wakeLock = (navigator as Navigator & {
      wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> };
    }).wakeLock;
    if (!wakeLock) return;

    let lock: { release(): Promise<void> } | null = null;
    let cancelled = false;

    const acquire = () => {
      wakeLock
        .request("screen")
        .then((granted) => {
          if (cancelled) void granted.release();
          else lock = granted;
        })
        .catch(() => {
          // Denied or unsupported: nothing more to do.
        });
    };
    acquire();

    // The lock is released whenever the page is hidden; take it again on return.
    const onVisible = () => {
      if (document.visibilityState === "visible") acquire();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, [active]);
}
