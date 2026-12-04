# Independent security review request: LAN signaling for the Android app

Status: **open. No physical end-to-end phone test may start until this review has an
outcome recorded below.** Nothing described in the design is implemented.

## What to review
`docs/android-spike/SIGNALING-SECURITY-DESIGN.md`: the threat model, today's protocol
gaps over cleartext `ws://`, and three candidate designs (A: QR secret + message
authentication, B: pinned TLS via a native WebSocket, C: PAKE on the 6-digit code).

## Why it blocks physical end-to-end testing
The spike's phone tests run signaling in **cleartext** on the LAN. That is acceptable only
as a measured experiment on an isolated network with disposable credentials, and only
after an independent reviewer has seen what is being exposed and agreed the experiment is
safe to run. It is not an acceptable release design.

## Materials for the reviewer
| Item | Where |
|---|---|
| Threat model, options and open questions | `SIGNALING-SECURITY-DESIGN.md` |
| What the current server and desktop already enforce | `apps/signaling/src/server.ts` and its tests (`desktop-auth`, `multi-camera`, `pairing`) |
| The exact exposure the experiment measures (test T14) | `THREE-PHONE-TEST-PROCEDURE.md`, test T14 |
| How the experiment is contained | `THREE-PHONE-TEST-PROCEDURE.md`, section 2 (preconditions) |
| Spike behaviour of the app (cleartext manifest, LAN-only addresses) | `apps/android-spike/` and `android-overrides/AndroidManifest.edits.md` |

## Questions for the reviewer
1. Is the threat model complete and correctly scoped (section 1 of the design)?
2. Option A, B, C, or something else, and why?
3. In option A: are HKDF-SHA-256 / HMAC-SHA-256 / AES-256-GCM, per-direction keys, `seq`
   replay protection and a 128-bit one-use QR secret sufficient? Is the unauthenticated
   `pair-request` step safe against flooding and resource exhaustion on the relay?
4. Must SDP and ICE be encrypted, or is integrity enough?
5. Is key storage in WebView storage acceptable for a spike, and what is the minimum for a product (Android Keystore)?
6. Is the **cleartext experiment as constrained in the procedure** acceptable to run? What extra controls are required?
7. Anything that should be tested that the design's test plan omits?

## Outcome (to be filled in by the reviewer)
| Field | Value |
|---|---|
| Reviewer (name, role, independence from the authors) | |
| Date | |
| Verdict on running the cleartext experiment | approved / approved with conditions / not approved |
| Conditions | |
| Preferred design | A / B / C / other |
| Required changes to the design | |
| Signature or link to the written review | |

Physical testing gate: the box above must say *approved* or *approved with conditions*, and
`THREE-PHONE-TEST-PROCEDURE.md` section 2 must be fully ticked, before any phone is paired.
