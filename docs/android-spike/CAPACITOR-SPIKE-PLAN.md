# Capacitor Android proof of concept: plan

Status: **plan for review. Nothing is installed or built.** The spike is isolated
from the PWA, production code and CI, and it is thrown away or kept out of the
product after the report. It does not implement the signaling-protocol changes in
section 4 (those wait for a security review), and it adds no certificates.

## 0. Revisions after the dependency research (see DEPENDENCY-REPORT.md)
- **Cleartext needs a manual manifest edit.** `server.cleartext` in `capacitor.config.ts`
  does not enable it for a project without Cordova plugins; the template manifest also has
  no `CAMERA` permission. `android-overrides/AndroidManifest.edits.md` lists the edits.
- **Dependencies are exactly the three approved packages** (`@capacitor/core`,
  `@capacitor/android`, `@capacitor/cli`, all 8.6.2, MIT). The web build borrows vite, the
  React plugin and React from `apps/mobile`, so no other package is added.
- **Desktop probe uses `/ice-config`**, not `/health`: only `/ice-config` sends CORS
  headers, and the WebView origin is `http://localhost`.
- **Foreground-service work is out of this phase** (no plugin or service without separate
  approval); tests T10-T11 run without it and T12 stays pending.
- **Security design** is a separate review document (`SIGNALING-SECURITY-DESIGN.md`); the
  spike keeps today's protocol on a controlled test network.
- **Harness:** `scripts/android/measure-desktop.mjs` and `TEST-RECORD-SHEET.md` are ready;
  the harness has only been exercised against simulated phones.

- **127.0.0.1 is desktop-local only.** On a phone it is the phone itself. The Android build
  refuses `127.x`/`localhost`, never falls back to it, and says so on the connect screen;
  physical phones must use the Windows PC's real private LAN IP.
- **Gate:** no physical end-to-end test until the independent security review
  (`SECURITY-REVIEW-REQUEST.md`) is recorded and the preconditions in
  `THREE-PHONE-TEST-PROCEDURE.md` section 2 are ticked.

## 1. Question the spike answers
Can the existing React camera app, wrapped by Capacitor, on 2-3 real Android phones:
1. get camera access with **no certificate** anywhere,
2. run our unchanged WebRTC sender against the desktop (offer/answer/ICE, camera flip,
   bitrate profiles, reconnect/resume),
3. pair over the LAN using the **existing** pairing-code and resume-token
   authentication, and
4. keep streaming in the foreground and (the unknown) in the background / screen off?

## 2. Proposed architecture
```
apps/android-spike/               new, private workspace package, NOT in CI or `pnpm -r build`
  package.json                    scripts named spike:* only (so recursive build/typecheck skip it)
  capacitor.config.ts             appId ng.iodev.ndiconnect.spike, server.androidScheme "http",
                                  server.cleartext true, webDir "dist"
  vite.config.ts                  its own build; reuses ../mobile/src, aliases two shim modules
  src/main-native.tsx             entry: address screen, then the mobile <App/>; NO service worker
  src/native/signaling-url.ts     shim: same exports, reads the desktop address from storage
  src/native/ConnectScreen.tsx    one field: desktop address (e.g. 192.168.1.50), saved locally
  android/                        generated Gradle project (cap add android)
    app/src/main/java/.../ForegroundStreamPlugin.java   ~60-line custom plugin (no 3rd party)
```
- **Isolation:** `apps/mobile` is not edited. The native build imports its source and
  swaps two modules at bundle time, so the PWA, its tests and its build are untouched.
- **Secure context without certificates:** the WebView origin is `http://localhost`.
  Chromium treats `localhost` as secure, so `getUserMedia` and `navigator.wakeLock`
  are available. Using the `http` scheme (instead of Capacitor's default `https`)
  means plain `ws://` to the desktop is not blocked as mixed content.
- **Cleartext:** `cleartext: true` (network security config) lets the WebView reach
  `http://<desktop-ip>:8080` and `ws://<desktop-ip>:8787`. The spike allows cleartext
  globally; a product build would restrict it.
- **Desktop side: no change.** The desktop already serves plain HTTP 8080 and plain
  WS 8787 on the LAN when no certificate is installed. The spike runs against the
  packaged or dev desktop in that mode.
- **Debuggability:** debug builds enable WebView debugging so the page can be
  inspected from a laptop (`chrome://inspect`, `adb logcat`).

## 3. How the existing React app is reused
| Piece | Reuse |
|---|---|
| `App.tsx`, `CameraLink`, `useWebRtcSender`, `useCameraStream`, profiles, UI | **Unchanged**, imported from `apps/mobile/src` |
| `lib/signaling-url.ts` | **Swapped** by a shim: `deriveSignalingUrl()` and `deriveIceConfigUrl()` return `ws://<saved-address>:8787/signaling` and `http://<saved-address>:8080/ice-config` instead of deriving from `window.location` |
| `?code=` URL handling | Not used; the existing manual pairing-code entry screen is used |
| Session resume (`sessionStorage`) | Unchanged; expected to reset when the app process is killed (recorded, not fixed) |
| Service worker / PWA install | Not included in the native bundle |
| `/ice-config` CORS | Already `Access-Control-Allow-Origin: *`, so the cross-origin fetch from `localhost` works |

Expected web-side code in the spike: two small shim files and one screen. Nothing in
the WebRTC path changes.

## 4. Desktop discovery and authenticated signaling

### 4.1 Discovery (spike)
Manual entry of the desktop's LAN address, which the desktop already shows
(`mobileUrl`). Alternatives for later, each with its own cost:

| Method | Cost |
|---|---|
| Manual address (spike) | none |
| QR code on the desktop, scanned in the app | desktop QR renderer + a barcode-scanner plugin (new dependencies) |
| mDNS / Android NSD | a desktop mDNS advertiser (dependency) + an Android discovery plugin |

### 4.2 Authentication in the spike (existing mechanisms only)
- A phone pairs with a **one-use 6-digit code** that rotates after every pairing,
  expires in 5 minutes and is rate limited (8 failures/min/address).
- After pairing it holds a **32-byte resume token** bound to session and peer,
  rotated on every resume; the server stores only its hash.
- Every relayed message is attributed to the authenticated socket, never to a
  payload field.
- **Weakness being measured, not fixed:** all of it travels in **cleartext** over the
  LAN (`ws://`). Anyone able to read that Wi-Fi traffic can see the pairing code,
  resume token and SDP (including the DTLS fingerprint and LAN IPs).

### 4.3 Designs for the security review (NOT implemented)
| | A. QR secret + message authentication | B. Pinned TLS via a native WebSocket | C. PAKE on the pairing code |
|---|---|---|---|
| Idea | Desktop shows a QR with a 128-bit one-time secret. Both sides derive a session key (HKDF) and add an HMAC (and optionally AES-GCM) to every signaling message; sequence numbers stop replay; the MAC covers the SDP, so the DTLS fingerprint cannot be swapped | Desktop presents a per-install certificate; the app learns its fingerprint from the QR and pins it in a native (OkHttp) WebSocket, because a WebView cannot pin or accept self-signed WebSockets | SPAKE2-style exchange using the 6-digit code, so sniffing does not allow offline guessing |
| Needs | Protocol additions in shared/signaling/desktop/mobile; WebCrypto (present in Node and WebView) | A desktop certificate (excluded for now) and native code | A PAKE library (dependency) and careful review |
| Pairing UX | scan QR (or type a ~26-character code) | scan QR | type 6 digits |
| Residual risk | QR must be shown only to the person pairing | certificate lifecycle | implementation complexity |

A 6-digit code alone cannot key a MAC safely: a passive sniffer could brute-force it
offline. That is why A needs the high-entropy QR secret. **Recommendation to
discuss: A first, C later.** No protocol change starts before this review.

## 5. Dependencies (exact need, to be approved before any install)
npm (versions and licences to be confirmed and reported before installing; adding
them changes the lockfile, so this needs your approval):

| Package | Why |
|---|---|
| `@capacitor/core`, `@capacitor/android` | the runtime and the Android WebView shell |
| `@capacitor/cli` (dev) | `cap add/sync/open` |

Deliberately **not** added: any foreground-service plugin (third-party licensing and
maintenance unknown; the spike uses a tiny custom plugin instead), Preferences,
keep-awake, barcode, mDNS or camera plugins. Camera permission is handled by the
WebView shell; wake lock is the existing web API plus `FLAG_KEEP_SCREEN_ON` in native code.

Toolchain, **found on this Mac (read-only check):** Android SDK with platforms 35 and
36.1 and build-tools 34/36, `adb`, and a JDK 21 bundled with Android Studio. **Not
present:** Gradle (the project's wrapper downloads it), any connected phone. Possible
extra step: install the SDK platform Capacitor's template targets (reported first).
Network: Maven Central / Google Maven / Gradle distribution downloads at first build.

## 6. Security implications of the spike itself
- Debug-signed APK, never distributed; install by USB only.
- WebView debugging and global cleartext are debug-only conveniences.
- Test on an isolated Wi-Fi (a spare router) with throwaway pairing codes; do not
  use a venue network. Demonstrate the cleartext exposure on purpose (test T14).
- The foreground-service notification and camera use are visible to the phone's owner.
- No secrets in the APK (it contains only our public web bundle).
- Nothing about this changes the shipped PWA, desktop, firewall or certificates.

## 7. Physical test procedure
**Devices (2-3):** at least one Android 10-12 phone and one Android 13-15 phone, from
different makers (e.g. Samsung and another), updated WebView noted. **Desktop:** the
packaged or dev desktop on a laptop, plain HTTP/WS, same isolated Wi-Fi. A second
laptop for the traffic check. Record for each phone: model, Android version, WebView
version (`navigator.userAgent`), battery-saver setting.

**Per-test record:** pass/fail, numbers, observations, screenshots.

| # | Test | How | Pass criterion |
|---|---|---|---|
| T1 | Install, launch, permission | `adb install`, open, accept camera permission | Camera preview shows |
| T2 | Secure context | Inspect: `window.isSecureContext`, `typeof navigator.mediaDevices.getUserMedia` | `true` / `function`, with **no certificate installed** |
| T3 | Address + pairing | Enter desktop address, then the 6-digit code | Desktop shows the camera in slot 1 |
| T4 | Streaming quality | Start, Standard profile, 60 s | Desktop decodes >= 80% of the expected frames (about 24+ fps), resolution near 960x540, no stall indicator |
| T5 | Camera flip | Flip front/back while live | Video continues within 3 s, no renegotiation, no disconnect |
| T6 | Bitrate profiles | Eco, Standard, High from the desktop | Measured bitrate follows the cap within about 25% |
| T7 | Reconnect | Wi-Fi off 10 s then on | Same slot resumes, other cameras unaffected. Also kill and relaunch the app: record the (expected) behaviour |
| T8 | Foreground soak | 30 min, screen kept on | Continuous frames, no session expiry, no thermal shutdown; record battery and temperature |
| T9 | Rotation and screen on | Rotate; leave idle | Stream survives; screen stays on |
| T10 | **Background** | Press Home, 60 s, return | Record whether frames continue (expected: no) and how long recovery takes |
| T11 | **Screen off** | Lock the phone, 60 s | Record frames during and after |
| T12 | **Foreground service** | Start the camera-type service, repeat T10 and T11 | Classify: works / works only with service / does not work |
| T13 | Multi-camera | 3 phones to one desktop for 10 min | All three decode; dropping one does not affect the others |
| T14 | **Security observation** | `tcpdump`/Wireshark on the desktop or a laptop in the path | Document exactly what a LAN observer sees (expected: code, token, SDP in cleartext) |
| T15 | Wrong codes | 9 wrong codes | `rate-limited` appears; recovery after the window |
| T16 | Version matrix | Compare T1-T7 across phones | No device-specific failures, or they are recorded |

Measuring: desktop side via its diagnostics (`window.__iodevDiagnostics`) read through
the Electron remote-debugging port, the same method used by the simulation; phone
side through the on-screen sender stats and `window.__iodevPhoneDiag`.

## 8. Acceptance criteria and decision
- **GO for C1 as a foreground-use Android app** if T1-T7, T8 and T13 pass on every
  test phone and T14 is understood and accepted for the review.
- **Background / screen-off:** report T10-T12 as one of *works*, *only with the
  foreground service* or *does not work*. If not "works", C1 is for foreground use
  only and background streaming requires native capture (option C2).
- **NO-GO / rethink** if: no secure context (T2), signaling blocked by mixed content
  or cleartext policy, frame rate below 80% of the simulation baseline on any phone,
  repeated crashes, or WebView differences make behaviour unpredictable.
- Output: a short report with the matrix above, a recommendation (C1 / C2 / drop),
  and the security-design decision from 4.3.

## 9. Steps, effort, risks
1. Your approval of the dependency list and device availability (nothing is attached now).
2. Scaffold package, config, shims, connect screen (about half a day).
3. Android project, permissions, custom foreground-service plugin (about half a day).
4. Debug build and install; T1-T9 (about a day with devices).
5. Background, multi-phone and traffic tests T10-T16; report (about a day).

Risks: devices not available; OEM battery managers killing the app; Android 13+
notification permission and Android 14 foreground-service-type rules; WebView version
spread; Capacitor's required JDK/SDK versions (to be confirmed); corporate Wi-Fi
client isolation hiding the desktop from phones (use a spare router).
