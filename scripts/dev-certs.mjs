#!/usr/bin/env node
/**
 * Creates the LAN HTTPS certificate with mkcert, OUTSIDE the repository.
 *
 *   pnpm certs:dev
 *
 * - Certificate and key go to ~/.iodev-ndi/certs (never into the repo).
 * - Every LAN IPv4 address of this machine is added to the certificate's SAN,
 *   plus localhost, 127.0.0.1 and ::1, so phones accept the address they use.
 * - mkcert itself is NOT installed by this script, and the CA is only installed
 *   into this computer's trust store if you pass --install (it asks for your
 *   password). Android needs the CA installed separately; see
 *   docs/HTTPS-LAN-SETUP.md.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function lanAddresses(interfaces) {
  const found = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal && !found.includes(entry.address)) {
        found.push(entry.address);
      }
    }
  }
  return found;
}

export function certDir(home) {
  return join(home, ".iodev-ndi", "certs");
}

/** Arguments for mkcert: LAN IPs first, then the loopback names. */
export function mkcertArgs(addresses, dir, extraHosts = []) {
  const hosts = [...addresses, ...extraHosts, "localhost", "127.0.0.1", "::1"];
  return [
    "-cert-file",
    join(dir, "lan.pem"),
    "-key-file",
    join(dir, "lan-key.pem"),
    ...new Set(hosts),
  ];
}

function run(command, args) {
  return spawnSync(command, args, { encoding: "utf8" });
}

function main() {
  const install = process.argv.includes("--install");
  const extraHosts = process.argv.filter((arg) => !arg.startsWith("--") && arg !== process.argv[0] && arg !== process.argv[1]);

  const probe = run("mkcert", ["-version"]);
  if (probe.error || probe.status !== 0) {
    console.error(
      [
        "mkcert is not installed (or not on your PATH).",
        "",
        "Install it first, then run this again:",
        "  macOS:    brew install mkcert",
        "  Windows:  choco install mkcert   (or: scoop install mkcert)",
        "  Linux:    see https://github.com/FiloSottile/mkcert#installation",
      ].join("\n")
    );
    process.exit(1);
  }

  const addresses = lanAddresses(os.networkInterfaces());
  if (addresses.length === 0) {
    console.error("No LAN IPv4 address found. Connect to your Wi-Fi/Ethernet network and try again.");
    process.exit(1);
  }

  if (install) {
    console.log("Installing the mkcert CA into this computer's trust store (may ask for your password)...");
    const installed = spawnSync("mkcert", ["-install"], { stdio: "inherit" });
    if (installed.status !== 0) process.exit(installed.status ?? 1);
  }

  const dir = certDir(os.homedir());
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const result = spawnSync("mkcert", mkcertArgs(addresses, dir, extraHosts), { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);

  const root = run("mkcert", ["-CAROOT"]).stdout.trim();
  console.log(
    [
      "",
      `Certificate written to ${dir}`,
      `Valid for: ${[...addresses, ...extraHosts, "localhost", "127.0.0.1", "::1"].join(", ")}`,
      "",
      "Next steps for Android phones:",
      `  1. Copy ${join(root, "rootCA.pem")} to the phone (AirDrop is not available; use USB, Drive or email).`,
      "  2. Settings > Security > Encryption & credentials > Install a certificate > CA certificate.",
      "  3. Restart the desktop app and the signaling server, then open the https:// address shown in the app.",
      "",
      "Full guide: docs/HTTPS-LAN-SETUP.md",
      "If this computer's IP address changes, run this command again.",
    ].join("\n")
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
