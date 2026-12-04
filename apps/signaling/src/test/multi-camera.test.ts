/**
 * Multi-camera session tests: one desktop, several independent cameras.
 *
 * These exercise the real signaling server over real WebSockets. They prove
 * protocol-level behaviour (capacity, routing, isolation, resume, liveness);
 * they say nothing about media. Media is covered by the simulation harness.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getServerControls } from "../server.js";
import {
  Peer,
  latestCode,
  pairMobile,
  registerDesktop,
  sleep,
  startServer,
  type DesktopHandle,
  type MobileHandle,
} from "./helpers.js";

async function pairMany(url: string, desktop: DesktopHandle, count: number): Promise<MobileHandle[]> {
  const mobiles: MobileHandle[] = [];
  for (let i = 1; i <= count; i += 1) {
    mobiles.push(await pairMobile(url, desktop, `cam-${i}`));
  }
  return mobiles;
}

function closeAll(desktop: DesktopHandle, mobiles: MobileHandle[]): void {
  desktop.peer.close();
  for (const mobile of mobiles) mobile.peer.close();
}

test("five cameras pair with one desktop and get distinct stable slots", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 5);
  t.after(() => closeAll(desktop, mobiles));

  assert.deepEqual(
    mobiles.map((mobile) => mobile.slot),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    mobiles.map((mobile) => mobile.paired.cameraCount),
    [1, 2, 3, 4, 5]
  );
  for (const mobile of mobiles) {
    assert.equal(mobile.paired.maxCameras, 5);
    assert.equal(mobile.paired.resumed, false);
  }

  // Every pairing rotated the one-use code.
  const codes = new Set(desktop.peer.buffered("desktop-registered").map((m) => m.pairingCode));
  assert.equal(codes.size, 5);
});

test("a sixth camera is rejected with capacity-full and the five are unaffected", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 5);
  t.after(() => closeAll(desktop, mobiles));

  const sixth = await Peer.connect(server.url);
  t.after(() => sixth.close());
  sixth.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-6" });
  const error = await sixth.next("pair-error");
  assert.equal(error.reason, "capacity-full");

  // Capacity-full is not a credential failure: it must not feed the rate limiter.
  sixth.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-6" });
  assert.equal((await sixth.next("pair-error")).reason, "capacity-full");

  // The existing cameras still negotiate.
  mobiles[2]?.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nstill-alive" });
  const offer = await desktop.peer.next("offer");
  assert.equal(offer.from, "cam-3");
});

test("the camera limit is configurable", async (t) => {
  const server = await startServer({ maxCameras: 2 });
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 2);
  t.after(() => closeAll(desktop, mobiles));

  const third = await Peer.connect(server.url);
  t.after(() => third.close());
  third.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-3" });
  assert.equal((await third.next("pair-error")).reason, "capacity-full");
});

test("each camera's signaling is routed independently and cannot cross", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 3);
  t.after(() => closeAll(desktop, mobiles));

  // Offers arrive at the desktop stamped with the real sender.
  for (const mobile of mobiles) {
    mobile.peer.send({ type: "offer", to: "desktop-1", from: "spoofed", sdp: `v=0\r\n${mobile.peerId}` });
  }
  const offers = [
    await desktop.peer.next("offer", (m) => m.from === "cam-1"),
    await desktop.peer.next("offer", (m) => m.from === "cam-2"),
    await desktop.peer.next("offer", (m) => m.from === "cam-3"),
  ];
  assert.deepEqual(
    offers.map((offer) => offer.sdp),
    ["v=0\r\ncam-1", "v=0\r\ncam-2", "v=0\r\ncam-3"]
  );

  // An answer reaches only the addressed camera.
  desktop.peer.send({ type: "answer", to: "cam-2", sdp: "v=0\r\nanswer-for-2" });
  const answer = await mobiles[1]!.peer.next("answer");
  assert.equal(answer.from, "desktop-1");
  assert.equal(answer.sdp, "v=0\r\nanswer-for-2");
  await mobiles[0]!.peer.expectNone("answer");
  await mobiles[2]!.peer.expectNone("answer");

  // ICE is routed the same way, in both directions.
  const candidate = { candidate: "candidate:1 1 udp 1 10.0.0.2 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 };
  desktop.peer.send({ type: "ice", to: "cam-3", candidate });
  assert.deepEqual((await mobiles[2]!.peer.next("ice")).candidate, candidate);
  await mobiles[0]!.peer.expectNone("ice");
  await mobiles[1]!.peer.expectNone("ice");

  // A camera cannot address another camera.
  mobiles[0]!.peer.send({ type: "ice", to: "cam-2", candidate });
  assert.match(String((await mobiles[0]!.peer.next("error")).message), /different peer/);
  await mobiles[1]!.peer.expectNone("ice");

  // The desktop cannot address someone who is not in its session.
  desktop.peer.send({ type: "answer", to: "stranger", sdp: "v=0\r\n" });
  assert.match(String((await desktop.peer.next("error")).message), /different peer/);
});

test("one camera dropping leaves the others connected and routable", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 4);
  t.after(() => closeAll(desktop, mobiles));

  mobiles[1]!.peer.close();
  const left = await desktop.peer.next("peer-left", (m) => m.peerId === "cam-2");
  assert.equal(left.role, "mobile");
  assert.equal(left.slot, 2);
  assert.equal(left.reserved, true);
  assert.equal(typeof left.reservedUntil, "number");

  // Only that camera was affected.
  for (const index of [0, 2, 3]) {
    const mobile = mobiles[index]!;
    mobile.peer.send({ type: "offer", to: "desktop-1", sdp: `v=0\r\nafter-drop-${mobile.peerId}` });
    assert.equal((await desktop.peer.next("offer", (m) => m.from === mobile.peerId)).sdp, `v=0\r\nafter-drop-${mobile.peerId}`);
    desktop.peer.send({ type: "answer", to: mobile.peerId, sdp: "v=0\r\nreply" });
    await mobile.peer.next("answer");
    await mobile.peer.expectNone("peer-left", 20);
  }

  // Answering the dropped camera fails cleanly without affecting anyone.
  desktop.peer.send({ type: "answer", to: "cam-2", sdp: "v=0\r\n" });
  assert.match(String((await desktop.peer.next("error")).message), /not connected/i);
});

test("a camera ending its own session cannot terminate the other cameras or the session", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 3);
  t.after(() => closeAll(desktop, mobiles));

  // Even a camera that names the desktop (the old client behaviour) only removes itself.
  mobiles[0]!.peer.send({ type: "disconnect-peer", peerId: "desktop-1" });
  const left = await desktop.peer.next("peer-left", (m) => m.peerId === "cam-1");
  assert.equal(left.reserved, false);

  for (const index of [1, 2]) {
    await mobiles[index]!.peer.expectNone("peer-left", 20);
    mobiles[index]!.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nok" });
    await desktop.peer.next("offer", (m) => m.from === mobiles[index]!.peerId);
  }

  // The freed slot is immediately reusable and keeps the lowest free number.
  const replacement = await pairMobile(server.url, desktop, "cam-new");
  t.after(() => replacement.peer.close());
  assert.equal(replacement.slot, 1);
});

test("the desktop can disconnect one camera without affecting the rest", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 3);
  t.after(() => closeAll(desktop, mobiles));

  desktop.peer.send({ type: "disconnect-peer", peerId: "cam-2" });
  await mobiles[1]!.peer.next("disconnect-peer");
  await desktop.peer.next("peer-left", (m) => m.peerId === "cam-2");

  await mobiles[0]!.peer.expectNone("disconnect-peer", 20);
  await mobiles[2]!.peer.expectNone("disconnect-peer", 20);
  mobiles[2]!.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nok" });
  await desktop.peer.next("offer", (m) => m.from === "cam-3");

  desktop.peer.send({ type: "disconnect-peer", peerId: "nobody" });
  assert.match(String((await desktop.peer.next("error")).message), /not connected/i);
});

test("a dropped camera resumes into its own slot with a rotated token and no duplicate", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 3);
  t.after(() => closeAll(desktop, mobiles));

  const original = mobiles[1]!;
  original.peer.close();
  await desktop.peer.next("peer-left", (m) => m.peerId === "cam-2");

  const returning = await Peer.connect(server.url);
  t.after(() => returning.close());
  returning.send({
    type: "pair",
    mobilePeerId: "cam-2",
    sessionId: desktop.sessionId,
    resumeToken: original.token,
  });
  const resumed = await returning.next("paired");
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.slot, 2);
  assert.equal(resumed.cameraCount, 3, "resume must not create a duplicate camera");
  const rotated = String(resumed.resumeToken);
  assert.notEqual(rotated, original.token);

  // The desktop is told about the same camera in the same slot, and no token.
  const forDesktop = await desktop.peer.next("paired", (m) => m.mobilePeerId === "cam-2" && m.resumed === true);
  assert.equal(forDesktop.slot, 2);
  assert.equal("resumeToken" in forDesktop, false);

  // The old token is dead; the new one works.
  const replay = await Peer.connect(server.url);
  t.after(() => replay.close());
  replay.send({ type: "pair", mobilePeerId: "cam-2", sessionId: desktop.sessionId, resumeToken: original.token });
  assert.equal((await replay.next("pair-error")).reason, "invalid-resume");

  // And routing works for the resumed socket.
  returning.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nresumed" });
  assert.equal((await desktop.peer.next("offer", (m) => m.from === "cam-2")).sdp, "v=0\r\nresumed");
});

test("resume tokens are bound to their session and peer and are never shared", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktopA = await registerDesktop(server.url, "desktop-A");
  const desktopB = await registerDesktop(server.url, "desktop-B");
  const camA = await pairMobile(server.url, desktopA, "cam-a");
  const camB = await pairMobile(server.url, desktopB, "cam-b");
  t.after(() => {
    desktopA.peer.close();
    desktopB.peer.close();
    camA.peer.close();
    camB.peer.close();
  });

  // Tokens are long, random and distinct.
  assert.match(camA.token, /^[A-Za-z0-9_-]{43,}$/);
  assert.notEqual(camA.token, camB.token);

  camA.peer.close();
  await desktopA.peer.next("peer-left");

  async function attempt(message: Record<string, unknown>): Promise<unknown> {
    const peer = await Peer.connect(server.url);
    t.after(() => peer.close());
    peer.send({ type: "pair", ...message });
    return (await peer.next("pair-error")).reason;
  }

  // Wrong session, wrong peer, and another session's token all fail identically.
  assert.equal(await attempt({ mobilePeerId: "cam-a", sessionId: desktopB.sessionId, resumeToken: camA.token }), "invalid-resume");
  assert.equal(await attempt({ mobilePeerId: "cam-b", sessionId: desktopA.sessionId, resumeToken: camA.token }), "invalid-resume");
  assert.equal(await attempt({ mobilePeerId: "cam-a", sessionId: desktopA.sessionId, resumeToken: camB.token }), "invalid-resume");
  assert.equal(await attempt({ mobilePeerId: "cam-a", sessionId: desktopA.sessionId, resumeToken: "x".repeat(64) }), "invalid-resume");
  assert.equal(await attempt({ mobilePeerId: "unknown", sessionId: desktopA.sessionId, resumeToken: camA.token }), "invalid-resume");
  assert.equal(await attempt({ mobilePeerId: "cam-a", resumeToken: camA.token }), "invalid-request");

  // The legitimate holder can still resume after all those failures.
  const ok = await Peer.connect(server.url);
  t.after(() => ok.close());
  ok.send({ type: "pair", mobilePeerId: "cam-a", sessionId: desktopA.sessionId, resumeToken: camA.token });
  assert.equal((await ok.next("paired")).resumed, true);
});

test("a reserved slot counts against capacity until the 30 second grace expires", async (t) => {
  let clock = 1_000_000;
  const server = await startServer({ clock: () => clock, maxCameras: 2 });
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const mobiles = await pairMany(server.url, desktop, 2);
  t.after(() => closeAll(desktop, mobiles));

  const dropped = mobiles[0]!;
  dropped.peer.close();
  const left = await desktop.peer.next("peer-left", (m) => m.peerId === "cam-1");
  assert.equal(left.reservedUntil, clock + 30_000);

  // While reserved, a newcomer cannot take the slot.
  const newcomer = await Peer.connect(server.url);
  t.after(() => newcomer.close());
  newcomer.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-x" });
  assert.equal((await newcomer.next("pair-error")).reason, "capacity-full");

  // Just before the grace ends, resume still works.
  clock += 29_000;
  getServerControls(server.wss).sweep();
  const early = await Peer.connect(server.url);
  t.after(() => early.close());
  early.send({ type: "pair", mobilePeerId: "cam-1", sessionId: desktop.sessionId, resumeToken: dropped.token });
  assert.equal((await early.next("paired")).resumed, true);

  // Drop again and let the grace expire: the slot is released and resume fails.
  early.close();
  await desktop.peer.next("peer-left", (m) => m.peerId === "cam-1" && m.reserved === true);
  clock += 31_000;
  getServerControls(server.wss).sweep();
  const removed = await desktop.peer.next("peer-left", (m) => m.peerId === "cam-1" && m.reserved === false);
  assert.equal(removed.slot, 1);

  const late = await Peer.connect(server.url);
  t.after(() => late.close());
  late.send({ type: "pair", mobilePeerId: "cam-1", sessionId: desktop.sessionId, resumeToken: dropped.token });
  assert.equal((await late.next("pair-error")).reason, "invalid-resume");

  // And the freed slot is now available to a new camera.
  const replacement = await Peer.connect(server.url);
  t.after(() => replacement.close());
  replacement.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-x" });
  const paired = await replacement.next("paired");
  assert.equal(paired.slot, 1);
});

test("a camera re-pairing with a new code replaces itself instead of duplicating", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const first = await pairMobile(server.url, desktop, "cam-dup");
  t.after(() => {
    desktop.peer.close();
    first.peer.close();
  });

  const second = await Peer.connect(server.url);
  t.after(() => second.close());
  second.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-dup" });
  const paired = await second.next("paired");

  assert.equal(paired.slot, first.slot);
  assert.equal(paired.cameraCount, 1);
  assert.equal(await first.peer.closed, 4002);

  // The stale socket's close must not have removed or reserved the new one.
  await desktop.peer.expectNone("peer-left", 100);
  second.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nnew" });
  assert.equal((await desktop.peer.next("offer")).from, "cam-dup");
});

test("repeated failed pairing attempts are rate limited and recover after the window", async (t) => {
  let clock = 5_000_000;
  const server = await startServer({
    clock: () => clock,
    pairFailureLimit: 4,
    pairFailureWindowMs: 60_000,
  });
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  t.after(() => desktop.peer.close());

  const attacker = await Peer.connect(server.url);
  t.after(() => attacker.close());
  const valid = await latestCode(desktop);
  const wrong = valid === "000000" ? "111111" : "000000";

  for (let i = 0; i < 4; i += 1) {
    attacker.send({ type: "pair", pairingCode: wrong, mobilePeerId: "atk" });
    assert.equal((await attacker.next("pair-error")).reason, "invalid-code");
  }

  // Now even the correct code is refused, without being evaluated.
  attacker.send({ type: "pair", pairingCode: valid, mobilePeerId: "atk" });
  const limited = await attacker.next("pair-error");
  assert.equal(limited.reason, "rate-limited");
  assert.equal(typeof limited.retryAfterMs, "number");
  assert.ok(Number(limited.retryAfterMs) > 0 && Number(limited.retryAfterMs) <= 60_000);
  await desktop.peer.expectNone("paired", 50);

  clock += 61_000;
  attacker.send({ type: "pair", pairingCode: valid, mobilePeerId: "atk" });
  assert.equal((await attacker.next("paired")).mobilePeerId, "atk");
});

/**
 * One deterministic heartbeat round with no fixed sleeps and no signaling
 * traffic (messages would themselves count as proof of life and mask the very
 * rule under test). It waits for the real condition: every responding socket's
 * pong has been processed by the server, i.e. only the mute sockets are still
 * awaiting one.
 */
async function heartbeatRound(
  controls: ReturnType<typeof getServerControls>,
  mute: Peer[] = []
): Promise<void> {
  controls.heartbeatTick();
  const deadline = Date.now() + 5000;
  while (controls.awaitingPong() > mute.length) {
    if (Date.now() > deadline) {
      throw new Error(`pongs not processed: ${controls.awaitingPong()} still waiting`);
    }
    await sleep(2);
  }
}

test("a healthy session survives far beyond the 30 minute TTL while heartbeats continue", async (t) => {
  let clock = 10_000_000;
  const server = await startServer({ clock: () => clock });
  t.after(() => server.stop());
  const controls = getServerControls(server.wss);
  const desktop = await registerDesktop(server.url);
  const mobile = await pairMobile(server.url, desktop, "cam-live");
  t.after(() => {
    desktop.peer.close();
    mobile.peer.close();
  });

  // 95 minutes with no signaling traffic at all, but live sockets answering pings.
  for (let minute = 0; minute < 95; minute += 1) {
    clock += 60_000;
    await heartbeatRound(controls);
    controls.sweep();
  }

  assert.equal(controls.stats().sessions, 1);
  assert.equal(controls.stats().cameras, 1);

  // The session still routes media negotiation.
  mobile.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\nlong-lived" });
  assert.equal((await desktop.peer.next("offer")).from, "cam-live");
  await desktop.peer.expectNone("peer-left", 20);
  await mobile.peer.expectNone("peer-left", 20);
});

test("a session with no proof of life is still expired after the TTL", async (t) => {
  let clock = 20_000_000;
  const server = await startServer({ clock: () => clock });
  t.after(() => server.stop());
  const controls = getServerControls(server.wss);
  const desktop = await registerDesktop(server.url);
  const mobile = await pairMobile(server.url, desktop, "cam-idle");
  t.after(() => {
    desktop.peer.close();
    mobile.peer.close();
  });

  clock += 31 * 60_000;
  controls.sweep();

  assert.equal(controls.stats().sessions, 0);
  assert.equal(await mobile.peer.closed, 4000);
  assert.equal(await desktop.peer.closed, 4000);
});

test("a camera that stops answering pings is detected and its slot reserved", async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  const controls = getServerControls(server.wss);
  const desktop = await registerDesktop(server.url);
  const healthy = await pairMobile(server.url, desktop, "cam-ok");

  // A phone that vanished (Wi-Fi off) never pongs.
  const silent = await Peer.connect(server.url, { autoPong: false });
  silent.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "cam-gone" });
  await silent.next("paired");
  await desktop.peer.next("paired", (m) => m.mobilePeerId === "cam-gone");
  t.after(() => {
    desktop.peer.close();
    healthy.peer.close();
    silent.close();
  });

  // Round one pings everyone and marks them not-yet-alive; the healthy peers
  // pong, the silent one cannot. Round two terminates whoever never answered.
  await heartbeatRound(controls, [silent]);
  controls.heartbeatTick();

  const left = await desktop.peer.next("peer-left", (m) => m.peerId === "cam-gone");
  assert.equal(left.reserved, true);
  await desktop.peer.expectNone("peer-left", 50, (m) => m.peerId === "cam-ok");
});

test("single-camera mode (maxCameras 1) keeps the original one-device behaviour", async (t) => {
  const server = await startServer({ maxCameras: 1 });
  t.after(() => server.stop());
  const desktop = await registerDesktop(server.url);
  const cam = await pairMobile(server.url, desktop, "only");
  t.after(() => {
    desktop.peer.close();
    cam.peer.close();
  });

  const second = await Peer.connect(server.url);
  t.after(() => second.close());
  second.send({ type: "pair", pairingCode: await latestCode(desktop), mobilePeerId: "second" });
  assert.equal((await second.next("pair-error")).reason, "capacity-full");
});

test("camera-stop tells the desktop which camera stopped and affects no other camera", async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const desktop = await registerDesktop(server.url);
  const a = await pairMobile(server.url, desktop, "cam-a");
  const b = await pairMobile(server.url, desktop, "cam-b");

  a.peer.send({ type: "camera-stop" });
  const stopped = await desktop.peer.next("camera-stopped");
  assert.equal(stopped.peerId, "cam-a");
  assert.equal(stopped.slot, a.slot);

  // Nobody else hears about it, and nobody is disconnected or released.
  await b.peer.expectNone("camera-stopped");
  await b.peer.expectNone("peer-left");
  await desktop.peer.expectNone("peer-left");
  assert.equal(a.peer.ws.readyState, a.peer.ws.OPEN);

  // The stopped camera is still paired: it can start again with a new offer.
  a.peer.send({ type: "offer", to: "desktop-1", sdp: "v=0\r\n" });
  assert.equal((await desktop.peer.next("offer")).from, "cam-a");
  assert.equal(getServerControls(server.wss).stats().cameras, 2);
});

test("only a paired camera can send camera-stop; it cannot be forged for another camera", async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const desktop = await registerDesktop(server.url);
  const a = await pairMobile(server.url, desktop, "cam-a");
  await pairMobile(server.url, desktop, "cam-b");

  // The desktop is not a camera.
  desktop.peer.send({ type: "camera-stop" });
  assert.equal((await desktop.peer.next("error")).message, "Only a camera can stop its video");

  // An unregistered socket is refused.
  const stranger = await Peer.connect(server.url);
  stranger.send({ type: "camera-stop", peerId: "cam-b" });
  assert.equal((await stranger.next("error")).message, "Not registered");

  // A payload peerId is ignored: the stop is attributed to the sender's socket.
  a.peer.send({ type: "camera-stop", peerId: "cam-b" });
  assert.equal((await desktop.peer.next("camera-stopped")).peerId, "cam-a");
  await desktop.peer.expectNone("camera-stopped");
});
