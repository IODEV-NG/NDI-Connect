#!/usr/bin/env node
/**
 * Copies the built mobile app (apps/mobile/dist) into the folder the desktop
 * serves to phones (apps/desktop/mobile/dist), so the served copy is never
 * stale. Run via `pnpm sync:mobile`, which builds first.
 *
 * Files are overwritten, never deleted; older hashed assets are left in place
 * (index.html always points at the newest ones).
 */
import { cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "apps", "mobile", "dist");
const target = join(root, "apps", "desktop", "mobile", "dist");

if (!existsSync(join(source, "index.html"))) {
  console.error('No mobile build found. Run "pnpm --filter @iodev/mobile build" first.');
  process.exit(1);
}

cpSync(source, target, { recursive: true, force: true });
console.log(`Mobile app copied to ${target}`);
