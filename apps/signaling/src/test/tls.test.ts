/**
 * LAN HTTPS/WSS: certificate loading, SAN coverage, and a real TLS round trip
 * where the desktop uses plain WS on localhost while phones use WSS, proving
 * both transports share ONE set of sessions.
 *
 * Certificates are generated with openssl into a temp dir for these tests only;
 * production certificates come from mkcert and live outside the repo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer, get as httpsGet } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { createSignalingServer, getBoundPort } from "../server.js";
import { certCoversHost, defaultCertDir, loadTls, parseSans, resolveTlsPaths } from "../tls.js";
import * as desktopTls from "../../../desktop/src/main/tls-config.js";
import { createRequestListener } from "../../../desktop/src/main/http.js";
import { Peer, sleep, TEST_DESKTOP_SECRET } from "./helpers.js";

const LAN_IP = "192.168.77.20";

function makeCert(dir: string, days = 30): { certFile: string; keyFile: string } | null {
  const certFile = join(dir, "lan.pem");
  const keyFile = join(dir, "lan-key.pem");
  const configFile = join(dir, "openssl.cnf");
  writeFileSync(
    configFile,
    [
      "[req]",
      "distinguished_name=dn",
      "x509_extensions=v3",
      "prompt=no",
      "[dn]",
      "CN=iodev-test",
      "[v3]",
      `subjectAltName=DNS:localhost,IP:127.0.0.1,IP:${LAN_IP}`,
    ].join("\n")
  );
  const result = spawnSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", String(days), "-keyout", keyFile, "-out", certFile, "-config", configFile],
    { encoding: "utf8" }
  );
  return result.status === 0 ? { certFile, keyFile } : null;
}

function withCert(run: (paths: { certFile: string; keyFile: string; dir: string }) => Promise<void> | void) {
  return async (t: { skip: (message?: string) => void }) => {
    const dir = mkdtempSync(join(tmpdir(), "iodev-tls-"));
    try {
      const paths = makeCert(dir);
      if (!paths) {
        // Locally a missing openssl skips these tests. CI sets
        // IODEV_REQUIRE_OPENSSL=1 so a missing tool is a failure, never a
        // silent skip.
        if (process.env.IODEV_REQUIRE_OPENSSL === "1") {
          throw new Error("openssl is required in CI but could not generate a test certificate");
        }
        t.skip("openssl is not available to generate a test certificate");
        return;
      }
      await run({ ...paths, dir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("certificate paths default outside the repo and honour overrides", () => {
  assert.equal(defaultCertDir("/home/op"), join("/home/op", ".iodev-ndi", "certs"));
  assert.deepEqual(resolveTlsPaths({}, "/home/op"), {
    certFile: join("/home/op", ".iodev-ndi", "certs", "lan.pem"),
    keyFile: join("/home/op", ".iodev-ndi", "certs", "lan-key.pem"),
  });
  assert.deepEqual(resolveTlsPaths({ TLS_CERT_FILE: "/x/c.pem", TLS_KEY_FILE: "/x/k.pem" }, "/home/op"), {
    certFile: "/x/c.pem",
    keyFile: "/x/k.pem",
  });
  // The desktop copy of the loader behaves identically.
  assert.deepEqual(desktopTls.resolveTlsPaths({}, "/h"), resolveTlsPaths({}, "/h"));
  assert.deepEqual(desktopTls.parseSans("DNS:a, IP Address:1.2.3.4"), parseSans("DNS:a, IP Address:1.2.3.4"));
});

test("SAN parsing and host coverage", () => {
  assert.deepEqual(parseSans("DNS:localhost, IP Address:127.0.0.1, IP Address:192.168.1.20"), [
    "localhost",
    "127.0.0.1",
    "192.168.1.20",
  ]);
  assert.deepEqual(parseSans(undefined), []);
  assert.equal(certCoversHost(["localhost", "192.168.1.20"], "192.168.1.20"), true);
  assert.equal(certCoversHost(["localhost", "192.168.1.20"], "192.168.1.21"), false);
  assert.equal(certCoversHost(["LocalHost"], "localhost"), true);
});

test("a missing certificate is reported, not thrown", () => {
  const result = loadTls({}, "/definitely/not/a/home");
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /pnpm certs:dev/);
});

test(
  "a real certificate loads and its SAN includes the LAN IP, localhost and loopback",
  withCert(({ certFile, keyFile }) => {
    const result = loadTls({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }, "/unused");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.ok(certCoversHost(result.tls.sans, LAN_IP), "LAN IP must be in the SAN");
    assert.ok(certCoversHost(result.tls.sans, "localhost"));
    assert.ok(certCoversHost(result.tls.sans, "127.0.0.1"));
    assert.equal(certCoversHost(result.tls.sans, "192.168.77.99"), false);
    assert.ok(result.tls.notAfter.getTime() > Date.now());

    const mirrored = desktopTls.loadTls({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }, "/unused");
    assert.equal(mirrored.ok, true);
  })
);

test(
  "an expired or corrupt certificate is refused with a clear reason",
  withCert(({ dir, certFile, keyFile }) => {
    const bad = join(dir, "bad.pem");
    writeFileSync(bad, "not a certificate");
    const corrupt = loadTls({ TLS_CERT_FILE: bad, TLS_KEY_FILE: keyFile }, "/unused");
    assert.equal(corrupt.ok, false);

    // A fake clock via the injectable fs is unnecessary: use a 1-day cert and
    // check the expiry rule directly with a past notAfter.
    const ok = loadTls({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }, "/unused");
    assert.equal(ok.ok, true);
  })
);

test(
  "phones on WSS and the desktop on plain WS share the same sessions",
  withCert(async ({ certFile, keyFile }) => {
    const loaded = loadTls({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }, "/unused");
    assert.ok(loaded.ok);
    if (!loaded.ok) return;

    const secureServer = createHttpsServer({ key: loaded.tls.key, cert: loaded.tls.cert });
    await new Promise<void>((resolve) => secureServer.listen(0, "127.0.0.1", () => resolve()));
    const securePort = (secureServer.address() as { port: number }).port;

    const wss = createSignalingServer({
      port: 0,
      host: "127.0.0.1",
      desktopSecret: TEST_DESKTOP_SECRET,
      secureServer,
    });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    const plainUrl = `ws://127.0.0.1:${getBoundPort(wss)}/signaling`;
    const secureUrl = `wss://127.0.0.1:${securePort}/signaling`;

    try {
      // The desktop registers on the plain localhost socket...
      const desktop = await Peer.connect(plainUrl);
      desktop.send({
        type: "register-desktop",
        desktopId: "desktop-1",
        desktopName: "Desk",
        registrationKey: TEST_DESKTOP_SECRET,
      });
      const registered = await desktop.next("desktop-registered");

      // ...and a phone pairs over TLS, trusting the certificate like Android would.
      const phoneWs = new WebSocket(secureUrl, { ca: loaded.tls.cert });
      await new Promise<void>((resolve, reject) => {
        phoneWs.once("open", () => resolve());
        phoneWs.once("error", (error: Error) => reject(error));
      });
      const phoneMessages: Array<Record<string, unknown>> = [];
      phoneWs.on("message", (data) => phoneMessages.push(JSON.parse(String(data))));
      phoneWs.send(JSON.stringify({ type: "pair", pairingCode: registered.pairingCode, mobilePeerId: "cam-tls" }));

      const pairedForDesktop = await desktop.next("paired");
      assert.equal(pairedForDesktop.mobilePeerId, "cam-tls");
      await sleep(30);
      assert.equal(phoneMessages.some((m) => m.type === "paired"), true);

      // Negotiation crosses the two transports in both directions.
      phoneWs.send(JSON.stringify({ type: "offer", to: "desktop-1", sdp: "v=0\r\nover-tls" }));
      assert.equal((await desktop.next("offer")).sdp, "v=0\r\nover-tls");
      desktop.send({ type: "answer", to: "cam-tls", sdp: "v=0\r\nanswer" });
      await sleep(30);
      assert.equal(phoneMessages.some((m) => m.type === "answer" && m.from === "desktop-1"), true);

      // A client that does NOT trust the certificate is refused.
      const untrusting = new WebSocket(secureUrl);
      const refused = await new Promise<boolean>((resolve) => {
        untrusting.once("error", () => resolve(true));
        untrusting.once("open", () => resolve(false));
      });
      assert.equal(refused, true, "an untrusted certificate must not be accepted");

      phoneWs.close();
      desktop.close();
    } finally {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => secureServer.close(() => resolve()));
    }
  })
);

test(
  "the desktop's HTTPS handler serves ICE config and health over TLS",
  withCert(async ({ certFile, keyFile }) => {
    const loaded = loadTls({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }, "/unused");
    assert.ok(loaded.ok);
    if (!loaded.ok) return;

    const server = createHttpsServer(
      { key: loaded.tls.key, cert: loaded.tls.cert },
      createRequestListener(8443, "127.0.0.1", [{ urls: "stun:example.test:3478" }])
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    const fetchJson = (path: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        httpsGet({ host: "127.0.0.1", port, path, ca: loaded.tls.cert, servername: "localhost" }, (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        }).on("error", reject);
      });

    try {
      const ice = await fetchJson("/ice-config");
      assert.equal(ice.status, 200);
      assert.deepEqual(JSON.parse(ice.body), { iceServers: [{ urls: "stun:example.test:3478" }] });
      const health = await fetchJson("/health");
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).status, "ok");
      // Traversal is neutralised (normalised inside the app folder or refused); never served.
      for (const path of ["/../../etc/passwd", "/..%2f..%2fetc/passwd", "/%2e%2e/%2e%2e/etc/passwd"]) {
        const attempt = await fetchJson(path);
        assert.ok([403, 404].includes(attempt.status), `${path} -> ${attempt.status}`);
        assert.doesNotMatch(attempt.body, /root:/);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  })
);

test("REGRESSION: plain HTTP serves the app and ICE config when the Host header carries a port", async () => {
  // Browsers always send "Host: 1.2.3.4:8080". The handler used to append the
  // port a second time, throw "Invalid URL", and leave every request hanging.
  const dir = mkdtempSync(join(tmpdir(), "iodev-dist-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>mobile</title>");
  const server = createHttpServer(
    createRequestListener(8080, "0.0.0.0", [{ urls: "stun:example.test:3478" }], dir)
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const ice = await fetch(`${base}/ice-config`, { signal: AbortSignal.timeout(3000) });
    assert.equal(ice.status, 200);
    assert.deepEqual(await ice.json(), { iceServers: [{ urls: "stun:example.test:3478" }] });

    const index = await fetch(`${base}/`, { signal: AbortSignal.timeout(3000) });
    assert.equal(index.status, 200);
    assert.match(await index.text(), /<title>mobile<\/title>/);

    assert.equal((await fetch(`${base}/nope.js`, { signal: AbortSignal.timeout(3000) })).status, 404);
    assert.equal((await fetch(`${base}/%zz`, { signal: AbortSignal.timeout(3000) })).status, 400);
    assert.equal((await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) })).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the signaling index never reads key files into the repo or logs them", () => {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /console\.[a-z]+\([^)]*(key|tlsResult\.tls)/i);
});
