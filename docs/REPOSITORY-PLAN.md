# Repository and initial commit plan

Status: **plan only.** Nothing has been initialised, staged, committed, pushed or
published. The repository is private-by-default until the licensing decision.

## Current state (inspected)
- A local `.git` exists on branch `main` with **no commits and no remote**; every
  file is untracked. No GitHub repository is assumed to exist.
- 183 candidate files, about 2 MB. A scan of them for private keys and common
  token formats found nothing; `docs/sim-results/` contains no personal paths.
- `package.json` is `"license": "UNLICENSED"`; there is **no LICENSE file**, and
  none should be added until the decision is made.
- Files that should **not** be in the first commit:
  - `.pnpm-shrinkwrap.yaml`: a dangling symlink to a path outside the repo (now
    ignored).
  - `WD_CANDIDATE_REVIEW.md`: an agent working note. **Decided: excluded** from the
    initial commit (the staging command below omits it).
  - generated output (`out/`, `dist/`, `release/`, `apps/desktop/mobile/dist`,
    `node_modules/`) is already ignored.
- Legacy/unused source (old desktop viewer files, old mobile screens, legacy
  `signaling.ts`, `setupCertificate`) is kept as agreed; commit it as-is.

## Recommended structure (monorepo, unchanged)
```
apps/desktop      Electron receiver + bundled signaling + phone web server
apps/mobile       React PWA
apps/signaling    standalone signaling (dev/tests; embedded copy ships in desktop)
packages/shared   protocol types
scripts/          build, verify, simulation tooling
docs/             user + developer docs, proposals, sim results
.github/workflows CI (and later release)
```
Add at release time: `LICENSE` (after decision), `CHANGELOG.md`, `SECURITY.md`,
`.github/CODEOWNERS`, issue/PR templates.

## Branching and releases
- Default branch `main`, protected (PR required, CI required, no force-push).
  Short-lived feature branches; `next` only if a pre-release train is needed.
- Version in `apps/desktop/package.json` drives installer names. Release = annotated
  tag `vX.Y.Z` on `main` → release workflow builds the Windows installer + ZIP +
  `SHA256SUMS.txt` and attaches them to a **draft** GitHub Release for review.
- Keep the repository **private**; if public updates are later served from GitHub
  Releases, use a separate public releases repository so source stays private.
- Protect tags, require 2FA, keep signing material only in Actions secrets.

## Safe initial commit plan (needs your explicit go-ahead; none of this was run)
1. Final review: `git status`, `git diff --stat`, re-run the secret scan, confirm the
   file list above.
2. Decide author identity (currently `IODEV Dev`). `WD_CANDIDATE_REVIEW.md` stays out.
3. Stage deliberately by path (not `git add -A` blindly): `git add .gitattributes
   .gitignore .node-version .npmrc .github AGENTS.md package.json pnpm-lock.yaml
   pnpm-workspace.yaml tsconfig.base.json apps packages scripts docs`, then check
   `git status` shows no `release/`, `out/`, `dist/`, `node_modules/` or key files.
4. One commit, e.g. `chore: import NDI Connect baseline (multi-camera, packaging)`,
   with the attribution trailer required by the project.
5. Create the GitHub repository as **private** under the intended owner, add it as
   `origin`, push `main` (explicit authorisation required for each of these).
6. Enable branch protection, required CI, Dependabot/security alerts, secret scanning.
7. Only after CI is green on the Windows runner, tag a pre-release (`v0.1.0-rc.1`)
   as a draft release.
