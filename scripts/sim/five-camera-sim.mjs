#!/usr/bin/env node
/**
 * FIVE-CAMERA SIMULATION (not a physical-device test).
 *
 * Runs the real signaling server and the real desktop Electron app, plus five
 * "phones": the real built mobile app in hidden Chromium windows using Chromium's
 * fake camera. Genuine RTCPeerConnections encode, send, receive and decode video
 * over loopback. Evidence is the desktop's own decoded-frame counters, read over
 * the Chrome DevTools Protocol.
 *
 *   node scripts/sim/five-camera-sim.mjs <outputDir>
 *
 * Prerequisites: pnpm build (desktop) and pnpm sync:mobile. Ports 8080, 8787 and
 * 9333 must be free. No dependencies are installed; nothing leaves this machine.
 */
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync, createWriteStream, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const outDir = resolve(process.argv[2] ?? join(root, "sim-output"));
mkdirSync(outDir, { recursive: true });

const require = createRequire(join(root, "apps", "desktop", "package.json"));
const electronPath = require("electron");

const HTTP_PORT = 8080;
const CDP_PORT = 9333;
const children = [];
const report = { startedAt: new Date().toISOString(), scenarios: {}, notes: [], pass: true };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (message) => console.log(`[sim ${new Date().toISOString().slice(11, 19)}] ${message}`);

function scenarioEntry(scenario) {
  return (report.scenarios[scenario] ??= { checks: [] });
}

function check(scenario, name, condition, detail) {
  const entry = scenarioEntry(scenario);
  entry.checks.push({ name, pass: Boolean(condition), detail });
  if (!condition) report.pass = false;
  log(`${condition ? "PASS" : "FAIL"} [${scenario}] ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

async function waitFor(fn, label, timeoutMs = 20000, stepMs = 250) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(stepMs);
  }
  throw new Error(`Timed out waiting for: ${label} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

function start(name, command, args, options = {}) {
  const logFile = createWriteStream(join(outDir, `${name}.log`));
  const child = spawn(command, args, { ...options, stdio: options.stdio ?? ["ignore", "pipe", "pipe"] });
  child.stdout?.pipe(logFile);
  child.stderr?.pipe(logFile);
  children.push(child);
  return child;
}

function cleanup() {
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

// ---------------------------------------------------------------- CDP (desktop)
let cdpSocket;
let cdpId = 0;
const cdpPending = new Map();

async function cdpConnect() {
  const target = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
    const targets = await response.json();
    return targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
  }, "desktop renderer target", 30000);
  cdpSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    cdpSocket.onopen = res;
    cdpSocket.onerror = () => rej(new Error("CDP connect failed"));
  });
  cdpSocket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    const waiter = cdpPending.get(message.id);
    if (waiter) {
      cdpPending.delete(message.id);
      message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
    }
  };
}

function cdp(method, params = {}) {
  const id = ++cdpId;
  return new Promise((resolveCall, reject) => {
    cdpPending.set(id, { resolve: resolveCall, reject });
    cdpSocket.send(JSON.stringify({ id, method, params }));
  });
}

async function desktopEval(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "evaluate failed");
  return result.result.value;
}

const desktopState = () =>
  desktopEval(`(async () => JSON.stringify({
    pairing: await window.electronAPI.getPairingState(),
    diag: window.__iodevDiagnostics ? window.__iodevDiagnostics() : [],
    perf: await window.electronAPI.getPerformance(),
    tiles: [...document.querySelectorAll('.tile')].map(t => ({ status: t.dataset.status, text: t.innerText.replace(/\\s+/g, ' ').slice(0, 140) })),
    count: document.querySelector('.topbar-count .count')?.innerText ?? null,
    statusbar: document.querySelector('.statusbar')?.innerText.replace(/\\s+/g, ' ') ?? null,
  }))().then(JSON.parse)`).then((s) => s);

async function screenshotDesktop(file, width, height) {
  await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  const { data } = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(outDir, file), Buffer.from(data, "base64"));
  await cdp("Emulation.clearDeviceMetricsOverride");
}

// ---------------------------------------------------------------- phones
let phoneProc;
let phoneSeq = 0;
const phonePending = new Map();

async function phoneStart() {
  phoneProc = start("phones", electronPath, [join(root, "scripts", "sim", "phone-harness.cjs")], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  const ready = new Promise((res) => {
    phoneProc.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
          const message = JSON.parse(line);
          if (message.event === "ready") res();
          const waiter = phonePending.get(message.id);
          if (waiter) {
            phonePending.delete(message.id);
            waiter(message);
          }
        } catch {
          // non-JSON log output from Electron
        }
      }
    });
  });
  await ready;
}

function phone(cmd, payload = {}) {
  const id = ++phoneSeq;
  return new Promise((res) => {
    phonePending.set(id, res);
    phoneProc.stdin.write(JSON.stringify({ id, cmd, ...payload }) + "\n");
  }).then((reply) => {
    if (!reply.ok) throw new Error(`phone ${cmd} failed: ${reply.error}`);
    return reply.value ?? reply;
  });
}

const phoneEval = (name, js) => phone("eval", { name, js });
const clickButton = (name, label) =>
  phoneEval(
    name,
    `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (b) { b.click(); return true; } return false; })()`
  );
const phoneText = (name) => phoneEval(name, "document.body.innerText");
const phonePeerId = (name) =>
  phoneEval(name, "(() => { try { return JSON.parse(sessionStorage.getItem('iodev.camera-session')).peerId; } catch { return null; } })()");

async function pairPhone(name, { start: startTx = true } = {}) {
  const state = await desktopState();
  const code = state.pairing.pairingCode;
  await phone("open", { name, url: `http://127.0.0.1:${HTTP_PORT}/?code=${code}` });
  await waitFor(() => clickButton(name, "Connect"), `${name}: Connect button`, 10000);
  if (!startTx) return;
  await waitFor(() => clickButton(name, "Start transmitting"), `${name}: Start transmitting enabled`, 20000);
}

function framesByPeer(state) {
  return Object.fromEntries(state.diag.map((d) => [d.peerId, d]));
}

/** Samples decoded frames for every camera over `ms`; returns per-camera deltas. */
async function measure(ms) {
  const before = framesByPeer(await desktopState());
  await sleep(ms);
  const afterState = await desktopState();
  const after = framesByPeer(afterState);
  const result = {};
  for (const [peerId, now] of Object.entries(after)) {
    const was = before[peerId]?.framesDecoded ?? 0;
    result[peerId] = {
      framesDecoded: now.framesDecoded,
      delta: now.framesDecoded - was,
      fpsObserved: Number(((now.framesDecoded - was) / (ms / 1000)).toFixed(1)),
      resolution: `${now.width}x${now.height}`,
      bitrateKbps: Math.round(now.bitrateKbps),
      connection: now.connectionState,
      ice: now.iceState,
    };
  }
  return { perCamera: result, perf: afterState.perf, state: afterState };
}

// ---------------------------------------------------------------- run
async function main() {
  log(`output: ${outDir}`);

  // The desktop registration secret lives outside the repo, in a throwaway folder.
  const secretFile = join(mkdtempSync(join(tmpdir(), "iodev-sim-")), "desktop-secret");
  process.env.DESKTOP_SECRET_FILE = secretFile;

  // SIM_PACKAGED_APP=<path to the packaged executable> runs the real packaged
  // build instead: it hosts its own signaling server and serves its own
  // packaged mobile assets, so no separate server process is started.
  const packagedApp = process.env.SIM_PACKAGED_APP;
  if (!packagedApp) {
    start("signaling", "node", ["--import", "tsx", "src/index.ts"], {
      cwd: join(root, "apps", "signaling"),
      env: { ...process.env },
    });
    await waitFor(
      () =>
        new Promise((res) => {
          const socket = net.connect(8787, "127.0.0.1");
          socket.once("connect", () => {
            socket.destroy();
            res(true);
          });
          socket.once("error", () => res(false));
        }),
      "signaling port 8787",
      20000
    );
  }

  const desktopFlags = [`--remote-debugging-port=${CDP_PORT}`, "--disable-features=WebRtcHideLocalIpsWithMdns"];
  if (packagedApp) {
    start("desktop", packagedApp, desktopFlags, {
      env: { ...process.env, DIAG_LOG: join(outDir, "desktop-main.log") },
    });
  } else {
    start("desktop", electronPath, [...desktopFlags, "."], {
      cwd: join(root, "apps", "desktop"),
      env: { ...process.env, DIAG_LOG: join(outDir, "desktop-main.log") },
    });
  }
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP_PORT}/health`)).ok, "desktop http", 30000);
  await cdpConnect();
  await waitFor(async () => (await desktopState()).pairing?.pairingCode, "desktop registered with signaling", 20000);
  // Diagnostics only: record the desktop's RTCPeerConnections (reads, never alters).
  await desktopEval(readFileSync(join(root, "scripts", "sim", "pc-hook.js"), "utf8"));
  log("desktop registered");

  await phoneStart();
  log("phone harness ready");

  // Real HTTP serving of the mobile app (the old Host-header bug would hang here).
  const index = await fetch(`http://127.0.0.1:${HTTP_PORT}/`, { signal: AbortSignal.timeout(5000) });
  check("serving", "desktop serves the mobile app over HTTP with a normal browser Host header", index.ok);
  const ice = await fetch(`http://127.0.0.1:${HTTP_PORT}/ice-config`, { signal: AbortSignal.timeout(5000) });
  check("serving", "desktop serves /ice-config", ice.ok);

  // ---- A. five cameras, independent video, decoded frames --------------------
  const names = ["cam1", "cam2", "cam3", "cam4", "cam5"];
  report.earlyDumps = [];
  for (const name of names) {
    await pairPhone(name);
    log(`${name} paired and transmitting`);
    // While a connection is still "checking", its candidate pairs show why.
    await sleep(3500);
    try {
      const desktopPcs = JSON.parse(await desktopEval("window.__dumpPcs().then(JSON.stringify)"));
      const phonePcs = JSON.parse(await phoneEval(name, "window.__dumpPcs().then(JSON.stringify)"));
      const stuck = desktopPcs.map((pc, index) => ({ pc, index })).filter(({ pc }) => pc.ice === "checking" || pc.ice === "new");
      if (stuck.length > 0 || phonePcs.some((pc) => pc.ice === "checking")) {
        report.earlyDumps.push({ name, desktopStuck: stuck, phone: phonePcs });
        log(`STUCK ${name}: ${stuck.length} desktop pc(s) still checking after 3.5 s`);
      }
    } catch {
      // diagnostics only
    }
  }

  await waitFor(async () => {
    const s = await desktopState();
    return s.diag.length === 5 && s.diag.every((d) => d.framesDecoded > 30);
  }, "all five cameras decoding frames", 40000);

  const peerIds = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await phonePeerId(n)])));
  const first = await measure(6000);
  const cams = Object.values(first.perCamera);
  Object.assign(scenarioEntry("fiveStreams"), { measured: first.perCamera, desktopPerf: first.perf });

  check("fiveStreams", "desktop reports 5 / 5 cameras", first.state.count?.replace(/\s/g, "") === "5/5", first.state.count);
  check("fiveStreams", "five distinct phone identities", new Set(Object.values(peerIds)).size === 5);
  check("fiveStreams", "five independent peer connections reached 'connected'", cams.length === 5 && cams.every((c) => c.connection === "connected"), cams.map((c) => c.connection));
  check("fiveStreams", "ICE connected on all five", cams.every((c) => c.ice === "connected" || c.ice === "completed"), cams.map((c) => c.ice));
  check("fiveStreams", "every camera decoded new frames during a 6 s window (>= 60 each)", cams.every((c) => c.delta >= 60), cams.map((c) => c.delta));
  check("fiveStreams", "every camera has a real resolution", cams.every((c) => !c.resolution.startsWith("0x")), cams.map((c) => c.resolution));
  check("fiveStreams", "every camera shows a live tile on the desktop", first.state.tiles.filter((t) => t.status === "live").length === 5, first.state.tiles.map((t) => t.status));
  check("fiveStreams", "five camera tiles (no duplicates)", first.state.tiles.filter((t) => t.status && t.status !== "empty").length === 5);

  await screenshotDesktop("desktop-5cam-1920x1080.png", 1920, 1080);
  await screenshotDesktop("desktop-5cam-1366x768.png", 1366, 768);

  if (process.env.SIM_ONLY_FIVE === "1") return; // quick repeat mode

  // ---- B. sixth phone is rejected gracefully ---------------------------------
  await pairPhone("cam6", { start: false });
  await waitFor(async () => /camera slots/i.test(await phoneText("cam6")), "sixth phone shows the full message", 10000);
  const afterSixth = await measure(3000);
  check("sixthDevice", "sixth phone is told all camera slots are in use", /camera slots/i.test(await phoneText("cam6")));
  check("sixthDevice", "desktop still shows exactly 5 cameras", afterSixth.state.count?.replace(/\s/g, "") === "5/5");
  check("sixthDevice", "the five existing streams were not interrupted", Object.values(afterSixth.perCamera).filter((c) => c.delta >= 30).length === 5, Object.values(afterSixth.perCamera).map((c) => c.delta));
  await phone("close", { name: "cam6" });

  // ---- B2. Stop on one phone; the other four keep streaming; Start resumes ----
  const stopId = peerIds.cam4;
  const beforeStop = await measure(1500);
  await waitFor(() => clickButton("cam4", "Stop transmitting"), "cam4 Stop armed", 10000);
  await waitFor(() => clickButton("cam4", "Tap again to stop"), "cam4 Stop confirmed", 5000);
  await waitFor(async () => (await desktopState()).tiles.some((t) => t.status === "stopped"), "CAM 4 shows stopped", 15000);
  const duringStop = await measure(4000);
  const stopSurvivors = Object.entries(duringStop.perCamera).filter(([id]) => id !== stopId);
  check("stopStart", "stopped camera is shown as stopped (not reconnecting, failed or stalled)",
    duringStop.state.tiles.filter((t) => t.status === "stopped").length === 1 &&
      !duringStop.state.tiles.some((t) => ["reconnecting", "failed", "stalled"].includes(t.status)),
    duringStop.state.tiles.map((t) => t.status));
  check("stopStart", "the stopped camera stays paired and keeps its slot (5 / 5)", duringStop.state.count?.replace(/\s/g, "") === "5/5", duringStop.state.count);
  check("stopStart", "the other four kept decoding frames during the stop", stopSurvivors.length === 4 && stopSurvivors.every(([, c]) => c.delta >= 40), stopSurvivors.map(([, c]) => c.delta));
  check("stopStart", "the other four peer connections stayed connected", stopSurvivors.every(([, c]) => c.connection === "connected"));
  scenarioEntry("stopStart").before = beforeStop.perCamera;
  await screenshotDesktop("desktop-cam4-stopped.png", 1366, 768);

  await waitFor(() => clickButton("cam4", "Start transmitting"), "cam4 Start enabled after stop", 10000);
  await waitFor(async () => {
    const st = await desktopState();
    const d = st.diag.find((x) => x.peerId === stopId);
    return d && d.framesDecoded > 20 && d.connectionState === "connected" && !st.tiles.some((t) => t.status === "stopped");
  }, "cam4 decoding again after Start", 40000);
  const afterStart = await measure(4000);
  check("stopStart", "Stop then Start: the camera decodes frames again on a fresh connection", afterStart.perCamera[stopId]?.delta >= 40, afterStart.perCamera[stopId]);
  check("stopStart", "all five tiles are live again", afterStart.state.tiles.filter((t) => t.status === "live").length === 5, afterStart.state.tiles.map((t) => t.status));

  // ---- C. one camera disconnects; the others keep streaming -------------------
  const dropId = peerIds.cam3;
  const dropBefore = await measure(1500);
  await phone("close", { name: "cam3" });
  await waitFor(async () => (await desktopState()).tiles.some((t) => t.status === "reconnecting"), "CAM 3 shows reconnecting", 15000);
  const duringDrop = await measure(4000);
  const survivors = Object.entries(duringDrop.perCamera).filter(([id]) => id !== dropId);
  check("individualDisconnect", "disconnected camera is shown as reconnecting, not removed", duringDrop.state.tiles.filter((t) => t.status === "reconnecting").length === 1);
  check("individualDisconnect", "the other four kept decoding frames during the drop", survivors.length === 4 && survivors.every(([, c]) => c.delta >= 40), survivors.map(([, c]) => c.delta));
  check("individualDisconnect", "the other four peer connections stayed connected", survivors.every(([, c]) => c.connection === "connected"));
  check("individualDisconnect", "the session still counts the held slot (5 / 5)", duringDrop.state.count?.replace(/\s/g, "") === "5/5");
  scenarioEntry("individualDisconnect").before = dropBefore.perCamera;
  await screenshotDesktop("desktop-cam3-reconnecting.png", 1366, 768);

  // ---- D. a phone reloads and resumes its own slot, no duplicate --------------
  const reloadId = peerIds.cam2;
  const countBefore = (await desktopState()).tiles.filter((t) => t.status && t.status !== "empty").length;
  await phone("reload", { name: "cam2" });
  await waitFor(async () => {
    const s = await desktopState();
    const cam = s.pairing.cameras.find((c) => c.peerId === reloadId);
    return cam && cam.connection === "connected";
  }, "cam2 resumed", 20000);
  const resumed = await desktopState();
  const sameSlot = resumed.pairing.cameras.find((c) => c.peerId === reloadId);
  check("reconnect", "reloaded phone resumed with the same identity and slot", sameSlot?.slot === 2, sameSlot);
  check("reconnect", "no duplicate camera tile after resume", resumed.tiles.filter((t) => t.status && t.status !== "empty").length === countBefore, resumed.tiles.map((t) => t.status));
  check("reconnect", "only five camera entries exist in the session", resumed.pairing.cameras.length === 5);

  await waitFor(() => clickButton("cam2", "Start transmitting"), "cam2 Start enabled after resume", 20000);
  await waitFor(async () => {
    const s = await desktopState();
    const d = s.diag.find((x) => x.peerId === reloadId);
    return d && d.framesDecoded > 20 && d.connectionState === "connected";
  }, "cam2 decoding again", 30000);
  const afterResume = await measure(5000);
  check("reconnect", "resumed camera decodes frames again on a fresh connection", afterResume.perCamera[reloadId]?.delta >= 50, afterResume.perCamera[reloadId]);
  const others = Object.entries(afterResume.perCamera).filter(([id]) => id !== dropId && id !== reloadId);
  check("reconnect", "the three untouched cameras kept streaming throughout", others.length === 3 && others.every(([, c]) => c.delta >= 50), others.map(([, c]) => c.delta));

  // ---- E. dropped camera's reservation expires, slot is reusable --------------
  log("waiting for the 30 s reservation of CAM 3 to expire…");
  await waitFor(async () => (await desktopState()).pairing.cameras.length === 4, "CAM 3 slot released", 45000, 1000);
  const released = await desktopState();
  check("slotReuse", "after 30 s the dropped camera's slot was released (4 / 5)", released.count?.replace(/\s/g, "") === "4/5", released.count);
  await pairPhone("cam3b");
  await waitFor(async () => {
    const s = await desktopState();
    return s.pairing.cameras.length === 5 && s.diag.length >= 5 && s.diag.every((d) => d.framesDecoded > 10);
  }, "replacement camera decoding", 40000);
  const final = await measure(5000);
  const newCam = final.state.pairing.cameras.find((c) => !Object.values(peerIds).includes(c.peerId));
  check("slotReuse", "a new phone took the freed slot (CAM 3)", newCam?.slot === 3, newCam);
  check("slotReuse", "all five cameras decode frames at the end", Object.values(final.perCamera).filter((c) => c.delta >= 50).length === 5, Object.values(final.perCamera).map((c) => c.delta));
  Object.assign(scenarioEntry("final"), { perCamera: final.perCamera, desktopPerf: final.perf, statusbar: final.state.statusbar });

  await screenshotDesktop("desktop-final-1366x768.png", 1366, 768);
  await phone("screenshot", { name: "cam1", path: join(outDir, "phone-transmitting.png") }).catch(() => undefined);
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  report.pass = false;
  report.error = error instanceof Error ? error.stack : String(error);
  log(`ERROR ${report.error}`);
  exitCode = 1;
  try {
    const s = await desktopState();
    report.lastDesktopState = s;
    report.phoneTexts = {};
    for (const name of ["cam1", "cam2", "cam3", "cam4", "cam5", "cam6", "cam3b"]) {
      try {
        report.phoneTexts[name] = (await phoneText(name)).replace(/\s+/g, " ").slice(0, 300);
      } catch {
        // window not open
      }
    }
    try {
      report.desktopPcs = await desktopEval("window.__dumpPcs().then(JSON.stringify)").then(JSON.parse);
    } catch (e) {
      report.desktopPcs = String(e);
    }
    report.phoneDiag = {};
    for (const name of ["cam1", "cam2", "cam3", "cam4", "cam5"]) {
      try {
        report.phoneDiag[name] = JSON.parse((await phoneEval(name, "JSON.stringify(window.__iodevPhoneDiag ?? null)")) ?? "null");
      } catch {
        // window not open
      }
    }
    report.phonePcs = {};
    for (const name of ["cam1", "cam2", "cam3", "cam4", "cam5"]) {
      try {
        report.phonePcs[name] = JSON.parse(await phoneEval(name, "window.__dumpPcs().then(JSON.stringify)"));
      } catch {
        // window not open
      }
    }
    await screenshotDesktop("desktop-error-state.png", 1366, 768);
  } catch {
    // desktop already gone
  }
} finally {
  report.finishedAt = new Date().toISOString();
  report.environment = {
    platform: process.platform,
    node: process.version,
    cpuModel: spawnSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).stdout.trim() || undefined,
    note: "Simulated phones: Chromium fake camera, loopback network, same computer. NOT physical Android devices; NOT a Wi-Fi test.",
  };
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  log(`report written to ${join(outDir, "report.json")} — overall ${report.pass ? "PASS" : "FAIL"}`);
  cleanup();
  await sleep(500);
  process.exit(exitCode || (report.pass ? 0 : 1));
}
