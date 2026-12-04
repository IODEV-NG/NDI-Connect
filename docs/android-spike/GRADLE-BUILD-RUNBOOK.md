# Gradle debug build runbook (spike)

Status: **not yet run.** The first attempt was blocked because the official Gradle 8.14.3
distribution downloaded at only a few KB/s on the original network (it timed out at 40%).
Do **not** change the wrapper version, the Android Gradle Plugin or any build configuration to
get around this; run the steps below on a faster connection.

Nothing here connects a phone. No Android compatibility is claimed from a build alone.
The independent signaling security review (`SECURITY-REVIEW-REQUEST.md`) remains a
prerequisite for any physical end-to-end test.

## Prerequisites
- A connection that can fetch `https://services.gradle.org/distributions/gradle-8.14.3-all.zip` (about 210 MB) in reasonable time. Quick check: `curl -sL -m 15 -o /dev/null -w "%{speed_download}\n" <that URL>` should report well over 1 MB/s.
- `JAVA_HOME` pointing at a JDK 21 (Android Studio's bundled one on this Mac):
  `export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`
- Android SDK at `~/Library/Android/sdk` (platforms 35 and 36.1 are present; the build targets
  API 36 and Gradle may fetch `platforms;android-36`, which is the one acceptable extra download).
- A leftover partial download exists at `~/.gradle/wrapper/dists/gradle-8.14.3-all/*/gradle-8.14.3-all.zip.part`;
  it is safe to delete if the wrapper does not resume it.

## Steps
```bash
cd apps/android-spike
pnpm spike:web                      # fresh web bundle into dist/
pnpm exec cap sync android          # copy it into the Android project (needs JAVA_HOME)
cd android
./gradlew assembleDebug             # 1+2: downloads Gradle 8.14.3, builds the debug APK
./gradlew lintDebug                 # 4: Android lint -> app/build/reports/lint-results-debug.xml/.html
cd ../../..
node scripts/android/verify-debug-build.mjs   # 3, 5, 6: checks and records the evidence
```
`verify-debug-build.mjs` writes `apps/android-spike/build-evidence/build-evidence.json` and
`.md`, and exits 0 only if every hard check passes.

## What the verification script checks
| Requirement | Check |
|---|---|
| APK exists; path, size, checksums | `app/build/outputs/apk/debug/app-debug.apk`, size, SHA-256 and SHA-1 |
| Merged manifest | read from `app/build/intermediates/merged_manifests/debug/`: `CAMERA` and `INTERNET` present, `usesCleartextTraffic="true"` (spike only), `allowBackup="false"`, no unexpected permissions |
| APK package contents | `classes.dex`, `AndroidManifest.xml`, `resources.arsc`, `assets/public/index.html` and the bundled JS, `assets/capacitor.config.json` with `androidScheme: "http"` and `allowMixedContent: false`, no `lib/` folder, no keys / `.env` / source maps; the bundled `index.html` equals `dist/index.html`; per-file SHA-256 of the web assets |
| Lint | every finding listed with severity, id, message and location; any error/fatal fails the check |

## Report back
APK path, size, SHA-256/SHA-1, the Gradle result, the merged-manifest permissions and flags,
the APK entry list summary, and **all** lint findings (also warnings). Then stop for review.
