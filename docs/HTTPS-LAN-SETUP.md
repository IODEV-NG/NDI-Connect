# HTTPS on the local network (phone camera access)

Android only lets a web page use the camera on a **secure origin**. Over the LAN
that means `https://`, with a certificate the phone trusts. This guide uses
[mkcert](https://github.com/FiloSottile/mkcert) to make a private certificate
authority for your own computer and phones. **No certificate or key is ever stored
in this repository.**

| Port | What | Used by |
|------|------|---------|
| 8080 | HTTP (static app + `/ice-config`) | localhost development |
| 8443 | **HTTPS** (same content) | phones on the LAN |
| 8787 | WS signaling | desktop app on `localhost` |
| 8788 | **WSS** signaling (same sessions as 8787) | phones on the LAN |

Everything keeps working over plain HTTP/WS on localhost if you never set up a
certificate; HTTPS and WSS simply stay off.

## 1. One-time setup on the desktop computer

1. Install mkcert (not done by this project):
   - macOS: `brew install mkcert`
   - Windows: `choco install mkcert` or `scoop install mkcert`
2. From the repo root run:

   ```bash
   pnpm certs:dev --install
   ```

   - `--install` adds mkcert's CA to **this computer's** trust store (it asks for
     your password). Skip the flag if you only need phones to trust it.
   - Every LAN IPv4 address of this computer is written into the certificate's
     SAN, plus `localhost`, `127.0.0.1` and `::1`.
   - Output goes to `~/.iodev-ndi/certs/lan.pem` and `lan-key.pem`
     (Windows: `C:\Users\<you>\.iodev-ndi\certs`). Override with the
     `TLS_CERT_FILE` / `TLS_KEY_FILE` environment variables.
3. Restart the signaling server and the desktop app. Their logs say
   `HTTPS listening on …:8443` and `Secure signaling (WSS) listening on …:8788`.

**If this computer's IP address changes** (new Wi-Fi, router restart), run
`pnpm certs:dev` again. The desktop app shows a warning in its status bar when the
certificate does not cover the current address.

## 2. Install the CA on each Android phone

The phone must trust the CA that signed the certificate.

1. Find the CA file: run `mkcert -CAROOT` and take `rootCA.pem` from that folder.
2. Move it to the phone (USB cable, Google Drive, email). It is a public file; it
   contains no private key. **Never share `rootCA-key.pem`.**
3. On the phone: **Settings → Security (or Security & privacy) → Encryption &
   credentials → Install a certificate → CA certificate**, accept the warning,
   choose `rootCA.pem`. (Menu names vary a little between Android makers.)
4. Open Chrome and go to `https://<desktop-ip>:8443` (shown in the desktop app's
   "Pair a camera" panel). There must be no certificate warning.

Notes:

- Chrome on Android trusts user-installed CAs. Some other browsers and in-app
  browsers do not; use Chrome.
- Installing a CA makes Android ask you to set a screen lock if there is none.
- To undo: Settings → Security → Encryption & credentials → User credentials →
  remove the mkcert certificate.

## 3. Check it works

- Open `https://<desktop-ip>:8443/health` on the phone: you should see `{"status":"ok",…}`.
- Open the app address from the desktop. The pairing screen must **not** show
  "Camera needs a secure connection".
- If pairing fails with "Cannot reach the desktop", port **8788** is probably
  blocked by the computer's firewall. Allow inbound TCP 8443 and 8788 (and 8787
  if you use plain WS) on the **private** network profile only.

## Development servers

`pnpm dev` starts Vite on 5173. When the certificate exists, Vite serves
`https://<ip>:5173` with it too. The phone then reaches signaling at
`wss://<ip>:8788`.

## What this does not do

- No TURN server. Phones and the desktop must be on the same LAN.
- It does not make the desktop reachable from the internet.
