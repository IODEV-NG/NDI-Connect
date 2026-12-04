# Option C: native Android application

Status: proposal. Third-party details must be re-verified before building.

## Why consider it
- **Offline:** works on an isolated LAN; no certificates or internet needed.
- **Real background streaming (C2 only):** native capture in a camera-type
  foreground service can keep streaming with the screen off. A PWA/browser tab is
  suspended, and a WebView (C1) most likely is too; see the review section below.
- Better camera control (zoom, torch, focus, resolution, frame-rate lock) and a
  more reliable reconnect than a web page.

Limits: **Android only.** iPhones would still need a PWA over Option A or B.

## Two ways to build it

### C1. Capacitor wrapper around the existing React app (least work)
- The web app is packaged inside the APK and served from a local secure origin
  (`https://localhost` inside the WebView), so the camera API is allowed with **no
  certificate on the desktop**.
- Signaling and the pairing page talk to the desktop over the LAN. A secure-origin
  page connecting to plain `ws://` is mixed content, so the WebView must allow it
  and Android's network security config must permit cleartext to the LAN. That
  means **signaling is unencrypted on the LAN**, exposing pairing codes and resume
  tokens to anyone sniffing the Wi-Fi. Mitigations: pair by scanning a QR code that
  carries a one-time secret and the desktop's certificate fingerprint, then use WSS
  with that pinned fingerprint (no public CA needed).
- A foreground-service plugin alone is unlikely to give background streaming from a
  WebView (see review below).
- Reuses almost all current code (`CameraLink`, sender, UI). Lowest cost and risk.

### C2. Fully native (Kotlin + WebRTC SDK)
- Best performance and control, separate codebase, separate WebRTC integration
  (`libwebrtc` build/SDK), and we must reimplement the pairing protocol client and
  its tests. Highest cost; consider only if C1 hits real limits.

## Distribution
- **GitHub Releases APK** (sideload): free, but users must allow "install unknown
  apps", which is a friction and trust hurdle for ordinary teams.
- **Google Play:** $25 one-time developer fee, review and policy compliance, no
  sideloading step; Play forbids disabling TLS validation, which the pinned-
  fingerprint approach respects.
- Either way we must create and **safely custody the app signing key**; losing it
  blocks updates.

## Security
- No browser-trust problem and no CA on phones.
- Pin the desktop certificate fingerprint learned at pairing (QR or manual code).
- Store resume credentials in the Android keystore rather than web storage.
- The APK is easily decompiled: no secrets inside it.

## Costs and maintenance
- One-time: Android toolchain, signing key, optional Play fee.
- Ongoing: Android OS/target-SDK deadlines, camera permission policy changes,
  device-specific camera quirks (large test matrix), APK release pipeline, support.

## Recommendation
Pursue **C1** for Android once the Windows app ships, as the offline-capable and
background-capable path; keep PWA (with B or A) for iPhones. Revisit C2 only if C1
proves insufficient.


## Review: can the Capacitor approach carry our WebRTC pipeline without certificates?

Short answer: **camera + WebRTC yes, with no certificate installed; background
streaming probably no.** Nothing below has been run on a device; each item needs a
spike on two or three real Android phones before committing.

**What works (expected, by design of Android System WebView = Chromium):**
- *Secure context without HTTPS to the desktop.* Capacitor serves the bundled app
  from `http(s)://localhost`. Chromium treats `localhost` as a secure context either
  way, so `getUserMedia` is available. The app needs the `CAMERA` permission, and
  Capacitor's WebView client forwards the camera permission request.
- *Same WebRTC engine as Chrome.* `RTCPeerConnection`, `addTrack`, `replaceTrack`
  (camera flip), `setParameters` bitrate caps and `getStats` are unchanged, so
  `useWebRtcSender`, `CameraLink` and the desktop receiver need no WebRTC changes.
  Media is DTLS-SRTP regardless of how signaling is carried.
- *No certificate on the phone or desktop for the Android path.*

**What must be chosen carefully:**
1. **Mixed content.** If the app origin is `https://localhost` (Capacitor default) a
   `ws://192.168.x.x` signaling connection is mixed content and is blocked unless
   the WebView is configured to allow it. Using the `http` scheme for the app origin
   (`server.androidScheme: "http"`) with cleartext allowed avoids mixed content
   while keeping `localhost` secure. To be confirmed on devices.
2. **Self-signed WSS is not an escape hatch.** A WebView gives no hook to accept an
   untrusted certificate for a WebSocket (the SSL error callback covers page loads,
   not WebSockets). Encrypted signaling would need a native plugin doing the socket
   with certificate pinning, or application-level message authentication.
3. **Signaling is then cleartext on the LAN**: pairing codes and resume tokens could
   be sniffed by someone on the same Wi-Fi, and an attacker who can alter signaling
   could swap the DTLS fingerprint (man-in-the-middle on media). Mitigation: pair by
   scanning a QR code that carries a one-time secret and use it to authenticate
   signaling messages (HMAC); this is new protocol work and a security review.
4. **The web app assumes it is served by the desktop.** `signaling-url.ts` and
   `ice-config.ts` derive addresses from `window.location`. Inside Capacitor the
   location is `localhost`, so the desktop address must come from user input or QR.
   `/ice-config` already sends permissive CORS headers, so cross-origin fetch works.
5. **Background streaming is likely not possible with a WebView.** Chromium pauses
   page video capture when the activity is not visible, and Android 11+ restricts
   background camera access to a foreground service of type `camera`, which a
   WebView page does not control. The earlier statement that "a foreground-service
   plugin" would give background streaming was too optimistic. Keeping the screen
   on works (wake lock or `FLAG_KEEP_SCREEN_ON`); true screen-off streaming needs
   native capture (CameraX + native WebRTC, option C2).
6. **WebView version risk.** WebView updates through Google Play; very old phones
   may have an old engine. Wake Lock and some WebRTC APIs vary by version.

**Proposed spike (acceptance criteria):** Capacitor shell with `http` scheme and
cleartext allowed; manual desktop address entry; pair, stream, flip, bitrate profile,
reconnect/resume on 3 phones against the Windows app over plain HTTP/WS; measure
screen-off and app-switch behaviour; confirm no certificate is installed anywhere.
Decision after the spike: ship C1 as "foreground use" Android app, or invest in C2.

See also: `docs/android-spike/CAPACITOR-SPIKE-PLAN.md` (the proof-of-concept plan).
