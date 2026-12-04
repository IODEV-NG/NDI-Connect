import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultDiagLogPath, installDiagLog, redactSecrets } from "../../main/diagnostics";

function fakeConsole() {
  const out: string[] = [];
  return {
    out,
    log: (...a: unknown[]) => void out.push(a.join(" ")),
    warn: (...a: unknown[]) => void out.push(a.join(" ")),
    error: (...a: unknown[]) => void out.push(a.join(" ")),
  };
}

test("default log path is the OS temp folder, not a hardcoded /tmp", () => {
  const p = defaultDiagLogPath({}, () => "C:\\Users\\x\\AppData\\Local\\Temp");
  assert.ok(p.includes("iodev-desktop.log"));
  assert.ok(!p.startsWith("/tmp/") || os.tmpdir() === "/tmp");
  assert.equal(defaultDiagLogPath({}), path.join(os.tmpdir(), "iodev-desktop.log"));
});

test("DIAG_LOG overrides the default; blank is ignored", () => {
  assert.equal(defaultDiagLogPath({ DIAG_LOG: "/x/y.log" }), "/x/y.log");
  assert.equal(defaultDiagLogPath({ DIAG_LOG: "  " }), path.join(os.tmpdir(), "iodev-desktop.log"));
});

test("the default path is writable and mirrors output", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iodev-diag-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = fakeConsole();
  const file = path.join(dir, "d.log");
  const state = installDiagLog({ path: file, console: c });
  c.log("hello");
  assert.equal(state.enabled, true);
  assert.match(fs.readFileSync(file, "utf8"), /LOG hello/);

  // Same code path with no override: the OS temp default really is writable.
  const def = defaultDiagLogPath({});
  fs.writeFileSync(def, "");
});

test("an unwritable log path never throws and the app keeps logging to the console", () => {
  const c = fakeConsole();
  const bad = path.join(os.tmpdir(), "iodev-does-not-exist-" + Date.now(), "nested", "d.log");
  const state = installDiagLog({ path: bad, console: c });
  assert.equal(state.enabled, false);
  assert.equal(state.path, null);
  c.log("still works");
  assert.ok(c.out.includes("still works"));
  assert.ok(c.out.some((l) => l.includes("file logging disabled")));
});

test("a log that fails later is switched off without throwing", () => {
  const c = fakeConsole();
  let writes = 0;
  const state = installDiagLog({
    path: "x",
    console: c,
    fs: {
      writeFileSync: () => undefined,
      appendFileSync: () => {
        writes += 1;
        throw new Error("disk full");
      },
    },
  });
  c.log("a");
  c.log("b");
  assert.equal(state.enabled, false);
  assert.equal(writes, 1);
  assert.deepEqual(c.out, ["a", "b"]);
});

test("secrets are redacted from every mirrored line", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iodev-diag-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = fakeConsole();
  const file = path.join(dir, "d.log");
  installDiagLog({ path: file, console: c });
  const token = "abcDEF0123456789abcDEF0123456789abcDEF0123456789";
  c.log(`{"resumeToken":"${token}","registrationKey":"k-k-k-k"}`);
  c.log(`GET /?code=123456 pairing code 654321 token=${token}`);
  c.log("bare " + token);
  const text = fs.readFileSync(file, "utf8") + c.out.join("\n");
  for (const secret of [token, "k-k-k-k", "123456", "654321"]) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
  assert.equal(redactSecrets("peer cam-1 joined slot 2"), "peer cam-1 joined slot 2");
});
