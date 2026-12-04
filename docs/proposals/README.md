# Phone access proposals (certificates and Android)

Status: **proposals only, nothing implemented.** Decision pending. The current
development path (mkcert) stays for development and packaging tests.

The underlying problem: Chrome on Android (and Safari on iPhone) only allows the
camera, service workers and PWA install on a **secure origin**. A phone opening
`http://192.168.x.x` gets none of them.

| | A. Local CA in the app (deferred) | B. Managed domain + trusted certificate | C. Native Android app |
|---|---|---|---|
| Phone setup | Install our CA once per phone (manual, OEM-specific) | **None** | Install APK once (sideload or Play) |
| Works offline (LAN, no internet) | Yes | **No**: needs internet for issuance, renewal (~every 60 days) and for each phone's DNS lookup | **Yes** |
| iPhone support | Possible (profile install) | **Yes** (nothing to install) | **No** (Android only; iPhone would still need A or B) |
| Camera while screen locked / app in background | No (browser limits) | No | **C2 (native capture) yes; C1 (WebView) probably no**, to be proven by a spike |
| PWA install and stable address | Breaks if PC's IP changes | **Stable hostname** (DNS updated on IP change) | Not applicable |
| Security posture | Private CA on phones is a high-trust object (mitigate with name constraints) | Public CA trust; per-install key stays on the PC; reveals private IP in public DNS and hostname in CT logs | No browser-trust problem; app pins the desktop |
| Our infrastructure | None | **A backend we operate** (DNS API, auth, abuse limits) | None (GitHub releases / Play) |
| Ongoing cost (estimates, verify) | ~0 | domain ~$10-15/yr, DNS free-$, small hosting/serverless $0-20/mo, on-call | Play account $25 once (optional), signing-key custody |
| Engineering effort | Low-medium | Medium-high (ACME client, broker service, renewal, fallbacks) | Medium (Capacitor wrapper) to high (fully native) |
| New dependencies | an X.509 library | an ACME client library | Android toolchain; Capacitor or Kotlin + WebRTC SDK |

**Suggested direction (for discussion, not a decision):** C-lite (Capacitor wrapper
of the existing React app) for Android because it works offline with no certificate
(background streaming is NOT expected from a WebView; see the review section in
the Android proposal); B as an opt-in for iPhone and PWA users who have internet;
A only if neither is acceptable. See the two detailed proposals in this folder.
