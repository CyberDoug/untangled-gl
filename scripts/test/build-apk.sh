#!/bin/sh
# usage: scripts/test/build-apk.sh <version> <outdir> [sdk-image]
# Same as build-ipk.sh but with the OpenWRT 25.12 SDK, whose package manager
# is apk — emits the three .apk packages for the 25.12+ line.
# Run `npm run build` first.
set -e
VER=${1:?version, e.g. 0.2.0}
OUT=${2:?output directory}
IMG=${3:-ghcr.io/openwrt/sdk:x86_64-25.12.6}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
[ -f "$ROOT/dist/index.html" ] || { echo "dist/ is missing: run 'npm run build' first" >&2; exit 1; }

FEED=$(mktemp -d)
F="$FEED/untangled"
mkdir -p "$F" "$OUT"
cp "$ROOT/openwrt/Makefile" "$F/"
cp -r "$ROOT/openwrt/files" "$ROOT/openwrt/files-full" "$ROOT/openwrt/files-mesh" "$F/"
mkdir -p "$F/files/www/untangled"
cp -r "$ROOT/dist/." "$F/files/www/untangled/"
sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=$VER/" "$F/Makefile"
chmod -R a+rX "$FEED"
chmod a+rwx "$OUT"
OUT=$(cd "$OUT" && pwd)

docker run --rm -v "$FEED:/feed:ro" -v "$OUT:/out" -v "$HERE/sdk-build-inner.sh:/sdk-build-inner.sh:ro" \
  "$IMG" bash /sdk-build-inner.sh
ls -l "$OUT"
