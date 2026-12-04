/**
 * The desktop's LAN address as typed on the phone (spike only).
 *
 * Cleartext signaling is acceptable only on a controlled test network, so this
 * accepts private/LAN addresses and refuses anything that looks like the public
 * Internet.
 */
export const STORAGE_KEY = "iodev.spike.desktop";

export type AddressResult = { ok: true; host: string } | { ok: false; reason: string };

function isLoopbackIpv4(host: string): boolean {
  return host.split(".")[0] === "127";
}

function isLanIpv4(host: string): boolean {
  const [a, b] = host.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export interface ParseOptions {
  /**
   * 127.x.x.x and "localhost" mean "this device". On a phone that is the phone itself, never
   * the desktop, so a physical Android device must NOT accept them. They are allowed only
   * when the screen runs in a desktop browser for desktop-local testing.
   */
  allowLoopback?: boolean;
}

export const LOOPBACK_ON_PHONE =
  "127.0.0.1 and localhost mean this phone itself. Enter the Windows PC's LAN address shown in the desktop app (for example 192.168.1.50).";

/** Accepts "192.168.1.50", "http://192.168.1.50:8080/", "studio-pc.local"; returns the bare host. */
export function parseDesktopAddress(input: string, options: ParseOptions = {}): AddressResult {
  let text = input.trim().toLowerCase();
  if (!text) return { ok: false, reason: "Enter the desktop's address." };
  text = text.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (ipv4) {
    if (ipv4.slice(1).some((part) => Number(part) > 255)) {
      return { ok: false, reason: "That is not a valid IP address." };
    }
    if (isLoopbackIpv4(text)) {
      return options.allowLoopback ? { ok: true, host: text } : { ok: false, reason: LOOPBACK_ON_PHONE };
    }
    return isLanIpv4(text)
      ? { ok: true, host: text }
      : { ok: false, reason: "Test builds only connect to addresses on your own network (for example 192.168.x.x)." };
  }

  if (text === "localhost") {
    return options.allowLoopback ? { ok: true, host: text } : { ok: false, reason: LOOPBACK_ON_PHONE };
  }
  if (/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(text)) {
    return { ok: true, host: text };
  }
  return { ok: false, reason: "Use the IP address shown on the desktop, such as 192.168.1.50." };
}

/** True inside the Capacitor Android shell (the native bridge injects window.Capacitor). */
export function isNativeApp(win: unknown = typeof window === "undefined" ? undefined : window): boolean {
  const capacitor = (win as { Capacitor?: { isNativePlatform?: () => boolean } } | undefined)?.Capacitor;
  try {
    return capacitor?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
}

export function loadDesktopAddress(
  storage: Pick<Storage, "getItem"> | null = safeStorage(),
  options: ParseOptions = { allowLoopback: !isNativeApp() }
): string | null {
  try {
    const value = storage?.getItem(STORAGE_KEY) ?? null;
    return value && parseDesktopAddress(value, options).ok ? value : null;
  } catch {
    return null;
  }
}

export function saveDesktopAddress(host: string, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, host);
  } catch {
    // Not persisted; the screen asks again next launch.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
