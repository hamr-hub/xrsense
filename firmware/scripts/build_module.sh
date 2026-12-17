#!/usr/bin/env bash
# Runs inside the container (see build_in_docker.sh). Fetches the XR1710G
# firmware tree at a build commit that matches the router's kernel, adds the
# MT7996 spectrum IQ patch to package/kernel/mt76, builds only the mt76 package
# and collects the resulting module + package into /work/firmware/out.
set -euo pipefail

WORK="${WORK:-/work}"
BUILD_ROOT="${BUILD_ROOT:-/build}"
REPO="${XRS_FW_REPO:-https://github.com/naoki66/ImmortalWrt-for-Gemtek-brightspeed}"
# Pinned to the Dec 3 2026 commit used for the router's 20261203-68b411b4 build:
#   target kernel 6.18.60, mt76 PKG_SOURCE_VERSION 0936617d..., PKG_RELEASE 13.
REV="${XRS_FW_REV:-699e36add6e7e0356436373e7377760dc6cc5987}"
EXPECT_KVER="${XRS_EXPECT_KVER:-6.18.60}"
SRC="${XRS_FW_SRC:-$BUILD_ROOT/immortalwrt}"
JOBS="${XRS_BUILD_JOBS:-$(nproc)}"
OUT="$WORK/firmware/out"
PATCH="$WORK/firmware/patches/openwrt-mt76/999zzz-wifi-mt76-mt7996-spectrum-iq-capture.patch"
PATCH_NAME="$(basename "$PATCH")"

[ -f "$PATCH" ] || { echo "missing patch: $PATCH" >&2; exit 1; }
mkdir -p "$OUT" "$BUILD_ROOT"

# GitHub drops long TLS transfers on some links; HTTP/1.1 + speed guards are
# more reliable than HTTP/2 for the big lazy blob fetch.
git config --global http.version HTTP/1.1
git config --global http.lowSpeedLimit 1000
git config --global http.lowSpeedTime 60
git config --global advice.detachedHead false

if [ ! -d "$SRC/.git" ]; then
  echo "[xrs] init source tree $SRC"
  mkdir -p "$SRC"
  git -C "$SRC" init -q
  git -C "$SRC" remote add origin "$REPO"
else
  git -C "$SRC" remote set-url origin "$REPO" 2>/dev/null || true
fi

have_rev() { git -C "$SRC" cat-file -e "${REV}^{commit}" 2>/dev/null; }

if ! have_rev; then
  for attempt in 1 2 3; do
    echo "[xrs] fetching $REV (attempt $attempt)"
    if git -C "$SRC" fetch --depth=1 --filter=blob:none origin "$REV"; then break; fi
    sleep 5
  done
fi

if have_rev; then
  echo "[xrs] checking out router build commit $REV"
  ok=0
  for attempt in 1 2 3 4 5; do
    if git -C "$SRC" checkout -f -q "$REV"; then ok=1; break; fi
    echo "[xrs] checkout attempt $attempt failed (network?), retrying"
    sleep 5
  done
  if [ "$ok" != 1 ]; then
    echo "[xrs] ERROR: could not check out $REV" >&2
    exit 1
  fi
else
  echo "[xrs] WARN: commit $REV not found in remote; falling back to master HEAD"
  for attempt in 1 2 3; do
    git -C "$SRC" fetch --depth=1 --filter=blob:none origin master || true
    git -C "$SRC" checkout -f -q FETCH_HEAD && break
    sleep 5
  done
fi
cd "$SRC"

echo "[xrs] feeds update/install (per-feed, incremental, tolerant of private/unavailable feeds)"
if [ -f feeds.conf ]; then FEEDS_CONF=feeds.conf; else FEEDS_CONF=feeds.conf.default; fi
FEED_NAMES="$(awk '!/^[[:space:]]*#/ && $1 ~ /^src-(git|git-full|link|include|cpy)$/ { for (i=2; i<=NF; i++) { if ($i ~ /^--/) continue; n=$i; sub(/;.*/, "", n); print n; break } }' "$FEEDS_CONF")"
for f in $FEED_NAMES; do
  ok=0
  for attempt in 1 2 3; do
    if ./scripts/feeds update "$f"; then ok=1; break; fi
    echo "[xrs] feed '$f' attempt $attempt failed (network/private?)"
    sleep 5
  done
  [ "$ok" = 1 ] || echo "[xrs] WARN: feed '$f' unavailable; continuing without it"
done
./scripts/feeds install -a || echo "[xrs] WARN: feeds install -a reported errors; continuing"

CONFIG_SEED="${XRS_CONFIG_SEED:-1710.config}"
if [ -f "$CONFIG_SEED" ]; then
  echo "[xrs] preparing build config from $CONFIG_SEED (airoha/an7581 XR1710G)"
  if [ -f scripts/prepare-firmware-config.sh ]; then
    bash scripts/prepare-firmware-config.sh "$CONFIG_SEED" .config
  else
    cp "$CONFIG_SEED" .config
  fi
else
  echo "[xrs] WARN: $CONFIG_SEED not found; using existing/default .config"
fi
echo "[xrs] installing spectrum IQ patch into package/kernel/mt76/patches/"
cp "$PATCH" "package/kernel/mt76/patches/$PATCH_NAME"

# Feed checkouts track moving upstream branches, so some firmware-tree feed
# patches may no longer apply to feeds newer than the pinned firmware commit.
# None of them touch package/kernel/mt76; move stale ones aside so the
# mt76-only build can proceed (the container cache is disposable).
for _ in $(seq 1 40); do
  if fpo="$(bash scripts/apply-feed-patches.sh 2>&1)"; then
    printf '%s\n' "$fpo" | tail -3
    break
  fi
  bad="$(printf '%s\n' "$fpo" | sed -n 's/^Feed patch does not apply cleanly: //p' | head -n1)"
  if [ -n "$bad" ] && [ -f "$bad" ]; then
    echo "[xrs] WARN: feed patch no longer applies to moved feed, skipping for mt76-only build: $bad"
    dest="$BUILD_ROOT/skipped-feed-patches/$(printf '%s' "${bad#patches/feeds/}" | tr '/' '_')"
    mkdir -p "$(dirname "$dest")"
    mv "$bad" "$dest"
  else
    printf '%s\n' "$fpo" | tail -20
    echo "[xrs] ERROR: apply-feed-patches failed for a non-patch reason" >&2
    exit 1
  fi
done
make defconfig

# llvm-bpf (full LLVM build, ~4000 compile units) is only needed to build BPF
# packages; the kernel and package/kernel/mt76 do not use it. Drop it from the
# host-tool list (build cache only, kernel config stays untouched).
if [ "${XRS_SKIP_LLVM_BPF:-1}" = "1" ] && grep -Fq '+= llvm-bpf' tools/Makefile 2>/dev/null; then
  grep -Fv '+= llvm-bpf' tools/Makefile > tools/Makefile.tmp && mv tools/Makefile.tmp tools/Makefile
  echo "[xrs] llvm-bpf host tool excluded for mt76-only build (not used by kernel/mt76)"
fi

# This firmware tree has no `make kernelversion` target; derive the kernel
# version the same way include/kernel-version.mk does.
detect_kver() {
  board="$(sed -n 's/^CONFIG_TARGET_BOARD="\(.*\)"/\1/p' .config | head -n1)"
  [ -n "$board" ] || return 1
  pv="$(sed -n 's/^KERNEL_PATCHVER[[:space:]]*:\{0,1\}=[[:space:]]*//p' "target/linux/$board/Makefile" | head -n1 | tr -d '[:space:]')"
  [ -n "$pv" ] || return 1
  kf="target/linux/generic/kernel-$pv"
  [ -f "$kf" ] || return 1
  minor="$(sed -n "s/^LINUX_VERSION-$pv = //p" "$kf" | head -n1 | tr -d '[:space:]')"
  [ -n "$minor" ] || return 1
  echo "$pv$minor"
}
KVER="$(detect_kver || true)"
echo "[xrs] target board: $(sed -n 's/^CONFIG_TARGET_BOARD="\(.*\)"/\1/p' .config | head -n1)"
echo "[xrs] kernel version: ${KVER:-unknown} (expected on router: $EXPECT_KVER)"
echo "[xrs] firmware commit: $(git rev-parse HEAD)"
if [ "$KVER" != "$EXPECT_KVER" ] && [ "${XRS_ALLOW_KVER_MISMATCH:-0}" != "1" ]; then
  echo "[xrs] ERROR: kernel '${KVER:-unknown}' != router $EXPECT_KVER -> vermagic mismatch, module would not load." >&2
  echo "[xrs]        Set XRS_FW_REV to a commit with kernel $EXPECT_KVER, or XRS_ALLOW_KVER_MISMATCH=1 to force." >&2
  exit 2
fi
if [ "${XRS_BUILD_DRY_PREPARE:-0}" = "1" ]; then
  echo "[xrs] XRS_BUILD_DRY_PREPARE=1 -> prepare phase OK, stopping before compile"
  exit 0
fi
echo "[xrs] building with -j$JOBS (first build compiles host tools + toolchain + kernel; expect 30-120 min, most of it downloads)"

build_stage() {
  local target="$1" log="$2"
  echo "[xrs] === make -j$JOBS $target (log: $log)"
  set +e
  make -j"$JOBS" "$target" V=s 2>&1 | tee "$log"
  local rc=${PIPESTATUS[0]}
  set -e
  echo "$rc" > "$OUT/build.rc"
  if [ "$rc" -ne 0 ]; then
    echo "[xrs] BUILD FAILED rc=$rc at target $target (see $log)"
    exit "$rc"
  fi
}

# A bare package/kernel/mt76/compile does NOT build host tools first, so run
# the standard prerequisite stages explicitly.
build_stage tools/compile "$OUT/tools.log"
build_stage toolchain/compile "$OUT/toolchain.log"
# Build the kernel first: with parallel make, kernel packages (gpio-button-
# hotplug etc.) race against the kernel .config otherwise.
build_stage target/linux/compile "$OUT/kernel.log"
build_stage package/kernel/mt76/compile "$OUT/build.log"

# ---- collect artifacts -------------------------------------------------------
KO="$(find build_dir -name 'mt7996e.ko' -type f | head -n1 || true)"
if [ -n "$KO" ]; then
  cp "$KO" "$OUT/mt7996e.ko"
  echo "[xrs] module: $OUT/mt7996e.ko"
  strings "$OUT/mt7996e.ko" | grep -m1 '^vermagic=' > "$OUT/vermagic.txt" || true
fi
find bin -maxdepth 6 \( -name 'kmod-mt7996e*.apk' -o -name 'kmod-mt7996e*.ipk' \) \
  -exec cp {} "$OUT/" \; 2>/dev/null || true
{
  echo "built_at=$(date -u +%FT%TZ)"
  echo "firmware_rev=$(git rev-parse HEAD)"
  echo "kernel_version=$KVER"
  echo "patch=$PATCH_NAME sha256=$(sha256sum "$PATCH" | cut -d' ' -f1)"
  echo "vermagic=$(cat "$OUT/vermagic.txt" 2>/dev/null || echo unknown)"
} > "$OUT/build-info.txt"
ls -la "$OUT"
echo "[xrs] done"
