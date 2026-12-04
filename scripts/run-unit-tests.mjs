#!/usr/bin/env node
/**
 * Cross-platform runner for the TypeScript unit tests (desktop and mobile).
 *
 * The package scripts used to set TSX_TSCONFIG_PATH with POSIX `VAR=value cmd`
 * syntax, which fails under cmd.exe/PowerShell on Windows. This does the same
 * thing from Node, so `pnpm test:unit` behaves identically everywhere.
 *
 *   node ../../scripts/run-unit-tests.mjs --tsconfig <file> [--import <file>]... <test globs...>
 *
 * Run it from the package directory. The tsx loader comes from apps/signaling
 * (the one workspace package that declares it).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let tsconfig;
const imports = [];
const globs = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--tsconfig") tsconfig = args[++i];
  else if (args[i] === "--import") imports.push(args[++i]);
  else globs.push(args[i]);
}

const tsx = join(root, "apps", "signaling", "node_modules", "tsx", "dist", "esm", "index.mjs");
if (!existsSync(tsx)) {
  console.error(`tsx loader not found at ${tsx}. Run "pnpm install" first.`);
  process.exit(1);
}

const nodeArgs = ["--import", pathToFileURL(tsx).href];
for (const file of imports) nodeArgs.push("--import", pathToFileURL(resolve(file)).href);
nodeArgs.push("--test", ...globs);

const result = spawnSync(process.execPath, nodeArgs, {
  stdio: "inherit",
  env: { ...process.env, ...(tsconfig ? { TSX_TSCONFIG_PATH: tsconfig } : {}) },
});
process.exit(result.status ?? 1);
