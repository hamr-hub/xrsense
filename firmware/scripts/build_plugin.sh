#!/usr/bin/env bash
# Build the luci-app-xrsense .apk (apk-tools v3 / OpenWrt 25.x format) for
# ImmortalWrt 20261203 on Gemtek XR1710G (kernel 6.18.60, aarch64_cortex-a53).
#
# Uses the host apk binary from the OpenWrt build cache (xrs-fw-cache) and
# packages the files directly, so no dependency rebuild is needed.
# Prerequisite: firmware/out/mt7996e.ko (built by build_in_docker.sh).
# Output: firmware/out/luci-app-xrsense-1.1.0-r1.apk
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PKG_SRC="$ROOT/firmware/openwrt/luci-app-xrsense"
OUT="$ROOT/firmware/out"
MODULE="$OUT/mt7996e.ko"
EXPECTED_SHA="f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9"
VERSION="${XRS_PLUGIN_VERSION:-1.1.0-r1}"
IMAGE="${XRS_BUILD_IMAGE:-xrs-fw-builder:24.04}"
CACHE_VOL="${XRS_BUILD_CACHE_VOL:-xrs-fw-cache}"

if [ ! -f "$MODULE" ]; then
	echo "[xrs] missing $MODULE; run firmware/scripts/build_in_docker.sh first" >&2
	exit 1
fi
got="$(shasum -a 256 "$MODULE" | awk '{print $1}')"
if [ "$got" != "$EXPECTED_SHA" ]; then
	echo "[xrs] mt7996e.ko sha256 mismatch: got $got, expected $EXPECTED_SHA" >&2
	exit 1
fi

cp "$MODULE" "$PKG_SRC/files/usr/share/xrsense/mt7996e.ko"

case "$VERSION" in
	*-r*) ;;
	*) echo "[xrs] XRS_PLUGIN_VERSION must look like 1.1.0-r1" >&2; exit 1 ;;
esac

echo "[xrs] packaging luci-app-xrsense $VERSION with apk mkpkg"
docker run --rm \
  -u 0 \
  -e HOME=/root \
  -v "$ROOT":/work \
  -v "$OUT":/out \
  -v "$CACHE_VOL":/build \
  -e XRS_PLUGIN_VERSION="$VERSION" \
  "$IMAGE" bash -c '
set -euo pipefail
APK=/build/immortalwrt/staging_dir/host/bin/apk
[ -x "$APK" ] || { echo "host apk not found in build cache" >&2; exit 1; }
STAGE="$(mktemp -d)"
SCRIPTS="$(mktemp -d)"
trap "rm -rf \"$STAGE\" \"$SCRIPTS\"" EXIT

cp -a /work/firmware/openwrt/luci-app-xrsense/files/. "$STAGE/"
chown -R 0:0 "$STAGE"
mkdir -p "$STAGE/lib/apk/packages"
# OpenWrt package file list (paths absolute, sorted; the .list itself excluded)
(cd "$STAGE" && find . \( -type f -o -type l \) ! -path "./lib/apk/packages/*" -printf "/%P\n" | sort) \
	> "$STAGE/lib/apk/packages/luci-app-xrsense.list"

cat > "$SCRIPTS/post-install" <<"EOF"
#!/bin/sh
if [ -z "${IPKG_INSTROOT:-}" ]; then
	rm -f /tmp/luci-indexcache* 2>/dev/null
	/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
	if [ -x /etc/init.d/xrsense ]; then
		/etc/init.d/xrsense enable 2>/dev/null
		/etc/init.d/xrsense restart 2>/dev/null
	fi
fi
exit 0
EOF
# apk runs post-upgrade (not post-install) when replacing an installed version,
# so ship the same LuCI cache / rpcd / daemon refresh hook for both paths.
cp "$SCRIPTS/post-install" "$SCRIPTS/post-upgrade"
cat > "$SCRIPTS/post-deinstall" <<"EOF"
#!/bin/sh
if [ -z "${IPKG_INSTROOT:-}" ]; then
	if [ -x /etc/init.d/xrsense ]; then
		/etc/init.d/xrsense stop 2>/dev/null
		/etc/init.d/xrsense disable 2>/dev/null
	fi
	rm -f /tmp/xrsense/live.json /tmp/xrsense/live.json.tmp 2>/dev/null
	rm -f /tmp/luci-indexcache* 2>/dev/null
	/etc/init.d/rpcd reload 2>/dev/null || true
fi
exit 0
EOF
chmod 755 "$SCRIPTS/post-install" "$SCRIPTS/post-upgrade" "$SCRIPTS/post-deinstall"
chown -R 0:0 "$SCRIPTS"

OUTFILE="/out/luci-app-xrsense-${XRS_PLUGIN_VERSION}.apk"
"$APK" mkpkg \
  --info "name:luci-app-xrsense" \
  --info "version:${XRS_PLUGIN_VERSION}" \
  --info "description:Router-side XRSense plugin for Gemtek XR1710G (MT7996): live presence/motion/stations and spectrum IQ capture in LuCI" \
  --info "arch:aarch64_cortex-a53" \
  --info "license:MIT AND BSD-3-Clause-Clear" \
  --info "origin:luci-app-xrsense" \
  --info "url:https://github.com/hamr-hub/xrsense" \
  --info "maintainer:XRSense contributors" \
  --info "depends:luci-base iw jq rpcd-mod-file ucode" \
  --script "post-install:$SCRIPTS/post-install" \
  --script "post-upgrade:$SCRIPTS/post-upgrade" \
  --script "post-deinstall:$SCRIPTS/post-deinstall" \
  --files "$STAGE" \
  --output "$OUTFILE"
chmod 644 "$OUTFILE"
ls -l "$OUTFILE"
sha256sum "$OUTFILE"
'
