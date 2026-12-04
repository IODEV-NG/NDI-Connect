# Option B: managed domain with a publicly trusted certificate

Status: proposal. Facts about third-party services below come from general
knowledge and must be re-verified against current documentation before building.

## Idea
Each installation gets a unique hostname such as `k7f3q9.ndi.example.com` that
resolves (public DNS) to the PC's **private LAN IP**, plus a certificate from a
public CA (e.g. Let's Encrypt) for that name. Phones trust it with nothing to
install, and the hostname is stable even if the IP changes.

## Design that keeps private keys on the PC
1. First run: the app generates its own key pair locally and registers with our
   small **broker service**, receiving a random subdomain and a delegated
   `_acme-challenge` record.
2. The app runs the ACME flow itself (DNS-01). The broker only publishes the TXT
   challenge. **The private key never leaves the PC**, and no key is ever bundled
   in the installer (a shared wildcard key shipped to everyone is unacceptable: it
   would be extractable and revocation would break every install).
3. The app keeps the `A` record current (broker API, authenticated per install)
   when the LAN IP changes.
4. The app renews well before expiry (Let's Encrypt certificates last 90 days) and
   caches the certificate for offline use.
5. The pairing screen shows `https://<name>:8443` and the pairing code.

## User experience
Best of the three for non-technical teams: nothing to install on phones, works for
iPhone and Android, a PWA installs from a stable address. Requires internet at
first setup and periodically afterwards.

## Offline operation (the main weakness)
- Issuance and renewal need internet. A venue that is *always* offline cannot use it.
- Each phone must resolve the hostname through public DNS when it connects, so the
  phone needs a working DNS resolver (Wi-Fi with internet, or mobile data). Phones
  on an isolated LAN with no DNS cannot reach it.
- Some routers/DNS filters block public names that resolve to private addresses
  ("DNS rebinding protection": dnsmasq `stop-dns-rebind`, some Pi-hole/OpenWRT/
  corporate setups). Needs a documented fallback (e.g. use the IP over Option A/C).
- If renewal fails for the whole certificate lifetime the app falls back to HTTP
  and the PC-only mode, with a clear message.

## Security
- Public CA trust, no custom CA on phones.
- Per-install key on the PC only; broker holds no keys. Broker compromise lets an
  attacker change DNS for installs (pointing a name at their own server) but they
  cannot obtain a valid certificate for that name without completing ACME, which
  needs the delegated challenge: design the delegation so only the legitimate
  install's key can request issuance (bind account/CSR to the install).
- **Privacy:** the PC's private IP is published in public DNS, and every issued
  hostname appears in public Certificate Transparency logs (use random names; they
  are still enumerable).
- Abuse: authenticate registrations, rate limit, cap installs per source.
- Let's Encrypt rate limits (certificates per registered domain per week) can bite
  at scale; mitigations include a Public Suffix List entry for the zone or an
  increased-limit request. Verify current limits.

## Costs and maintenance
- Domain registration (roughly $10-15/year), DNS hosting (often free), a small
  broker (serverless or a tiny VM, order of $0-20/month), monitoring and on-call.
- Ongoing: ACME client upkeep, CA policy changes (certificate lifetimes are
  shortening), DNS provider API changes, abuse handling, support for blocked-DNS
  venues, legal/privacy notice for the IP/hostname data.

## Work items (if chosen)
Broker service and its deployment (**production infrastructure: needs its own
approval**), ACME client in the app (**new dependency**, to be reported first),
renewal scheduler, IP-change updater, first-run UI, fallback modes, tests with a
staging CA, threat model review, docs.

## Recommendation
Worth building as an **opt-in** for teams with internet, mainly to cover iPhones
and PWA install. Not suitable as the only path because of offline venues.
