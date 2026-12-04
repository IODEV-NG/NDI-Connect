// Used only after `@capacitor/cli` is installed (not part of the current lockfile).
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "ng.iodev.ndiconnect.spike",
  appName: "NDI Connect Spike",
  webDir: "dist",
  server: {
    // "http" keeps the WebView origin at http://localhost: Chromium treats localhost as a
    // secure context (camera allowed, no certificate needed) and plain ws:// to the
    // desktop is then NOT mixed content. Capacitor's default would be https://localhost.
    androidScheme: "http",
  },
  android: {
    // Debug-only convenience (chrome://inspect). Must not ship.
    webContentsDebuggingEnabled: true,
    // Left false on purpose: mixed content is avoided by the http scheme above.
    allowMixedContent: false,
  },
};

export default config;
