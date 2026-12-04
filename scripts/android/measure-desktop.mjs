#!/usr/bin/env node
/**
 * Desktop-side measurement for the Android spike (and any camera source).
 *
 * Read-only: it attaches to the desktop app's remote-debugging port, samples the
 * app's own diagnostics (`window.__iodevDiagnostics`) once a second and reports, per
 * camera, whether real frames are being decoded. It never sends input or changes state.
 *
 *   # start the desktop with a debugging port (packaged or dev):
 *   "IODEV NDI Connect.exe" --remote-debugging-port=9333
 *   node scripts/android/measure-desktop.mjs --label "Pixel 7" --seconds 60 \
 *        --expect-cameras 1 --expected-fps 30
 *
 * Options
 *   --cdp <port>            debugging port (default 9333)
 *   --seconds <n>           measurement window (default 60)
 *   --expect-cameras <n>    cameras that must be live (default 1)
 *   --expected-fps <n>      nominal frame rate of the profile (default 30)
 *   --min-fps-ratio <r>     pass if average fps >= r * expected (default 0.8)
 *   --max-stall-seconds <n> longest allowed run of seconds without new frames (default 3)
 *   --wait <seconds>        wait up to this long for the cameras to start decoding (default 0)
 *   --label <text>          device / scenario name for the record
 *   --out <file.json>       also write the full result as JSON
 *
 * Exit code 0 = every expected camera met the thresholds, 1 = not, 2 = could not measure.
 * Results from simulated phones are harness validation, NOT physical-device evidence.
 */
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const cdpPort = Number(opt("--cdp", 9333));
const seconds = Number(opt("--seconds", 60));
const expectCameras = Number(opt("--expect-cameras", 1));
const expectedFps = Number(opt("--expected-fps", 30));
const minRatio = Number(opt("--min-fps-ratio", 0.8));
const maxStall = Number(opt("--max-stall-seconds", 3));
const waitSeconds = Number(opt("--wait", 0));
const label = opt("--label", "unlabelled");
const outFile = opt("--out", null);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
  const page = targets.find((t) => t.type === "page" && /index\.html/.test(t.url)) ?? targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target on the debugging port");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("could not open the debugging WebSocket"));
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  return async (expression) => {
    const requestId = ++id;
    const reply = new Promise((resolve) => pending.set(requestId, resolve));
    ws.send(JSON.stringify({ id: requestId, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const message = await reply;
    return message.result?.result?.value;
  };
}

let evaluate;
const connectDeadline = Date.now() + waitSeconds * 1000;
for (;;) {
  try {
    evaluate = await connect();
    break;
  } catch (error) {
    if (Date.now() >= connectDeadline) {
      console.error(`Cannot measure: ${error.message}. Is the desktop running with --remote-debugging-port=${cdpPort}?`);
      process.exit(2);
    }
    await sleep(1000);
  }
}

const sample = async () => {
  const raw = await evaluate(
    "JSON.stringify({d: window.__iodevDiagnostics ? window.__iodevDiagnostics() : null, t: [...document.querySelectorAll('.tile')].map(x => x.dataset.status)})"
  );
  return raw ? JSON.parse(raw) : { d: null, t: [] };
};

// Optionally wait until the expected cameras are decoding.
if (waitSeconds > 0) {
  const deadline = Date.now() + waitSeconds * 1000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    const s = await sample();
    ready = Array.isArray(s.d) && s.d.filter((c) => c.framesDecoded > 0).length >= expectCameras;
    if (!ready) await sleep(500);
  }
  if (!ready) {
    console.error(`Timed out after ${waitSeconds}s waiting for ${expectCameras} decoding camera(s).`);
    process.exit(2);
  }
}

const series = new Map(); // peerId -> [{frames, bitrate, t}]
const tileStatuses = [];
const startedAt = Date.now();
while (Date.now() - startedAt < seconds * 1000) {
  const s = await sample();
  tileStatuses.push(s.t);
  for (const cam of s.d ?? []) {
    if (!series.has(cam.peerId)) series.set(cam.peerId, []);
    series.get(cam.peerId).push({ ...cam, at: Date.now() });
  }
  await sleep(1000);
}

const cameras = [];
for (const [peerId, rows] of series) {
  const first = rows[0];
  const last = rows.at(-1);
  const elapsed = Math.max(1, (last.at - first.at) / 1000);
  const frames = last.framesDecoded - first.framesDecoded;
  let stallRun = 0;
  let longestStall = 0;
  let stallSeconds = 0;
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].framesDecoded <= rows[i - 1].framesDecoded) {
      stallRun += 1;
      stallSeconds += 1;
      longestStall = Math.max(longestStall, stallRun);
    } else {
      stallRun = 0;
    }
  }
  const bitrates = rows.map((r) => r.bitrateKbps).filter((b) => b > 0);
  const avgFps = frames / elapsed;
  cameras.push({
    peerId,
    samples: rows.length,
    framesDecoded: frames,
    avgFps: Number(avgFps.toFixed(1)),
    resolution: `${last.width}x${last.height}`,
    avgBitrateKbps: bitrates.length ? Math.round(bitrates.reduce((a, b) => a + b, 0) / bitrates.length) : 0,
    connection: last.connectionState,
    ice: last.iceState,
    stallSeconds,
    longestStallSeconds: longestStall,
    pass: avgFps >= minRatio * expectedFps && longestStall <= maxStall && last.connectionState === "connected",
  });
}

const enough = cameras.filter((c) => c.pass).length >= expectCameras;
const result = {
  label,
  measuredAt: new Date().toISOString(),
  windowSeconds: seconds,
  thresholds: { expectedFps, minFpsRatio: minRatio, maxStallSeconds: maxStall, expectCameras },
  liveCameras: cameras.length,
  cameras,
  lastTileStatuses: tileStatuses.at(-1) ?? [],
  pass: enough,
};

console.log(`\nMeasurement "${label}" (${seconds}s window)`);
console.log("peer".padEnd(22), "fps".padStart(6), "frames".padStart(7), "res".padStart(10), "kbps".padStart(6), "stall".padStart(6), "conn".padStart(11), "result");
for (const c of cameras) {
  console.log(
    c.peerId.padEnd(22),
    String(c.avgFps).padStart(6),
    String(c.framesDecoded).padStart(7),
    c.resolution.padStart(10),
    String(c.avgBitrateKbps).padStart(6),
    `${c.longestStallSeconds}s`.padStart(6),
    String(c.connection).padStart(11),
    c.pass ? "PASS" : "FAIL"
  );
}
console.log(`\n${enough ? "PASS" : "FAIL"}: ${cameras.filter((c) => c.pass).length}/${expectCameras} required camera(s) met ${minRatio * 100}% of ${expectedFps} fps with stalls <= ${maxStall}s`);
if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2));
process.exit(enough ? 0 : 1);
