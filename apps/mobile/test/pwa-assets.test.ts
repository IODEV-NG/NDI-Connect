/**
 * The PWA icons must be real PNG files of the sizes the manifest declares. They
 * were once SVG text saved with a .png name, which browsers refuse as install icons.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(file: string): { width: number; height: number } {
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${path.basename(file)} is not a PNG file`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test("every manifest icon is a real PNG of its declared size", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, "manifest.webmanifest"), "utf8"));
  assert.ok(manifest.icons.length >= 3);
  for (const icon of manifest.icons as Array<{ src: string; sizes: string; type: string }>) {
    assert.equal(icon.type, "image/png");
    const [w, h] = icon.sizes.split("x").map(Number);
    const size = pngSize(path.join(publicDir, icon.src.replace(/^\//, "")));
    assert.deepEqual(size, { width: w, height: h }, `${icon.src} must be ${icon.sizes}`);
  }
});

test("a maskable icon exists and the apple-touch icon is a real PNG", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, "manifest.webmanifest"), "utf8"));
  assert.ok(manifest.icons.some((i: { purpose?: string }) => i.purpose === "maskable"));
  assert.deepEqual(pngSize(path.join(publicDir, "apple-touch-icon.png")), { width: 180, height: 180 });
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
});

test("the Vite PWA config and the public manifest list the same icons", () => {
  const config = fs.readFileSync(path.join(root, "vite.config.ts"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, "manifest.webmanifest"), "utf8"));
  for (const icon of manifest.icons as Array<{ src: string }>) {
    assert.ok(config.includes(icon.src.replace(/^\//, "")), `${icon.src} missing from vite.config.ts`);
  }
  assert.match(config, /id: "\/"/);
});
