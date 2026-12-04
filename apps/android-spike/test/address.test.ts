import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STORAGE_KEY, isNativeApp, loadDesktopAddress, parseDesktopAddress, saveDesktopAddress } from "../src/native/address";
import * as shim from "../src/native/signaling-url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("private LAN addresses and .local names are accepted, extras are stripped", () => {
  for (const [input, host] of [
    ["192.168.1.50", "192.168.1.50"],
    [" http://192.168.1.50:8080/health ", "192.168.1.50"],
    ["10.0.0.7", "10.0.0.7"],
    ["172.16.4.2", "172.16.4.2"],
    ["Studio-PC.local", "studio-pc.local"],
  ] as const) {
    assert.deepEqual(parseDesktopAddress(input), { ok: true, host });
  }
});

test("loopback means 'this device': refused on a phone, allowed only for desktop-local testing", () => {
  for (const input of ["127.0.0.1", "127.0.1.1", "localhost", "http://127.0.0.1:8080"]) {
    const onPhone = parseDesktopAddress(input);
    assert.equal(onPhone.ok, false, input);
    assert.match((onPhone as { reason: string }).reason, /this phone itself/);
    assert.equal(parseDesktopAddress(input, { allowLoopback: true }).ok, true, `${input} (desktop browser)`);
  }
  assert.equal(parseDesktopAddress("192.168.1.50").ok, true);
});

test("the Capacitor shell is detected only when the native bridge says so", () => {
  assert.equal(isNativeApp({ Capacitor: { isNativePlatform: () => true } }), true);
  assert.equal(isNativeApp({ Capacitor: { isNativePlatform: () => false } }), false);
  assert.equal(isNativeApp({}), false);
  assert.equal(isNativeApp(undefined), false);
});

test("a saved loopback address is ignored on a phone but accepted in a desktop browser", () => {
  const storage = { getItem: () => "127.0.0.1" };
  assert.equal(loadDesktopAddress(storage, { allowLoopback: false }), null);
  assert.equal(loadDesktopAddress(storage, { allowLoopback: true }), "127.0.0.1");
});

test("public addresses, bad octets and junk are refused (cleartext is for test networks only)", () => {
  for (const input of ["", "8.8.8.8", "172.32.0.1", "300.1.1.1", "example.com", "192.168.1", "a b"]) {
    assert.equal(parseDesktopAddress(input).ok, false, input);
  }
});

test("the saved address round-trips and a corrupt saved value is ignored", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(loadDesktopAddress(storage), null);
  saveDesktopAddress("192.168.1.50", storage);
  assert.equal(loadDesktopAddress(storage), "192.168.1.50");
  store.set(STORAGE_KEY, "8.8.8.8");
  assert.equal(loadDesktopAddress(storage), null);
});

test("the shim derives LAN URLs from the configured address, not from the page origin", () => {
  const store = new Map<string, string>([[STORAGE_KEY, "192.168.1.50"]]);
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: () => undefined,
  };
  try {
    const page = { protocol: "http:", hostname: "localhost" };
    assert.equal(shim.deriveSignalingUrl(page), "ws://192.168.1.50:8787/signaling");
    assert.equal(shim.deriveIceConfigUrl(page), "http://192.168.1.50:8080/ice-config");
    assert.equal(shim.deriveSignalingUrl(page, "ws://override/x"), "ws://override/x");
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("with no saved address the shim points at an invalid host, never at 127.0.0.1", () => {
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem: () => undefined };
  try {
    const page = { protocol: "http:", hostname: "localhost" };
    assert.match(shim.deriveSignalingUrl(page), /\.invalid:8787/);
    assert.match(shim.deriveIceConfigUrl(page), /\.invalid:8080/);
    assert.ok(!shim.deriveSignalingUrl(page).includes("127.0.0.1"));
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("the shim exports everything the original module exports (drift guard)", () => {
  const original = fs.readFileSync(path.join(here, "..", "..", "mobile", "src", "lib", "signaling-url.ts"), "utf8");
  const names = [...original.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]!);
  assert.ok(names.length >= 6);
  for (const name of names) assert.ok(name in shim, `shim is missing export ${name}`);
});
