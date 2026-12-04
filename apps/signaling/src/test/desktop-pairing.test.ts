/**
 * Tests for the desktop pairing state machine.
 *
 * They live in the signaling suite because that is the workspace package with a
 * TypeScript test loader available (tsx). The module under test imports only
 * @iodev/shared, so it runs without Electron.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SignalingMessage } from "@iodev/shared";
import {
  createDesktopPairingSession,
  type DesktopPairingState,
} from "../../../desktop/src/main/pairing-service.js";

function collect() {
  const sent: SignalingMessage[] = [];
  const states: DesktopPairingState[] = [];
  const paired: Array<{ sessionId: string; mobilePeerId: string; mobileName: string | null }> = [];
  const left: string[] = [];

  const session = createDesktopPairingSession({
    desktopId: "desktop-1",
    desktopName: "Editing Suite",
    send: (message) => sent.push(message),
    onStateChange: (state) => states.push(state),
    onPaired: (info) => paired.push(info),
    onMobileLeft: (peerId) => left.push(peerId),
  });

  return { session, sent, states, paired, left };
}

test("desktop registers with its identity when the socket opens", () => {
  const { session, sent } = collect();
  session.handleOpen();

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: "register-desktop",
    desktopId: "desktop-1",
    desktopName: "Editing Suite",
  });
  assert.equal(session.getState().status, "registering");
});

test("a server-issued code puts the desktop in the waiting state", () => {
  const { session } = collect();
  session.handleOpen();

  session.handleMessage(
    JSON.stringify({
      type: "desktop-registered",
      sessionId: "s-1",
      desktopId: "desktop-1",
      pairingCode: "123456",
      expiresAt: Date.now() + 60_000,
    })
  );

  const state = session.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.sessionId, "s-1");
  assert.equal(state.pairingCode, "123456");
});

test("the desktop is only reported paired after the server confirms it", () => {
  const { session, paired } = collect();
  session.handleOpen();
  session.handleMessage(
    JSON.stringify({
      type: "desktop-registered",
      sessionId: "s-1",
      desktopId: "desktop-1",
      pairingCode: "123456",
      expiresAt: Date.now() + 60_000,
    })
  );

  assert.equal(session.getState().status, "waiting");

  session.handleMessage(
    JSON.stringify({
      type: "paired",
      sessionId: "s-1",
      desktopPeerId: "desktop-1",
      mobilePeerId: "mobile-A",
      mobileName: "Pixel",
    })
  );

  const state = session.getState();
  assert.equal(state.status, "paired");
  assert.equal(state.mobilePeerId, "mobile-A");
  assert.deepEqual(paired, [
    { sessionId: "s-1", mobilePeerId: "mobile-A", mobileName: "Pixel" },
  ]);
});

test("a mobile disconnect clears the paired device and notifies", () => {
  const { session, left } = collect();
  session.handleOpen();
  session.handleMessage(
    JSON.stringify({
      type: "desktop-registered",
      sessionId: "s-1",
      desktopId: "desktop-1",
      pairingCode: "123456",
      expiresAt: Date.now() + 60_000,
    })
  );
  session.handleMessage(
    JSON.stringify({
      type: "paired",
      sessionId: "s-1",
      desktopPeerId: "desktop-1",
      mobilePeerId: "mobile-A",
    })
  );

  session.handleMessage(JSON.stringify({ type: "peer-left", peerId: "mobile-A", role: "mobile" }));

  const state = session.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.mobilePeerId, null);
  assert.deepEqual(left, ["mobile-A"]);
});

test("a socket close returns the desktop to idle without a code", () => {
  const { session } = collect();
  session.handleOpen();
  session.handleMessage(
    JSON.stringify({
      type: "desktop-registered",
      sessionId: "s-1",
      desktopId: "desktop-1",
      pairingCode: "123456",
      expiresAt: Date.now() + 60_000,
    })
  );

  session.handleClose();

  const state = session.getState();
  assert.equal(state.status, "idle");
  assert.equal(state.pairingCode, null);
  assert.equal(state.sessionId, null);
  assert.match(String(state.lastError), /Disconnected/);
});

test("malformed server output is reported instead of throwing", () => {
  const { session } = collect();
  session.handleMessage("not json");
  assert.match(String(session.getState().lastError), /malformed/);
});

test("camera-stopped from a live camera is surfaced, others and unknown peers are ignored", () => {
  const signals: Array<{ type: string; from: string }> = [];
  const session = createDesktopPairingSession({
    desktopId: "desktop-1",
    send: () => undefined,
    onSignal: (s) => signals.push({ type: s.type, from: s.from }),
  });
  session.handleOpen();
  session.handleMessage(
    JSON.stringify({
      type: "desktop-registered",
      sessionId: "s-1",
      desktopId: "desktop-1",
      pairingCode: "123456",
      expiresAt: Date.now() + 60_000,
      cameraCount: 0,
      maxCameras: 5,
    })
  );
  session.handleMessage(
    JSON.stringify({ type: "paired", sessionId: "s-1", desktopPeerId: "desktop-1", mobilePeerId: "cam-a", slot: 1 })
  );

  session.handleMessage(JSON.stringify({ type: "camera-stopped", peerId: "cam-a", slot: 1 }));
  session.handleMessage(JSON.stringify({ type: "camera-stopped", peerId: "ghost" }));
  assert.deepEqual(signals, [{ type: "camera-stopped", from: "cam-a" }]);
  // The camera is still listed as connected: stopped is not disconnected.
  assert.equal(session.getState().cameras[0]?.connection, "connected");
});
