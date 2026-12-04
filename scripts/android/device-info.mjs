#!/usr/bin/env node
/**
 * Read-only evidence collector for ONE connected Android phone (adb required).
 *
 *   node scripts/android/device-info.mjs --serial R58M123ABC --out evidence/2026-12-01/pixel7 [--apk path/app-debug.apk] [--logcat]
 *
 * Records model, Android version, WebView version, battery state, whether the spike app is
 * installed (and its version), and optionally the local APK's SHA-256 and the spike app's
 * own log lines (filtered to its process id so other apps' logs are not captured).
 * It installs, changes and uninstalls nothing. With no device it exits with code 2.
 * Output: device-info.json and device-info.md in --out.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const APP_ID = "ng.iodev.ndiconnect.spike";

/** "Current WebView package (name, version): (com.google.android.webview, 131.0.6778.39)" */
export function parseWebView(dumpsys) {
  const m = /Current WebView package \(name, version\):\s*\(([^,]+),\s*([^)]+)\)/.exec(dumpsys);
  return m ? { package: m[1].trim(), version: m[2].trim() } : null;
}

export function parseBattery(dumpsys) {
  const num = (key) => {
    const m = new RegExp(`^\\s*${key}:\\s*(-?\\d+)`, "m").exec(dumpsys);
    return m ? Number(m[1]) : null;
  };
  const temperature = num("temperature");
  return { level: num("level"), temperatureC: temperature === null ? null : temperature / 10, status: num("status") };
}

export function parseVersionName(dumpsysPackage) {
  const m = /versionName=(\S+)/.exec(dumpsysPackage);
  return m ? m[1] : null;
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function findAdb() {
  const candidates = [process.env.ADB, join(homedir(), "Library", "Android", "sdk", "platform-tools", "adb"), "adb"];
  return candidates.find((c) => c && (c === "adb" || existsSync(c))) ?? "adb";
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const adb = findAdb();
  const run = (...a) => {
    const serialArgs = opt("--serial") ? ["-s", opt("--serial")] : [];
    const r = spawnSync(adb, [...serialArgs, ...a], { encoding: "utf8", maxBuffer: 1 << 26 });
    return r.status === 0 ? r.stdout.trim() : null;
  };

  const devices = spawnSync(adb, ["devices"], { encoding: "utf8" });
  const attached = (devices.stdout ?? "")
    .split("\n")
    .slice(1)
    .filter((line) => /\tdevice\s*$/.test(line));
  if (devices.status !== 0 || attached.length === 0) {
    console.error("No authorised Android device found (run `adb devices`; enable USB debugging and accept the prompt on the phone).");
    process.exit(2);
  }
  if (!opt("--serial") && attached.length > 1) {
    console.error("More than one device attached: pass --serial <id> so evidence is not mixed up.");
    process.exit(2);
  }
  const out = opt("--out");
  if (!out) {
    console.error("--out <folder> is required");
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });

  const prop = (name) => run("shell", "getprop", name);
  const info = {
    collectedAt: new Date().toISOString(),
    serial: opt("--serial") ?? attached[0].split("\t")[0],
    manufacturer: prop("ro.product.manufacturer"),
    model: prop("ro.product.model"),
    androidVersion: prop("ro.build.version.release"),
    sdkLevel: prop("ro.build.version.sdk"),
    securityPatch: prop("ro.build.version.security_patch"),
    webView: parseWebView(run("shell", "dumpsys", "webviewupdate") ?? ""),
    battery: parseBattery(run("shell", "dumpsys", "battery") ?? ""),
    batterySaver: run("shell", "settings", "get", "global", "low_power"),
    app: {
      id: APP_ID,
      installed: (run("shell", "pm", "list", "packages", APP_ID) ?? "").includes(APP_ID),
      versionName: parseVersionName(run("shell", "dumpsys", "package", APP_ID) ?? ""),
      apkSha256: opt("--apk") && existsSync(opt("--apk")) ? sha256File(opt("--apk")) : null,
    },
  };

  if (args.includes("--logcat")) {
    const pid = run("shell", "pidof", APP_ID);
    const log = pid ? run("logcat", "-d", "-v", "threadtime", `--pid=${pid.split(/\s+/)[0]}`) : null;
    writeFileSync(join(out, "app-logcat.txt"), log ?? "(app not running: no process id, nothing captured)\n");
    info.logcat = pid ? "app-logcat.txt" : "not captured (app not running)";
  }

  writeFileSync(join(out, "device-info.json"), JSON.stringify(info, null, 2));
  writeFileSync(
    join(out, "device-info.md"),
    [
      `# ${info.manufacturer} ${info.model}`,
      `- Android ${info.androidVersion} (API ${info.sdkLevel}), security patch ${info.securityPatch}`,
      `- WebView: ${info.webView ? `${info.webView.package} ${info.webView.version}` : "unknown"}`,
      `- Battery: ${info.battery.level}% , ${info.battery.temperatureC} C; battery saver setting: ${info.batterySaver}`,
      `- Spike app installed: ${info.app.installed} (version ${info.app.versionName ?? "n/a"}); APK sha256: ${info.app.apkSha256 ?? "not given"}`,
      `- Collected ${info.collectedAt}`,
      "",
    ].join("\n")
  );
  console.log(`Wrote ${join(out, "device-info.json")}`);
}

if (process.argv[1]?.endsWith("device-info.mjs")) main();
