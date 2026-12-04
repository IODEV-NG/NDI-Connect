# Multi-camera sessions (up to five by default)

One desktop session holds several phone cameras. Each camera has its own peer id,
slot (CAM 1–5), `RTCPeerConnection`, media stream, stats and reconnect handling.

## Configuration

| Setting | Where | Default |
|---------|-------|---------|
| `MAX_CAMERAS` | signaling server and desktop app environment | `5` (1–16) |
| `IODEV_HW_ACCEL=1` | desktop app environment: opt in to GPU video decode | off (software) |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | HTTPS/WSS certificate paths | `~/.iodev-ndi/certs/` |
| `PORT`, `HTTPS_PORT`, `WSS_PORT` | desktop HTTP (8080), HTTPS (8443), signaling WSS (8788) | see above |
| `DESKTOP_SECRET` / `DESKTOP_SECRET_FILE` | desktop registration credential (see below) | random, `~/.iodev-ndi/desktop-secret` |
| `DIAG_LOG` | desktop diagnostic log file (best effort, redacted) | `<OS temp dir>/iodev-desktop.log` |

### Desktop registration credential

Only the desktop app may register a desktop session. The signaling server and
the desktop app both resolve the same random secret (created on first use with
mode 0600 in `~/.iodev-ndi/desktop-secret`, outside the repo, or taken from
`DESKTOP_SECRET`, 24+ characters). `register-desktop` without the right
`registrationKey` is rejected (close code 4003), cannot replace a live desktop,
and is rate limited. There is no built-in default. Run the server and the desktop
as the same OS user, or point both at one file with `DESKTOP_SECRET_FILE`.

### Start commands

```bash
pnpm --filter @iodev/signaling dev                        # development (tsx)
pnpm --filter @iodev/signaling build && pnpm --filter @iodev/signaling start   # production (dist/)
pnpm --filter @iodev/signaling verify:start               # builds, then smoke-tests both modes
```

The hardware-acceleration default must stay off until it has been benchmarked on
the production Windows computer.

## Protocol summary (additive; single-camera still works)

- `pair` takes a one-use `pairingCode`, **or** `{sessionId, resumeToken}` to rejoin.
- Every successful pairing rotates the desktop's code. A full session answers
  `capacity-full`. Repeated wrong codes answer `rate-limited` (8 failures/minute/address).
- `paired` carries `slot`, `cameraCount`, `maxCameras` and (to the phone only) a
  `resumeToken`: 32 random bytes, stored server-side only as a SHA-256 hash, bound
  to the session and peer, rotated on every resume, never logged.
- A dropped camera's slot is reserved 30 s (`peer-left` with `reserved: true`);
  the camera can resume into the same slot with no duplicate.
- `disconnect-peer` removes exactly one camera. A phone can never end the session.
- The server pings every socket every 15 s. Sessions expire only after 30 minutes
  with **no proof of life** (messages or pongs), so a healthy live stream never
  expires.
- `camera-stop` (phone → server) means the operator tapped Stop: the desktop gets
  `camera-stopped {peerId, slot}`, releases only that camera's video connection
  and shows "Camera stopped". The camera stays paired in its slot; Start sends a
  new offer. This is distinct from a dropped phone (`peer-left`, "Reconnecting")
  and from a stall (frames stop while still transmitting, "No video frames").
- `quality-request {to, profile}` lets the desktop ask one camera to change
  profile (`eco` 640×360@24/600 kbps, `standard` 960×540@30/1.2 Mbps default,
  `high` 1280×720@30/2.5 Mbps).

## Tests

```bash
pnpm --filter @iodev/signaling test        # server, multi-camera, TLS
pnpm --filter @iodev/desktop test:unit     # desktop model, registry, UI states
pnpm --filter @iodev/mobile  test:unit     # phone link, screens, stats
```

`pnpm --filter @iodev/desktop test` (the older script) was already failing before
this work: `src/test/stats.test.ts` is a leftover that imports a module that does
not exist. It was left untouched.
