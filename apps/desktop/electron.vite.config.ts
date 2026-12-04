import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    build: {
      // The workspace packages are TypeScript sources, so left external the main
      // process would require() .ts at runtime and fail to launch. `ws` is
      // bundled too, so the packaged app needs no node_modules at all.
      externalizeDeps: { exclude: ["@iodev/shared", "@iodev/signaling", "ws"] },
      outDir: "out/main",
      rollupOptions: {
        input: resolve(__dirname, "src/main/index.ts"),
      },
    },
  },
  preload: {
    build: {
      outDir: "out/preload",
      rollupOptions: {
        input: resolve(__dirname, "src/main/preload.ts"),
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    base: "./",
    build: {
      outDir: resolve(__dirname, "out/renderer"),
      rollupOptions: {
        input: resolve(__dirname, "src/renderer/index.html"),
      },
    },
    plugins: [react()],
  },
});