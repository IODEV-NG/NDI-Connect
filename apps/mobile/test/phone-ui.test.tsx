/**
 * The six phone screens, rendered to static markup in each state, plus the
 * profile table kept in sync with @iodev/shared.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { PhoneCamera, type CameraMode } from "../src/screens/PhoneCamera";
import { PhoneDisconnected, describeEnd } from "../src/screens/PhoneDisconnected";
import { PhonePairing } from "../src/screens/PhonePairing";
import { describeCameraError } from "../src/lib/camera-errors";
import { DEFAULT_PROFILE, PROFILES } from "../src/lib/profiles";
import { describeTransmission, type SenderStats } from "../src/lib/sender-stats";
import { DEFAULT_VIDEO_PROFILE, VIDEO_PROFILES } from "../../../packages/shared/src/protocol";

const noop = () => undefined;

function camera(over: Partial<Parameters<typeof PhoneCamera>[0]> = {}): string {
  return renderToStaticMarkup(
    <PhoneCamera
      mode="preview"
      stream={null}
      slot={2}
      desktopName="Church Desktop"
      facingMode="environment"
      cameraError={null}
      cameraStarting={false}
      switchError={null}
      senderError={null}
      profile="standard"
      transmission={null}
      reconnect={null}
      onStart={noop}
      onStop={noop}
      onFlip={noop}
      onProfile={noop}
      onRetryCamera={noop}
      onLeave={noop}
      {...over}
    />
  );
}

const stats = (over: Partial<SenderStats> = {}): SenderStats => ({
  at: 1, bytesSent: 1e6, framesEncoded: 900, bitrateKbps: 1100, fps: 30, width: 960, height: 540,
  limitation: "none", rttMs: 20, remoteConfirmed: true, active: true, ...over,
});

// ---- 1. Pairing --------------------------------------------------------------

test("pairing screen: code entry, optional name, Connect disabled until 6 digits", () => {
  const html = renderToStaticMarkup(
    <PhonePairing initialCode="" initialName="" connecting={false} error={null} cameraOk notice={null} onPair={noop} />
  );
  assert.match(html, /Connect this phone as a camera/);
  assert.match(html, /Camera name \(optional\)/);
  assert.match(html, /Pairing code/);
  assert.match(html, /<button[^>]*disabled[^>]*>Connect</);
});

test("pairing screen: ?code= auto-fill enables Connect; connecting and error states", () => {
  const filled = renderToStaticMarkup(
    <PhonePairing initialCode="482913" initialName="Stage left" connecting={false} error={null} cameraOk notice={null} onPair={noop} />
  );
  assert.doesNotMatch(filled, /<button[^>]*disabled[^>]*>Connect</);
  assert.match(filled, /value="Stage left"/);
  assert.match(filled, /pairing-code">482913</);
  // A pre-filled or wrong code can always be corrected.
  assert.match(filled, />Change code</);

  const busy = renderToStaticMarkup(
    <PhonePairing initialCode="482913" initialName="" connecting error={null} cameraOk notice={null} onPair={noop} />
  );
  assert.match(busy, /Connecting…/);
  assert.doesNotMatch(busy, />Change code</);

  const empty = renderToStaticMarkup(
    <PhonePairing initialCode="" initialName="" connecting={false} error={null} cameraOk notice={null} onPair={noop} />
  );
  assert.doesNotMatch(empty, />Change code</);

  const failed = renderToStaticMarkup(
    <PhonePairing initialCode="" initialName="" connecting={false} error="That code is not valid." cameraOk notice={null} onPair={noop} />
  );
  assert.match(failed, /role="alert"/);
  assert.match(failed, /That code is not valid/);
});

test("pairing screen warns up front when the page is not secure", () => {
  const html = renderToStaticMarkup(
    <PhonePairing initialCode="" initialName="" connecting={false} error={null} cameraOk={false} notice={null} onPair={noop} />
  );
  assert.match(html, /Camera needs a secure connection/);
  assert.match(html, /https:\/\//);
});

// ---- 2. Connected / waiting ---------------------------------------------------

test("waiting screen: connected slot, camera starting, permission denied, insecure", () => {
  const starting = camera({ mode: "waiting", cameraStarting: true });
  assert.match(starting, /Connected as CAM 2/);
  assert.match(starting, /Paired with Church Desktop/);
  assert.match(starting, /Starting the camera/);

  const denied = camera({ mode: "waiting", cameraError: describeCameraError({ name: "NotAllowedError" }) });
  assert.match(denied, /Camera access is blocked/);
  assert.match(denied, /Allow camera access/);
  assert.match(denied, />Try again</);

  const insecure = camera({
    mode: "waiting",
    cameraError: { kind: "insecure-context", title: "Camera needs a secure connection", message: "Open the https:// address", retryable: false },
  });
  assert.match(insecure, /secure connection/);
  assert.doesNotMatch(insecure, />Try again</);
});

// ---- 3. Preview ---------------------------------------------------------------

test("preview screen: camera label, not transmitting, quality choices, start and flip", () => {
  const html = camera({ mode: "preview" });
  assert.match(html, /CAM 2/);
  assert.match(html, />Connected</);
  assert.match(html, /Rear camera/);
  assert.match(html, /Flip camera/);
  assert.match(html, /Start transmitting/);
  assert.match(html, /role="radiogroup"/);
  assert.match(html, /aria-checked="true"[^>]*>Standard/);
  assert.match(html, /540p/);
  assert.doesNotMatch(html, /Stop transmitting/);
});

test("preview screen: Start is disabled until the camera stream exists", () => {
  assert.match(camera({ stream: null }), /<button[^>]*disabled[^>]*>Start transmitting</);
});

// ---- 4. Transmitting ----------------------------------------------------------

test("transmitting screen says in plain words that video is live and shows quality", () => {
  const transmission = describeTransmission({ connectionState: "connected", iceState: "connected", stats: stats(), inactiveSamples: 0 });
  const html = camera({ mode: "transmitting", transmission });
  assert.match(html, />Live</);
  assert.match(html, /LIVE — desktop is receiving/);
  assert.match(html, /960×540 · 30 fps · 1\.1 Mbps/);
  assert.match(html, /Connection: Good/);
  assert.match(html, /Stop transmitting/);
  assert.doesNotMatch(html, /Start transmitting/);
  assert.doesNotMatch(html, /Leave this desktop/, "cannot leave by accident while live");
});

test("transmitting screen never claims LIVE while connecting, stalled or failed", () => {
  const view = (over: Parameters<typeof describeTransmission>[0]) => camera({ mode: "transmitting", transmission: describeTransmission(over) });

  const connecting = view({ connectionState: "connecting", iceState: "checking", stats: null, inactiveSamples: 0 });
  assert.match(connecting, /CONNECTING/);
  assert.doesNotMatch(connecting, /LIVE —/);
  assert.match(connecting, />Starting</);

  const stalled = view({ connectionState: "connected", iceState: "connected", stats: stats(), inactiveSamples: 5 });
  assert.match(stalled, /NOT SENDING — video has stopped/);
  assert.doesNotMatch(stalled, /LIVE —/);

  const failed = view({ connectionState: "failed", iceState: "failed", stats: null, inactiveSamples: 0 });
  assert.match(failed, /NOT SENDING — cannot reach the desktop/);
  assert.match(failed, /phone-live--failed/);
});

test("a sender error is shown to the operator", () => {
  assert.match(camera({ mode: "transmitting", senderError: "Could not send the camera offer to the desktop." }), /Could not send the camera offer/);
});

// ---- 5. Reconnecting ----------------------------------------------------------

test("reconnecting screen explains what is happening and offers Give up", () => {
  const html = camera({ mode: "reconnecting", reconnect: { attempt: 3, secondsLeft: 21 } });
  assert.match(html, /Connection lost/);
  assert.match(html, /attempt 3 · 21s left/);
  assert.match(html, /slot is being held/);
  assert.match(html, />Reconnecting</);
  assert.match(html, /Give up/);
  assert.doesNotMatch(html, /Start transmitting/);
  assert.doesNotMatch(html, /Flip camera/);
});

// ---- 6. Disconnected / error --------------------------------------------------

test("disconnected screen: a clear reason per way a session can end", () => {
  const html = renderToStaticMarkup(<PhoneDisconnected title="Desktop disconnected" message="Pair again when it is back." onPairAgain={noop} />);
  assert.match(html, /role="alert"/);
  assert.match(html, /Desktop disconnected/);
  assert.match(html, /Pair again/);

  assert.equal(describeEnd("desktop-left", "").title, "Desktop disconnected");
  assert.equal(describeEnd("removed-by-desktop", "").title, "Disconnected by the desktop");
  const lost = describeEnd("connection-lost", "Could not reconnect to the desktop.");
  assert.equal(lost.title, "Connection lost");
  assert.match(lost.message, /same Wi-Fi/);
});

// ---- Mode coverage ------------------------------------------------------------

test("every camera mode renders without throwing", () => {
  for (const mode of ["waiting", "preview", "transmitting", "reconnecting"] as CameraMode[]) {
    assert.ok(camera({ mode, reconnect: mode === "reconnecting" ? { attempt: 1, secondsLeft: 30 } : null }).length > 100, mode);
  }
});

// ---- Profiles ---------------------------------------------------------------

test("phone video profiles match the shared protocol profiles exactly", () => {
  assert.equal(DEFAULT_PROFILE, DEFAULT_VIDEO_PROFILE);
  for (const name of ["eco", "standard", "high"] as const) {
    const phone = PROFILES[name];
    const shared = VIDEO_PROFILES[name];
    assert.deepEqual(
      { width: phone.width, height: phone.height, frameRate: phone.frameRate, maxBitrateKbps: phone.maxBitrateKbps },
      { width: shared.width, height: shared.height, frameRate: shared.frameRate, maxBitrateKbps: shared.maxBitrateKbps },
      name
    );
  }
});
