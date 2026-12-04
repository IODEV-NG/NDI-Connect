import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { analyseManifest, manifestProblems, openZip, parseLint } from "../verify-debug-build.mjs";

const GOOD = `<?xml version="1.0"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="ng.iodev.ndiconnect.spike">
  <uses-permission android:name="android.permission.INTERNET"/>
  <uses-permission android:name="android.permission.CAMERA"/>
  <uses-permission android:name="ng.iodev.ndiconnect.spike.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"/>
  <uses-feature android:name="android.hardware.camera" android:required="false"/>
  <application android:allowBackup="false" android:usesCleartextTraffic="true"></application>
</manifest>`;

test("a correct merged manifest passes", () => {
  const m = analyseManifest(GOOD);
  assert.deepEqual(manifestProblems(m), []);
  assert.equal(m.package, "ng.iodev.ndiconnect.spike");
  assert.deepEqual(m.features, [{ name: "android.hardware.camera", required: "false" }]);
});

test("missing camera, cleartext off, backup on and an extra permission are all reported", () => {
  const bad = GOOD.replace('<uses-permission android:name="android.permission.CAMERA"/>', '<uses-permission android:name="android.permission.READ_CONTACTS"/>')
    .replace('usesCleartextTraffic="true"', 'usesCleartextTraffic="false"')
    .replace('allowBackup="false"', 'allowBackup="true"');
  const problems = manifestProblems(analyseManifest(bad));
  assert.equal(problems.length, 4, problems.join(" | "));
  assert.ok(problems.some((p) => /CAMERA/.test(p)) && problems.some((p) => /READ_CONTACTS/.test(p)));
});

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, method] of files) {
    const data = Buffer.from(content);
    const body = method === 8 ? deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

test("the APK reader lists entries and inflates stored and deflated files", () => {
  const dir = mkdtempSync(join(tmpdir(), "apkzip-"));
  try {
    const file = join(dir, "t.apk");
    writeFileSync(file, makeZip([["classes.dex", "dex", 0], ["assets/capacitor.config.json", '{"server":{"androidScheme":"http"}}', 8]]));
    const zip = openZip(file);
    assert.deepEqual(zip.names, ["classes.dex", "assets/capacitor.config.json"]);
    assert.equal(zip.read("classes.dex").toString(), "dex");
    assert.equal(JSON.parse(zip.read("assets/capacitor.config.json").toString()).server.androidScheme, "http");
    assert.equal(zip.read("missing"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lint XML is parsed into id, severity, message and location", () => {
  const xml = `<issues format="6"><issue id="MissingPermission" severity="Error" message="Missing &quot;CAMERA&quot; &amp; more" category="Correctness"><location file="app/src/Main.java" line="12" column="3"/></issue>
  <issue id="UnusedResources" severity="Warning" message="Unused"><location file="res/x.xml"/></issue></issues>`;
  const issues = parseLint(xml);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0], { id: "MissingPermission", severity: "Error", message: 'Missing "CAMERA" & more', file: "app/src/Main.java", line: 12 });
  assert.equal(issues[1].line, null);
});
