# Clean Windows test checklist

Items marked (CI) are also exercised automatically on `windows-latest` by
`scripts/smoke-packaged.mjs` (launch, health, packaged assets, signaling, graceful
close, ports freed) for the unpacked app, the extracted ZIP and a silent install.
CI cannot replace the manual checks: it runs as an administrator, has no real
phones, no SmartScreen and no firewall prompt.

Run on a Windows 10/11 PC (or fresh VM) that has **never had Node.js, pnpm, Git or
this project installed**. Tick each line; note the build (file name and SHA-256).

## A. Installer
- [ ] `SHA256SUMS.txt` matches the downloaded installer and ZIP.
- [ ] Double-click the installer: SmartScreen behaviour recorded (unsigned expected).
- [ ] No administrator prompt; install completes; shortcuts appear (desktop, Start Menu).
- [ ] The app launches from the shortcut; the window shows the receiver UI.
- [ ] `node -v` and `pnpm -v` still fail in a terminal (proves nothing external is used).

## B. Bundled services (no terminal)
- [ ] Firewall prompt appears once; allow **Private networks**.
- [ ] From the same PC, `http://localhost:8080/health` answers `{"status":"ok"}`.
- [ ] `http://localhost:8080/` shows the phone app (served from the installed files).
- [ ] The window shows a pairing code and the address for phones (signaling is up).
- [ ] Task Manager shows only the app's own processes (no separate node.exe).
- [ ] Launching the app a second time focuses the first window (no second server).
- [ ] With another program already using port 8787, the app still opens and explains
      the problem in its log (`%TEMP%\iodev-desktop.log`).

## C. Phones (needs the mkcert certificate for now)
- [ ] A phone on the same Wi-Fi opens the address and pairs with the code.
- [ ] One camera streams; Stop then Start works; flipping the camera works.
- [ ] Three cameras, then five: all show live; a sixth is refused politely.
- [ ] Wi-Fi off on one phone for 10 s then on: it resumes its slot, others undisturbed.

## D. Shutdown and restart
- [ ] Closing the window ends the app within a few seconds; no `IODEV NDI Connect.exe`
      left in Task Manager; ports 8080/8787 are free (`netstat -ano | findstr 8787`).
- [ ] Windows sign-out/shutdown with the app open does not hang or show "this app is
      preventing shutdown". (Electron does not emit `before-quit` for an OS shutdown, so
      the process is simply ended; confirm nothing is left in a bad state on next launch.)
- [ ] Closing via Task Manager *End task* (a normal close request) behaves like closing the window.
- [ ] Relaunch works immediately after closing.

## E. ZIP distribution
- [ ] Extract to a folder with spaces (e.g. `C:\Users\Me\NDI Connect`) and run the exe.
- [ ] Sections B and D pass the same way. No files written next to the exe.

## F. Uninstall
- [ ] Uninstall from *Settings → Apps*; program folder and shortcuts are removed.
- [ ] `%APPDATA%\IODEV NDI Connect` still exists (settings kept by design).

## G. Firewall and accounts (see WINDOWS-FIREWALL.md)
Repeat B and C for each case and record the exact prompt wording and outcome.
- [ ] **Administrator account:** prompt appears; *Allow* with Private ticked; a phone connects.
- [ ] **Standard account:** prompt asks for an administrator password. With the password: phone connects.
- [ ] **Standard account, prompt cancelled:** phones cannot connect; confirm what the app shows
      (currently nothing); then fix via an administrator and confirm recovery.
- [ ] **Network set to Public** (Settings, Network): phones blocked with a Private-only rule;
      switching the network to Private fixes it.
- [ ] ZIP run from a second folder prompts again (rule is per executable path).
- [ ] After uninstall, check whether a firewall rule remains (`wf.msc` or `netsh advfirewall
      firewall show rule name=all | findstr /i "IODEV"`).
- [ ] Windows Security (Defender) real-time protection on: no detection or quarantine of the
      installer, the exe or the ZIP contents. Note the SmartScreen reputation message.

## H. Record
Windows version, CPU/RAM, antivirus present (and any detections), firewall prompt
wording, time from double-click to the pairing code, anything surprising.
