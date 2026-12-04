// Builds the EXISTING mobile React app for the Capacitor WebView, without editing
// apps/mobile. Build tooling (vite, the React plugin, react) is borrowed from
// apps/mobile's installed packages, so this spike adds no dependencies beyond the
// three approved Capacitor packages. Run through:
//   pnpm --filter @iodev/mobile exec vite build --config ../android-spike/vite.config.mjs
import { createRequire } from "node:module";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, "..", "mobile");
const requireFromMobile = createRequire(join(mobileRoot, "package.json"));

const reactPlugin = (await import(pathToFileURL(requireFromMobile.resolve("@vitejs/plugin-react")).href)).default;
const packageDir = (name) => realpathSync(dirname(requireFromMobile.resolve(`${name}/package.json`)));
const reactDir = packageDir("react");
const reactDomDir = packageDir("react-dom");

const originalSignalingUrl = normalize(join(mobileRoot, "src", "lib", "signaling-url.ts"));
const shimSignalingUrl = join(here, "src", "native", "signaling-url.ts");

/** Swaps one module of the mobile app (where the desktop is found) for the spike's shim. */
function swapDesktopDiscovery() {
  return {
    name: "spike-swap-desktop-discovery",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !source.includes("signaling-url")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && normalize(resolved.id) === originalSignalingUrl ? shimSignalingUrl : null;
    },
  };
}

export default {
  root: here,
  base: "./",
  plugins: [swapDesktopDiscovery(), reactPlugin()],
  resolve: {
    alias: [
      { find: /^react-dom(\/.*)?$/, replacement: `${reactDomDir}$1` },
      { find: /^react(\/.*)?$/, replacement: `${reactDir}$1` },
    ],
  },
  build: { outDir: join(here, "dist"), emptyOutDir: true, sourcemap: false },
  // The mobile source lives outside this folder.
  server: { fs: { allow: [here, mobileRoot, resolve(here, "..", "..")] } },
};
