# Three-phone test procedure and evidence collection

Status: **procedure only. Physical testing has NOT happened.** No phone has been
connected, no APK has been installed on a phone, and no result in this repository comes
from a physical device. Do not describe Android compatibility until the tests below have run
on real phones and the record sheets are filled in.

## 1. Equipment and roles
- **Three Android phones**, ideally different manufacturers and Android versions (for example one
  Android 10-12, one 13-15; Samsung plus another maker). USB cable and a laptop with Android
  platform-tools (`adb`).
- **The desktop under test:** the Windows PC (or the dev desktop) running the NDI Connect app.
- **An isolated test network:** a spare Wi-Fi router with **no internet uplink and no other
  clients**, with AP/client isolation **off** so the phones can reach the PC.
- A second laptop for the traffic observation (T14) and, optionally, a notes taker.
- Roles: operator (phones), desktop operator, recorder (fills the sheets and collects files).

## 2. Preconditions (all must be ticked before any phone is paired)
- [ ] The independent security review (`SECURITY-REVIEW-REQUEST.md`) records *approved* or
      *approved with conditions*; conditions are listed here: ____________
- [ ] The test network is isolated as described above. No venue, office, home or public Wi-Fi.
- [ ] Pairing codes are **disposable**: only codes generated for this test on this desktop; the
      desktop is started fresh for the session; it is not a production desktop.
- [ ] The desktop shows its **actual private LAN IP** (for example `192.168.1.50`). Write it
      down: ____________.
- [ ] **127.0.0.1 / localhost are NOT used on phones.** On a phone they mean the phone itself.
      The Android build refuses them and tells the user so; 127.0.0.1 is for desktop-local
      testing in a desktop browser only.
- [ ] Windows firewall status recorded (allowed Private network? see the firewall validation).
      If phones cannot reach the PC, record that as a finding; do **not** change firewall settings.
- [ ] The spike APK is the debug build, installed by USB only, never shared.
- [ ] Phones: screen lock set, battery above 50%, battery saver off (record any OEM power manager).

## 3. Building and installing (once approved to test)
```bash
# from the repository root, with JAVA_HOME pointing at Android Studio's bundled JDK
pnpm --filter @iodev/android-spike spike:sync        # builds the web bundle and syncs it into android/
cd apps/android-spike/android && ./gradlew assembleDebug
adb devices                                           # each phone must show as "device"
adb -s <serial> install -r app/build/outputs/apk/debug/app-debug.apk
```
Record the APK's SHA-256 (`shasum -a 256 app-debug.apk`) in every sheet.

## 4. Desktop side
Start the desktop with a debugging port so the harness can read its diagnostics:
```text
"IODEV NDI Connect.exe" --remote-debugging-port=9333
```
The desktop's pairing screen shows the LAN address and a fresh 6-digit code per camera. In
the phone app, enter the **LAN IP** (not 127.0.0.1) on the connect screen, then the code.

## 5. Per-phone test sequence
Use `TEST-RECORD-SHEET.md` (one copy per phone) and the tests T1-T16 in the plan. For each test:
1. Run the desktop measurement for the window the test needs:
   `node scripts/android/measure-desktop.mjs --label "<phone> <test>" --seconds 60 --expect-cameras 1 --expected-fps 30 --out evidence/<date>/<phone>/<test>.json`
2. Take a screenshot of the desktop tile and of the phone.
3. Note anything unexpected immediately.

Order: T1-T5 and T15 on every phone one at a time; T6-T9 on every phone; T13 (all three at
once, 10 min) after the singles pass; T10-T11 (background, screen off) on every phone; T14
once, with the second laptop. **T12 (foreground service) is not run: it needs separate approval.**

## 6. Evidence collection
Create `evidence/<date>/` (this folder is local and must not contain real credentials). For each phone:
```text
evidence/<date>/<phone-name>/
  device-info.json, device-info.md     node scripts/android/device-info.mjs --serial <id> --out <folder> --apk <apk> --logcat
  T4-measure.json ... T13-measure.json  from measure-desktop.mjs
  screenshots/                          desktop tile + phone for each test
  notes.md                              recorder's observations
  TEST-RECORD-SHEET.md                  completed copy
evidence/<date>/T14-capture/            capture file from the second laptop and a short written reading of it
```
Collect the phone's app log (`device-info.mjs --logcat`) **after each failing test**: it captures only the
spike app's own process, not other apps. When the session ends fingerprint everything so it
cannot be edited later:
```bash
node scripts/android/make-manifest.mjs evidence/<date>          # writes MANIFEST.sha256.json
node scripts/android/make-manifest.mjs evidence/<date> --verify # later: detects any change
```

## 7. T14: what a LAN observer can see (cleartext experiment)
On the isolated network only. From the second laptop, or on the desktop PC itself, capture traffic to
the signaling port while a phone pairs:
```bash
sudo tcpdump -i <interface> -w T14.pcap host <phone-ip> and port 8787
```
(Wireshark on Windows works equally.) Read the capture and **write down, in words**, which of these
are visible: the pairing code, the resume token, SDP content (fingerprint, LAN IPs). Do not paste real
credentials into notes; they are disposable, but the habit matters. Delete the pcap after the review
if policy requires.

## 8. Acceptance criteria (summary; full rules in the plan)
- **Foreground go:** T1-T7, T8 and T13 pass on all three phones. A "pass" needs a measured desktop result (JSON), not a visual impression.
- **Background and screen-off:** reported honestly as works / does not work for each phone; "does not work" is an acceptable, useful result.
- **Security:** T14 observation documented and handed to the reviewer.
- **Anything not run is marked NOT RUN**, never inferred from another phone or from the simulation.

## 9. Things that must not be claimed
Compatibility with any Android version, manufacturer or WebView, background streaming, or
performance, until the relevant tests ran on real phones. Simulated phones and desktop Chromium
results are labelled harness checks only.
