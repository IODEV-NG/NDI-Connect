# Windows Defender Firewall behaviour

Status: **review only; nothing here is implemented.** Behaviour described comes
from general knowledge of Windows and has **not been observed on a real machine**
(see `WINDOWS-TEST-CHECKLIST.md` section B/H).

## What the app opens
The desktop app listens on all network interfaces: 8080 (HTTP), 8443 (HTTPS),
8787 (signaling), 8788 (secure signaling). Phones on the Wi-Fi must reach 8443 and
8788 (and 8080/8787 when no certificate is installed). Loopback traffic (the app
talking to itself) is never blocked by the firewall.

## What Windows does
1. The first time an executable listens for inbound connections on a non-loopback
   address, Windows shows a **"Windows Security Alert"** offering *Private
   networks* (ticked by default) and *Public networks* (unticked).
2. **Administrator user:** *Allow access* creates an inbound allow rule for that
   executable path on the ticked profiles. No further prompts.
3. **Standard user:** *Allow access* asks for an administrator password (UAC). If
   nobody can supply it, or the dialog is dismissed, **no allow rule exists and
   inbound phone connections time out silently** while the PC-only features still
   work. This is the case an ordinary church team without admin rights will hit.
4. The rule is tied to the **executable path**. An installed app keeps its rule
   across updates that replace the file in the same folder. A ZIP copy re-prompts
   for every new location it is run from.
5. If the Wi-Fi is classified **Public** (common on a newly joined network), a rule
   created only for Private networks does not apply. The user must set the network
   to Private or add the Public profile.

## Effect on this product
- No prompt answered, or answered by a non-admin: phones cannot connect, and the
  app currently gives **no hint why**.
- The installer today is per-user and unelevated, so it cannot create a rule.

## Options (none implemented)
| Option | What it does | Limits |
|---|---|---|
| A. Document only (current) | Checklist and install guide tell the user to tick Private | Standard users are stuck; failure is silent |
| B. Elevated installer adds the rule | `perMachine: true` makes the installer ask for administrator once; an NSIS `customInstall`/`customUnInstall` macro runs `netsh advfirewall firewall add/delete rule` for the installed exe on the Private profile | One UAC at install time; changes install location to Program Files; does nothing for the ZIP |
| C. In-app "phones can't connect?" help | Detects no inbound reachability (e.g. a self-test from the app's own LAN address) and shows the steps, with a button that re-launches a one-line rule command through UAC | Needs an admin password at that moment |
| D. Tell IT | Provide the exact rule to a network admin: allow inbound TCP 8080, 8443, 8787, 8788 for `IODEV NDI Connect.exe`, Private profile | Requires IT |

## Recommendation
Offer **B for the installer** (most ordinary teams have one production PC and an
admin account) plus **C's detection and guidance** so a failure is never silent;
keep the ZIP documented as "needs a firewall rule you add yourself". Verify the
exact prompt text and standard-user behaviour on a real Windows 10 and 11 machine
before building B or C.

## Hardening note (separate from the firewall)
In the packaged app the plain signaling port 8787 is only needed by the desktop
itself over loopback. Binding it to 127.0.0.1 (keeping the secure port on the LAN)
would shrink what the firewall rule exposes. This changes network behaviour, so it
needs its own decision and phone-side testing.
