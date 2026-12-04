# Android spike (Capacitor proof of concept)

**Isolated and temporary.** Not part of the product, CI, the PWA, or the recursive
`pnpm -r build/typecheck` (its scripts are prefixed `spike:`). Docs: `docs/android-spike/`
(plan, dependency report, security design and review request, three-phone procedure,
record sheet).

## State
- Dependencies: exactly `@capacitor/core`, `@capacitor/android`, `@capacitor/cli`, all `8.6.2`.
- The Android project in `android/` is generated (`cap add android`) with these manual edits to
  `android/app/src/main/AndroidManifest.xml` (see `android-overrides/AndroidManifest.edits.md`):
  `usesCleartextTraffic="true"` (**spike only**), `allowBackup="false"`, `CAMERA` permission,
  optional camera `uses-feature`. No other plugin, service or dependency.
- `apps/mobile` is **not modified**: the web build reuses its source and swaps one module
  (`lib/signaling-url`) for `src/native/signaling-url.ts`.
- **Not tested on any phone.** No device compatibility is claimed.
- `package.json.proposed` is the superseded draft of `package.json`; it can be removed.

## The desktop address (important)
`127.0.0.1` and `localhost` mean **the device itself**. On a phone that is the phone, not the
desktop, so the Android build **refuses them** and never falls back to them. A physical phone
must use the Windows PC's real private LAN IP (for example `192.168.1.50`), shown in the
desktop app. Loopback is accepted only when the connect screen runs in a desktop browser, for
desktop-local testing. Public IPs are refused (cleartext is for a controlled test network only).

## Commands
```bash
pnpm --filter @iodev/android-spike spike:web      # build the web bundle into dist/
pnpm --filter @iodev/android-spike spike:test     # unit tests for the address rules and the shim
pnpm --filter @iodev/android-spike spike:sync     # web build, then `cap sync android`
# Android build (command line needs the JDK that ships with Android Studio):
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
cd android && ./gradlew assembleDebug
```
