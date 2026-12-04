import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBattery, parseVersionName, parseWebView } from "../device-info.mjs";
import { build, verify } from "../make-manifest.mjs";

test("WebView, battery and package versions are parsed from dumpsys text", () => {
  assert.deepEqual(
    parseWebView("WebView packages:\nCurrent WebView package (name, version): (com.google.android.webview, 131.0.6778.39)\n"),
    { package: "com.google.android.webview", version: "131.0.6778.39" }
  );
  assert.equal(parseWebView("nothing here"), null);
  assert.deepEqual(parseBattery("Current Battery Service state:\n  level: 83\n  temperature: 312\n  status: 2\n"), {
    level: 83, temperatureC: 31.2, status: 2,
  });
  assert.equal(parseVersionName("Packages:\n    versionCode=1 minSdk=24\n    versionName=1.0\n"), "1.0");
});

test("an evidence manifest detects modified, missing and added files", () => {
  const dir = mkdtempSync(join(tmpdir(), "evidence-"));
  try {
    mkdirSync(join(dir, "phone-a"));
    writeFileSync(join(dir, "phone-a", "measure.json"), '{"pass":true}');
    writeFileSync(join(dir, "notes.md"), "ok");
    const manifest = build(dir);
    assert.deepEqual(verify(dir, manifest), []);
    writeFileSync(join(dir, "phone-a", "measure.json"), '{"pass":false}');
    writeFileSync(join(dir, "extra.txt"), "x");
    rmSync(join(dir, "notes.md"));
    const problems = verify(dir, manifest).sort();
    assert.deepEqual(problems, ["added after manifest: extra.txt", "missing: notes.md", "modified: phone-a/measure.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
