# NDI Connect for Windows: installing and building

## What an ordinary user does

1. Download **`NDI-Connect-Setup-<version>-x64.exe`** (installer) or
   **`NDI-Connect-<version>-win-x64.zip`** (no installation) from the release page.
2. **Installer:** double-click it, choose the folder (or keep the default), click
   *Install*, then *Finish*. A Start Menu and desktop shortcut are created. It
   installs for the current user only, so no administrator password is needed.
   **ZIP:** extract the whole folder anywhere (not from inside the archive) and run
   `IODEV NDI Connect.exe`.
3. Windows may show a **SmartScreen** warning while the installer is unsigned
   (*More info → Run anyway*). This goes away once the installer is code-signed.
4. On first launch Windows Defender Firewall asks (details and the standard-user case:
   `docs/WINDOWS-FIREWALL.md`) whether to allow the app on
   networks. Tick **Private networks** and click *Allow access*. Phones cannot
   connect until this is allowed (standard users may be asked for an administrator
   password).
5. The app opens by itself, starts its own signaling server and phone web server,
   and shows the address and pairing code for phones. **Nothing else needs to be
   installed or started: no Node.js, pnpm, Git or terminal.**

Uninstalling removes the program but keeps logs and settings (they live in
`%APPDATA%\IODEV NDI Connect`).

## What is inside the package

| Part | Where |
|------|-------|
| Electron desktop receiver (includes its own Node.js) | `IODEV NDI Connect.exe`, `resources\app.asar` |
| Signaling server (WebSocket 8787, secure 8788) | bundled in the app; starts automatically |
| Phone web server (HTTP 8080, HTTPS 8443) | bundled in the app; starts automatically |
| Mobile web app / PWA files | `resources\mobile\` (plain files, served to phones) |
| Desktop credential | generated in memory on each launch; never stored or shown |

## Known limits of this phase

- **HTTPS for phones is still the developer path (mkcert).** Without a trusted
  certificate the app runs over plain HTTP on the PC only; phones cannot use the
  camera over the LAN. The final certificate approach is undecided (see
  `docs/proposals/`).
- The installer is **unsigned** and there is **no auto-update** yet.
- Hardware video acceleration stays off by default (`IODEV_HW_ACCEL=1` opts in).

## Building (developers / CI)

Requires Node.js 22 and pnpm (version from `package.json`), on a Windows machine for
the real installer:

```bash
pnpm install --frozen-lockfile
pnpm package:win          # builds the mobile app and desktop, then NSIS installer + ZIP
node scripts/verify-package.mjs --resources apps/desktop/release/win-unpacked/resources --zip apps/desktop/release/NDI-Connect-0.1.0-win-x64.zip
```

Then smoke-test the result (launches the real app, checks the packaged files, the bundled
servers and a graceful close):

```bash
node scripts/smoke-packaged.mjs --exe "apps/desktop/release/win-unpacked/IODEV NDI Connect.exe"
```

Output is in `apps/desktop/release/`. CI (`.github/workflows/ci.yml`) does the same on
`windows-latest` and uploads the installer, ZIP and SHA-256 checksums as an artifact.

Building the Windows installer on macOS/Linux needs Wine (to stamp the icon into the
executable) and is not supported; use the Windows runner.
