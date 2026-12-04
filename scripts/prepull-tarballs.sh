#!/usr/bin/env bash
# Pre-pull failing pnpm tarballs from registry.npmjs.org into node_modules/.pnpm
# using direct URL hits (the tarball URL itself is reachable even when pnpm's
# package-registry fetch path is flaky).
set -euo pipefail

REGISTRY="https://registry.npmjs.org"
# Local-developer workaround only; CI does not use it. Paths come from this
# script's own location, never from a particular machine.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="$ROOT/node_modules/.pnpm"
TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/iodev-ndi-tarballs.XXXXXX")
trap 'rm -rf "$TMPDIR"' EXIT

# (package, version, direct_tarball_url)
#
# NOTE: postject is published at 1.0.0-alpha.6; pnpm may choose that range
# depending on the package.json resolution. Fetch it directly.
declare -a PACKAGES=(
  "@electron-internal/extract-zip:1.0.8:${REGISTRY}/@electron-internal/extract-zip/-/extract-zip-1.0.8.tgz"
  "@rolldown/binding-darwin-x64:1.2.19:${REGISTRY}/@rolldown/binding-darwin-x64/-/binding-darwin-x64-1.2.19.tgz"
  "electron-winstaller:5.4.4:${REGISTRY}/electron-winstaller/-/electron-winstaller-5.4.4.tgz"
  "postject:1.0.0-alpha.6:${REGISTRY}/postject/-/postject-1.0.0-alpha.6.tgz"
)

mkdir -p "$TARGET"
DOWNLOADED=0
SKIPPED=0
FAILED=()

for entry in "${PACKAGES[@]}"; do
  IFS=: read -r pkg ver url <<< "$entry"
  tgz_name="${pkg//\//-}-${ver}.tgz"

  if [[ -f "$TARGET/$tgz_name" ]]; then
    SKIPPED=$((SKIPPED + 1))
    continue
  fi

  echo "[GET] $url"
  if curl --silent --show-error --max-time 90 --fail -o "$TMPDIR/$tgz_name" "$url"; then
    mv "$TMPDIR/$tgz_name" "$TARGET/$tgz_name"
    DOWNLOADED=$((DOWNLOADED + 1))
  else
    FAILED+=("$pkg@$ver")
  fi
done

cat <<EOF
Done.
Downloaded: $DOWNLOADED
Already present (skipped): $SKIPPED
Failed:
EOF
for f in "${FAILED[@]}"; do
  echo "  - $f"
done
