# LAN signaling security design (for review)

Status: **design for review only. Nothing here is implemented**: no QR, HMAC, PAKE,
pinned TLS or protocol change exists in any app. The Capacitor spike runs on today's
protocol, on a controlled test network, purely to measure the exposure described below.
Cleartext signaling is **not** an acceptable release design.

## 1. What we are protecting
| Asset | Why it matters |
|---|---|
| Pairing code and resume token | Anyone holding one can join a session as a camera |
| Signaling content (SDP, ICE) | Contains the DTLS fingerprint (authenticity of the media path) and LAN IP addresses |
| The camera feed | Media is DTLS-SRTP encrypted, but only as trustworthy as the fingerprint exchanged over signaling |
| Desktop control | Quality requests, disconnects |

**Attackers considered:** (1) passive observer on the same Wi-Fi; (2) active
man-in-the-middle on the LAN (ARP spoofing, rogue access point, hostile router);
(3) a hostile device that can reach the ports and guess or replay; (4) someone who
photographs or shoulder-surfs a pairing screen; (5) a lost or stolen phone.
**Out of scope:** a fully compromised desktop or phone OS, and Internet attackers (no
ports are exposed beyond the LAN).

## 2. What exists today (verified in code and tests)
| Property | Today |
|---|---|
| Desktop registration | Authenticated with a random secret (in memory when embedded); LAN clients cannot replace the desktop |
| Camera pairing | One-use 6-digit code, 5-minute expiry, 8 failures/minute/address, rotates after each use |
| Reconnect | 32-byte resume token, server stores only its hash, bound to session and peer, rotated per resume |
| Message identity | Server derives `from` from the authenticated socket; payload cannot spoof it |
| Transport | **Plain `ws://` on 8787** (plain 8080) unless a TLS certificate is configured |

**Gaps over plain `ws://` (the thing the spike measures):**
- A passive observer reads the code (and so can pair first), the resume token (and so can
  take over a slot) and all SDP.
- An active MITM can edit an SDP so the media goes through them: DTLS protects the media
  only if the fingerprint it was told about is genuine, and signaling is what told it.
- The 6-digit code alone can never key a cryptographic check: a recorded handshake could
  be brute-forced offline in seconds.

## 3. Requirements
R1 authenticity and integrity of every signaling message, including SDP; R2 no
certificate or CA installed on phones; R3 works with no internet; R4 pairing takes
seconds for a non-technical user; R5 mutual authentication (the phone must also know it
is talking to *its* desktop); R6 secure reconnect; R7 confidentiality of SDP/ICE is
desirable; R8 the relay (signaling server) is not trusted with content; R9 staged rollout
without breaking the current PWA path.

## 4. Option A (recommended for discussion): high-entropy pairing secret + message authentication
**Pairing secret.** When the operator clicks "Add camera", the desktop creates a random
128-bit `ps` and shows it as a **QR code** and as a manual ~26-character code (Base32
with a check digit). It expires in 5 minutes and is consumed by the first successful
pairing. The QR also carries the desktop's address and port, which doubles as discovery.

**Key derivation (HKDF-SHA-256).** From `ps`, a desktop nonce `nd` and a phone nonce
`np`: `K_c2d` (phone→desktop MAC key), `K_d2c` (desktop→phone MAC key) and optional
`K_enc` (AES-256-GCM). Different keys per direction prevent reflection.

**Handshake (relayed by the untrusted server):**
1. Phone → desktop: `pair-request {peerId, np, mac}` where `mac = HMAC(HKDF(ps,"hello"), np‖peerId)`.
2. Desktop verifies the MAC (proves the phone saw the QR), then replies
   `pair-accept {nd, mac}` with `mac = HMAC(K_d2c, "accept"‖np‖nd‖peerId)`.
3. Phone verifies it, which proves the desktop knows `ps` (mutual authentication, R5).
4. Only then does the server bind the socket to the slot (a small change to today's
   server flow: it forwards the request and waits for the desktop's accept, with a short
   timeout and a per-address cap on pending requests).

**Every later message** carries `seq` (strictly increasing per direction) and
`mac = HMAC(K_dir, seq ‖ type ‖ canonical-payload)`. The MAC covers the SDP, so a swapped
DTLS fingerprint or edited ICE candidate is rejected. With `K_enc`, SDP and ICE are also
encrypted so LAN addresses are not exposed (R7). The server relays blindly and can drop
or delay messages but cannot forge or alter them.

**Reconnect.** The existing resume token still authenticates the socket to the server.
Keys are ratcheted on each resume (`K_{n+1} = HKDF(K_n, counter)`), so a stolen old key
does not unlock new sessions. If the desktop restarts, keys are lost and the phone
re-pairs (same as sessions today).

**Crypto and platform.** HMAC-SHA-256, HKDF-SHA-256, AES-256-GCM through WebCrypto in
the phone's WebView (needs a secure context, which both `http://localhost` in Capacitor
and the HTTPS PWA provide) and Node `crypto` on the desktop. No new libraries.

**Where phone keys live.** WebView storage for the spike-level app (readable by the app
only); the Android Keystore would be the hardening step for a production app.

**Residual risks.** The QR must only be shown to the person pairing (shoulder-surfing a
live QR within its 5 minutes). A phone that is lost holds live keys until the operator
removes the camera. A hostile LAN device can still connect and send garbage; it cannot
authenticate. Denial of service by flooding is limited by per-address caps but not
eliminated.

**Cost.** Protocol additions in `shared`, `signaling`, `desktop` and the phone app; a
QR renderer on the desktop and a scanner on the phone (new dependencies; manual code as
fallback); a version field so v1 (today) and v2 coexist during rollout, with a desktop
setting to *require* v2.

## 5. Option B: pinned TLS through a native WebSocket
A per-install desktop certificate whose fingerprint the phone learns from the QR; a native
(OkHttp) WebSocket pins it, because a WebView cannot pin or accept a self-signed
WebSocket. Gives confidentiality *and* authenticity with a conventional mechanism and no
signaling-protocol change. **Costs:** a desktop certificate (certificate changes are
excluded for now), native Android code outside the web app, and it does not help the PWA.

## 6. Option C: PAKE on the 6-digit code
A password-authenticated key exchange (SPAKE2-style) makes the short code safe against
sniffing and offline guessing, with no QR. **Costs:** a vetted PAKE library
(dependency) or hand-rolled crypto (not acceptable), subtle protocol review, and the
same per-message authentication layer as A still has to be built after the key exchange.
Best user experience; highest design risk.

## 7. Comparison
| | A. QR secret + MACs | B. Pinned TLS | C. PAKE |
|---|---|---|---|
| Stops passive sniffing | yes | yes | yes |
| Stops active MITM | yes | yes | yes |
| Confidentiality of SDP/IP | with `K_enc` | yes | with added encryption |
| Needs certificate | no | yes | no |
| New dependencies | QR render + scan | none (native code) | PAKE library |
| Works for PWA and Android | yes | Android only | yes |
| Pairing UX | scan QR / type 26 chars | scan QR | type 6 digits |
| Design risk | medium | low-medium | high |

**Recommendation to discuss:** A first (same mechanism for PWA and Android, no
certificates, mutual authentication), keep C as a later UX upgrade, and treat B as the
fallback if certificate work happens anyway.

## 8. Test plan for whichever option is chosen
Known-answer vectors for HKDF/HMAC/GCM; tamper tests (flip one bit of an SDP, swap the
fingerprint: the receiver must refuse); replay and reorder tests (`seq`); a hostile-relay
test harness that rewrites messages; wrong-secret and expired-secret tests; rate-limit and
pending-request cap tests; Node-to-WebCrypto interoperability; resume after Wi-Fi loss;
fuzzing the message parser; the existing five-camera simulation must still pass; on devices,
repeat the spike's T14 capture and confirm nothing usable is visible.

## 9. Decisions needed from the review
1. Option A, B, C, or a different approach?
2. Is the QR acceptable as the primary pairing method, with a typed fallback code?
3. Must SDP/ICE be encrypted (R7), or is authenticity enough?
4. Do we keep supporting plain v1 pairing at all, and for how long?
5. Should the PWA adopt the same scheme in the same release?
6. Who is the reviewer for the cryptographic design before any implementation starts?

## 10. Review gate and interim rules
This design is submitted for independent review (`SECURITY-REVIEW-REQUEST.md`). **Physical
end-to-end phone testing waits for that review's outcome.**

Interim rules until a design is approved
The spike uses today's protocol on a **spare, isolated Wi-Fi**; pairing codes used are
throwaway; no real production session, venue network or public network is used; the spike
APK is never distributed.
