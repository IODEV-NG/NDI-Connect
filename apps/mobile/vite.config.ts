import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Optional HTTPS for the dev server: phones need a secure context to use the
 * camera over the LAN. Uses the same mkcert certificate (stored outside the
 * repo) as the desktop and signaling server; without it, plain http as before.
 */
function devHttps(): { cert: Buffer; key: Buffer } | undefined {
  const dir = join(homedir(), ".iodev-ndi", "certs");
  const certFile = process.env.TLS_CERT_FILE?.trim() || join(dir, "lan.pem");
  const keyFile = process.env.TLS_KEY_FILE?.trim() || join(dir, "lan-key.pem");
  if (!existsSync(certFile) || !existsSync(keyFile)) return undefined;
  return { cert: readFileSync(certFile), key: readFileSync(keyFile) };
}

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "robots.txt", "apple-touch-icon.png"],
      manifest: {
        name: "IODEV NDI Connect",
        short_name: "NDI Connect",
        description: "Low-latency mobile camera for live video production",
        theme_color: "#0b0f1c",
        background_color: "#0b0f1c",
        display: "standalone",
        orientation: "any",
        id: "/",
        scope: "/",
        lang: "en",
        start_url: "/",
        icons: [
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          // Full-bleed artwork inside the safe zone, so Android can mask it to any shape.
          { src: "pwa-maskable-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg,manifest}"],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "google-fonts-cache",
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "gstatic-fonts-cache",
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    https: devHttps(),
  },
});