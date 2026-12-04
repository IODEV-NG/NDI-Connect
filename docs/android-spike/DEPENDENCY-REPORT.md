# Capacitor dependency compatibility report

Status: **research only. Nothing was installed, and the repository lockfile and every
`package.json` in use are unchanged.** Evidence comes from the npm registry, the three
published tarballs (downloaded to a scratch folder and inspected), and a lockfile
simulation run in a scratch copy of the workspace manifests.

## 1. Exact versions (all current "latest")
| Package | Version | Licence | Role |
|---|---|---|---|
| `@capacitor/core` | **8.6.2** | MIT | web-side bridge (only dependency: `tslib`) |
| `@capacitor/android` | **8.6.2** | MIT | native Android library; peer `@capacitor/core ^8.6.0` |
| `@capacitor/cli` (dev) | **8.6.2** | MIT | `cap add / sync / open`; **engines: node >= 22** |

Pin exactly (`"8.6.2"`, no caret) for the spike so the lockfile and the native template stay in step.

## 2. Compatibility with our environment
| Item | Requirement (evidence) | Our setup | Verdict |
|---|---|---|---|
| Node.js | CLI `engines.node >= 22` (registry) | `.node-version` = 22; local Node 26 | OK. Note the root `engines` still says `>=20`, which the spike would exceed: harmless but should be tightened if the spike is kept |
| pnpm | none | pnpm 11.15 | OK |
| JDK | Android library compiles with Java 21 (`capacitor/build.gradle`) | Android Studio's bundled JDK 21.0.10 found at `/Applications/Android Studio.app/Contents/jbr/...`; **no system `java`** | OK, but `JAVA_HOME` must point at that JBR for command-line builds |
| Gradle | template wrapper pins **8.14.3** | none installed; the wrapper downloads it from `services.gradle.org` | OK (network) |
| Android Gradle Plugin | template uses **8.13.0** | needs build-tools 36 | build-tools **36.0.0** present |
| `compileSdk` / `targetSdk` | template: **36 / 36**; `minSdk` **24** (Android 7.0) | SDK has `platforms/android-35` and `android-36.1` | **Possible gap:** exact `android-36` may be missing. Gradle can fetch it automatically (licences folder is present) or `sdkmanager "platforms;android-36"` is needed. I will report before running either |
| Network | Maven Central, Google Maven, Gradle distribution | available | OK |
| Devices | USB debugging | **none connected** | blocker for physical tests (not for building) |
| Emulator | SDK has `emulator` and system images | not used yet | possible for smoke checks; **never counts as physical validation** |

## 3. Expected lockfile changes (simulated, scratch copy only)
Adding `apps/android-spike/package.json` with the three packages above to the current
workspace and running `pnpm install --lockfile-only`:
- **+417 lines, 0 lines removed.**
- **45 new package entries** (3 Capacitor + 42 transitive); **no existing package changes
  version** (so the accepted `semver` 7.8.6 stays as is).
- A new importer entry `apps/android-spike` listing the three packages.
- Transitive set, from `@capacitor/cli`: `@ionic/utils-*`, `@ionic/cli-framework-output`,
  `native-run`, `commander`, `prompts`, `open`, `xml2js`, `xcode`, `simple-plist`,
  `bplist-*`, `yauzl` and small helpers. (Several, such as `xcode` and `simple-plist`, serve iOS tooling we will not use.)
- **Licences of the 45:** 38 MIT, 3 ISC, 2 Apache-2.0, 2 Unlicense (`big-integer`,
  `stream-buffers`: public-domain dedication). Nothing copyleft.
- **Install scripts:** none of the new packages has `requiresBuild`, so no lifecycle
  script would run, and `allowBuilds` does not need changing.
- Frozen installs keep working afterwards because the lockfile would be committed with the
  manifest. Until then the manifest stays as `package.json.proposed` (not active), so
  today's `pnpm install --frozen-lockfile` is unaffected.

Native (non-npm) dependencies pulled by Gradle at build time: AndroidX libraries (appcompat,
core, webkit, activity, fragment, coordinatorlayout, core-splashscreen; Apache-2.0), the
Google Services Gradle plugin referenced by the template (Apache-2.0, unused without a
`google-services.json`), and the Android build tools. They are not in the lockfile.

## 4. Behaviour verified in the published code (not on a device)
| Claim | Evidence in 8.6.2 | Device-verified? |
|---|---|---|
| `server.androidScheme: "http"` is accepted | `CapConfig.validateScheme` rejects only `file, ftp, ftps, ws, wss, about, blob, data`; default is `https` | No |
| Camera permission request from the page is forwarded | `BridgeWebChromeClient.onPermissionRequest` maps `VIDEO_CAPTURE` to the runtime `CAMERA` permission | No |
| Mixed content stays blocked unless asked | `Bridge` sets `MIXED_CONTENT_ALWAYS_ALLOW` only when `allowMixedContent` is true (default false) | No |
| WebView debugging is opt-in | `WebView.setWebContentsDebuggingEnabled(config...)` | No |
| **Template does not declare CAMERA** and only has `INTERNET` | `app/src/main/AndroidManifest.xml` in the CLI's template | n/a |
| **`server.cleartext` will not give us cleartext** | the CLI only reads it inside the Cordova-plugin manifest writer; the plain template has no `usesCleartextTraffic` | No |

**Consequence (plan correction):** cleartext and the CAMERA permission must be added to the
generated `AndroidManifest.xml` by hand (see `android-overrides/AndroidManifest.edits.md`);
`capacitor.config.ts` alone is not enough.

## 5. What was verified without Capacitor (desktop Chromium, not Android)
Built the spike's web bundle with the existing mobile tooling and served it from
`http://localhost`: the page is a secure context, `getUserMedia` exists, no service worker
registers, the connect screen refuses a public IP, accepts the desktop's address after a
cross-origin `/ice-config` probe (CORS works), shows the unchanged pairing screen, and a
WebSocket from the `localhost` origin reaches the desktop's `ws://…:8787` with no
mixed-content block. This shows the **web architecture** works in Chromium. It does **not**
show that Capacitor's own local server, Android System WebView, or any phone behaves the same.

## 6. Decision requested
Approve installing exactly `@capacitor/core@8.6.2`, `@capacitor/android@8.6.2` and
`@capacitor/cli@8.6.2` into a new `apps/android-spike` workspace package (the lockfile
change above), then, separately, which of these needs approval at that time: the
`platforms;android-36` SDK package if Gradle cannot fetch it. No other package is needed.
