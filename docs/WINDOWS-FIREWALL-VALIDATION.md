# Windows firewall validation procedure

Status: **procedure for review. No firewall behaviour is implemented.** Purpose: observe
what Windows really does with the current (unmodified) app, before any installer
design. See `WINDOWS-FIREWALL.md` for the analysis this tests.

## 0. Rules for this phase
- The product is **not** changed. Only the unmodified installer/ZIP from CI is used.
- Use dedicated **test machines or snapshot-able VMs**. Some steps change firewall
  logging; revert them afterwards. Never run these steps on a production PC.
- Nothing here creates a rule by hand except where marked "baseline comparison".

## 1. Machines and accounts
| Machine | Needed |
|---|---|
| Windows 10 22H2, clean | one administrator account and one **standard** account (no admin rights) |
| Windows 11 (current release), clean | same |
| Second device on the same Wi-Fi/Ethernet | a laptop or phone to test reachability |
| Optional: a PC joined to a domain / managed by IT | to learn how managed policy changes the result |

Each machine: Defender Firewall **on**, a third-party firewall/AV noted if present, a
network that can be switched between Private and Public. Record Windows build number.

## 2. Artifacts
The unsigned installer and ZIP from the CI artifact `windows-distribution`, plus
`SHA256SUMS.txt` (verify the hashes first).

## 2b. Tools (read-only; written, with the status of each)
| Tool | Runs on | What it does | Tested |
|---|---|---|---|
| `scripts/windows/firewall-snapshot.ps1 -Label X -OutDir D` | the Windows machine under test | Writes a JSON snapshot: inbound rules (program, protocol, ports, profiles), firewall profile settings, network categories, listeners on 8080/8443/8787/8788, user and elevation. **Changes nothing.** | **Not run anywhere yet** (no Windows or PowerShell available while writing it); first real run is part of this validation |
| `node scripts/windows/firewall-compare.mjs before.json after.json` | any machine with Node 22 | Lists rules added/removed/changed, separating NDI Connect's own rules from all others; fails if any other rule or profile setting changed | Yes: unit-tested on synthetic snapshots |
| `node scripts/windows/reach-check.mjs <pc-ip>` | the second device (any laptop with Node 22) | Reports open / refused / timeout per port and fetches `/health` and `/ice-config` | Yes: unit-tested against local ports |

Use them for every scenario: snapshot **before**, act, snapshot **after**, compare, and
run `reach-check` from the second device. If the `.ps1` script fails on the first real
run, fix the script first and record that; do not hand-write results.

## 3. Read-only inspection commands (PowerShell)
```powershell
# network category of the active connection
Get-NetConnectionProfile | Format-Table Name,InterfaceAlias,NetworkCategory
# every firewall rule that mentions the app, with program path
Get-NetFirewallRule -DisplayName "*IODEV*" | Format-Table DisplayName,Enabled,Direction,Action,Profile,Group
Get-NetFirewallApplicationFilter | Where-Object Program -like "*IODEV NDI Connect*" |
  ForEach-Object { $_.InstanceID } | ForEach-Object { Get-NetFirewallRule -Name $_ } |
  Format-List DisplayName,Direction,Action,Profile,Enabled
# ports and protocols of those rules
Get-NetFirewallRule -DisplayName "*IODEV*" | Get-NetFirewallPortFilter
# listening sockets of the app
Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 8080,8443,8787,8788
# plain-text snapshot of all rules, for before/after diffs
netsh advfirewall firewall show rule name=all > "$env:TEMP\fw-before.txt"
```
Take a snapshot **before** each scenario and **after**, then diff (`fc.exe` or
`Compare-Object`), so any rule Windows or the app created is proven, and unrelated
rules are proven untouched.

## 4. Reachability test (from the second device)
Replace `<pc-ip>` with the PC's LAN address (shown in the app).
```text
curl.exe -m 5 http://<pc-ip>:8080/health          # HTTP server
Test-NetConnection <pc-ip> -Port 8787              # plain signaling
Test-NetConnection <pc-ip> -Port 8443              # HTTPS (only if a certificate exists)
Test-NetConnection <pc-ip> -Port 8788              # secure signaling (same)
```
Also open `http://<pc-ip>:8080/` in a phone browser. Record **timeout** vs
**refused** vs **connected** for each port. (A closed port answers "refused" quickly;
a firewall drop shows a timeout.)

Optional, test machines only: to see drops, enable dropped-packet logging, then
revert.
```powershell
netsh advfirewall set currentprofile logging droppedconnections enable
netsh advfirewall set currentprofile logging filename "%systemroot%\system32\LogFiles\Firewall\pfirewall.log"
# ... run the test, read the log, then:
netsh advfirewall set currentprofile logging droppedconnections disable
```

## 5. Scenarios (priority order)
For each: fresh state (snapshot or full uninstall plus manual removal of any leftover
app rules), install, launch, take the "before" snapshot first.

| ID | OS | Account | Network | Install | User action at the prompt |
|---|---|---|---|---|---|
| P1 | Win 11 | Administrator | Private | NSIS | Allow (Private only, default) |
| P2 | Win 11 | Administrator | **Public** | NSIS | Allow (Private only) |
| P3 | Win 11 | **Standard** | Private | NSIS | Allow, then enter an admin password |
| P4 | Win 11 | **Standard** | Private | NSIS | Allow, but no password / Cancel |
| P5 | Win 11 | Administrator | Private | NSIS | Close the dialog / Deny |
| P6 | Win 11 | Administrator | Private | **ZIP** in Downloads, then moved | Allow; then move the folder and relaunch |
| P7 | Win 10 | Administrator | Private | NSIS | Allow (Private only) |
| P8 | Win 10 | Standard | Private | NSIS | as P3 and P4 |
| P9 | Win 11 | Administrator | Private | NSIS, then **upgrade** by installing a second build with a higher version over it (build two versions from CI by bumping `apps/desktop/package.json` in a throwaway branch) | none expected; also test "install the same version again" |
| P10 | Win 11 | Administrator | Private | NSIS then uninstall | check what remains |

For each scenario record:
1. Was a prompt shown? When (at launch? at first listen?). Screenshot and exact wording.
2. Was UAC asked, and for what?
3. Rules afterwards (diff): name, program path, protocol, local ports, profiles, direction,
   action. (Windows normally writes inbound rules for the **program**, typically for
   TCP and UDP, **not limited to our ports**, which is broader than we would write ourselves.)
4. Reachability of 8080/8787 (and 8443/8788 when a certificate exists) from the second device.
5. What the app showed the user (today: nothing about the firewall).
6. After a reboot: prompt again? rule still present?
7. After P6's move, P9's upgrade and P10's uninstall: did rules stay, duplicate or vanish?
8. Time from launch to the prompt, and whether the prompt can hide behind the app window.

Also record separately: SmartScreen text for the unsigned installer; whether Defender
quarantines or warns on anything; behaviour with a third-party firewall if present.

## 5b. Recovery instructions when permission is declined (pre-registered expectation)
Requirement: after the user declines or cannot approve the prompt (scenarios P4 and P5),
the **app** must tell them clearly what happened and how to fix it.

**Expected result today: this will FAIL.** Searching the desktop and phone sources finds no
firewall text at all, and the desktop UI shows a normal "waiting for cameras" state while
phones silently time out. Record the failure as the baseline; do not implement a fix in
this phase.

Judge any future recovery text against this checklist:
1. It appears **without the user having to look for it** (on the pairing screen, not buried in a log).
2. It says the phone cannot reach this PC, and names the likely cause (Windows Firewall) in plain words.
3. It gives the exact steps: open the Windows prompt again or Settings, allow *Private networks* for
   "IODEV NDI Connect", and set the Wi-Fi to *Private* if it is *Public*.
4. It gives a copyable fallback for an IT administrator (program path and TCP ports 8080, 8443, 8787, 8788).
5. It works for a standard user (explains an administrator password is needed).
6. It clears itself once phones can connect.
Record, for each of P4/P5: what the screen shows after 10 s and after 60 s, and a screenshot.

## 6. Baseline comparison: scoped rule by hand (test VM only)
Purpose: to prove a **narrow** rule is sufficient, not to ship it. Create, test, then
remove exactly this rule (administrator PowerShell):
```powershell
New-NetFirewallRule -DisplayName "IODEV NDI Connect (TEST)" -Group "IODEV NDI Connect TEST" `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080,8443,8787,8788 `
  -Profile Private -Program "C:\path\to\IODEV NDI Connect.exe"
# ... run section 4 ...
Remove-NetFirewallRule -Group "IODEV NDI Connect TEST"
```
Confirm: reachable on Private, **not** reachable on Public, no other rule changed
(snapshot diff), removal by group leaves every other rule intact.

## 7. Constraints any eventual implementation must meet
(Recorded now so the validation tests the right thing; nothing is built yet.)
- **Narrow:** inbound, TCP, only the ports the product needs (decide whether 8787 is
  needed on the LAN or can be loopback-only), **Private profile only** by default,
  bound to the installed program path.
- **Owned:** all rules carry one distinctive name and group (`IODEV NDI Connect`).
- **Idempotent:** install/upgrade removes our own existing rules by that name/group,
  then adds them; no duplicates.
- **Uninstall removes only ours:** delete by exact name/group (and program path);
  never `reset`, never a wildcard that could match another product's rules.
- **No silent surprises:** needs one administrator approval (UAC). If declined or
  unavailable, install continues without a rule and the app explains how to allow
  access (or hands IT the exact rule). Never add Public or Domain profiles automatically.
- **Verified by diff:** a test that snapshots all rules before/after install, upgrade and
  uninstall and asserts only our rules changed.

## 8. Things to research while testing (no implementation)
- electron-builder NSIS options for an elevated per-machine install and a custom
  install/uninstall script macro; how the elevation prompt looks to a standard user.
- `netsh advfirewall` versus PowerShell `New-NetFirewallRule` versus the COM API for
  creating rules from an installer; behaviour on localized Windows.
- Whether Windows' own auto-created allow rule (broad, program-wide) appears in addition
  to ours, and what removes it on uninstall.
- Domain-managed machines: does group policy block local rules?

## 9. Evidence and decision
Store screenshots, the before/after rule snapshots and a results table under
`docs/firewall-validation/<date>/` (private repository). Decision gates afterwards:
1. Which approach: elevated installer rule, in-app detection and guidance, IT hand-off,
   or a combination.
2. Whether the plain signaling port should be loopback-only.
3. What the app must say when inbound connections are blocked.
Only after these decisions would implementation be proposed, with its own approval.
