#!/usr/bin/env node
/**
 * Run on a SECOND device (any laptop with Node 22+) to see which of the desktop's ports
 * it can reach, telling a firewall drop from a closed port:
 *
 *   node scripts/windows/reach-check.mjs 192.168.1.50 [--ports 8080,8443,8787,8788] [--timeout 4000]
 *
 *   open         the connection was accepted
 *   refused      the PC answered "nothing listens here" (port closed; NOT a firewall drop)
 *   timeout      no answer at all: typical of a firewall silently dropping the packets
 *   unreachable  no route / host down
 * For 8080 it also fetches /health and /ice-config over HTTP.
 * Exit 0 if every requested port is open, 1 otherwise.
 */
import net from "node:net";

export function probe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (state) => (socket.destroy(), resolve(state));
    socket.setTimeout(timeoutMs, () => finish("timeout"));
    socket.once("connect", () => finish("open"));
    socket.once("error", (error) => {
      if (error.code === "ECONNREFUSED") finish("refused");
      else if (error.code === "EHOSTUNREACH" || error.code === "ENETUNREACH") finish("unreachable");
      else finish(`error:${error.code ?? error.message}`);
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const host = args.find((a) => !a.startsWith("--") && /[.:]/.test(a));
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  if (!host) {
    console.error("usage: reach-check.mjs <desktop-ip> [--ports 8080,8443,8787,8788] [--timeout 4000]");
    process.exit(2);
  }
  const ports = opt("--ports", "8080,8443,8787,8788").split(",").map(Number);
  const timeout = Number(opt("--timeout", 4000));
  let allOpen = true;
  console.log(`Reachability of ${host} at ${new Date().toISOString()}`);
  for (const port of ports) {
    const state = await probe(host, port, timeout);
    if (state !== "open") allOpen = false;
    console.log(`  ${String(port).padEnd(6)} ${state}`);
    if (port === 8080 && state === "open") {
      for (const path of ["/health", "/ice-config"]) {
        try {
          const response = await fetch(`http://${host}:8080${path}`, { signal: AbortSignal.timeout(timeout) });
          console.log(`         GET ${path} -> ${response.status}`);
        } catch (error) {
          console.log(`         GET ${path} -> failed (${error.message})`);
        }
      }
    }
  }
  console.log(allOpen ? "RESULT: all requested ports reachable" : "RESULT: at least one port NOT reachable");
  process.exit(allOpen ? 0 : 1);
}

if (process.argv[1]?.endsWith("reach-check.mjs")) await main();
