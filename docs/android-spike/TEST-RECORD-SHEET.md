# Android spike: physical test record

Copy this file per phone. **Only fill in results from real phones.** Results from the
simulation or from desktop Chromium are *harness checks* and must be labelled as such.

| Field | Value |
|---|---|
| Date / tester | |
| Phone model, manufacturer | |
| Android version, security patch | |
| WebView version (`navigator.userAgent`) | |
| App build (APK sha256, spike commit) | |
| Desktop build and OS | |
| Desktop LAN IP used on the phone (never 127.0.0.1) | |
| Security review outcome recorded? (required) | |
| Isolated network and disposable codes confirmed? | |
| Network (router, band, isolated?) | |
| Battery saver / OEM power manager state | |

Measure the desktop with
`node scripts/android/measure-desktop.mjs --label "<phone> <test>" --seconds <n> --expect-cameras <n> --expected-fps <fps> --out <file>.json`
(the desktop started with `--remote-debugging-port=9333`) and attach the JSON.

| # | Test | Result (pass / fail / n.a.) | Numbers (fps, kbps, seconds, battery %) | Notes / screenshot / JSON file |
|---|---|---|---|---|
| T1 | Install, launch, camera permission | | | |
| T2 | Secure context, `getUserMedia` present, no certificate installed | | | |
| T3 | Desktop address + pairing code, slot shown on desktop | | | |
| T4 | Streaming 60 s, Standard profile | | | |
| T5 | Camera flip while live | | | |
| T6 | Profiles Eco / Standard / High | | | |
| T7 | Reconnect after Wi-Fi off 10 s; app kill and relaunch behaviour | | | |
| T8 | 30 min foreground soak (battery, temperature) | | | |
| T9 | Rotation and screen stays on | | | |
| T10 | Background (Home) 60 s | | | |
| T11 | Screen off 60 s | | | |
| T12 | Foreground service variant of T10/T11 *(only after separate approval)* | | | |
| T13 | Three phones at once, 10 min | | | |
| T14 | Traffic observation: what a LAN observer sees | | | |
| T15 | Nine wrong codes: rate limit and recovery | | | |
| T16 | Cross-phone differences | | | |

**Verdicts:** foreground streaming (go / no-go) ____ ; background / screen-off:
works / only with service / does not work ____ ; security observation accepted for
review? ____ ; recommendation C1 / C2 / drop ____.
