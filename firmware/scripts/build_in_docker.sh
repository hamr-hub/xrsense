#!/usr/bin/env bash
# Host entry point (macOS/Linux with Docker): builds the patched mt7996e.ko
# inside a disposable Ubuntu 24.04 container. Never touches the router.
#
#   firmware/scripts/build_in_docker.sh            # full build
#   XRS_BUILD_JOBS=4 firmware/scripts/build_in_docker.sh
#
# Outputs: firmware/out/mt7996e.ko, firmware/out/kmod-mt7996e*.apk|ipk,
#          firmware/out/build-info.txt
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
IMAGE="${XRS_BUILD_IMAGE:-xrs-fw-builder:24.04}"
CACHE_VOL="${XRS_BUILD_CACHE_VOL:-xrs-fw-cache}"

echo "[xrs] building container image $IMAGE (cached layers are reused)"
if [ -n "${XRS_APT_MIRROR+x}" ]; then
  docker build --build-arg "APT_MIRROR=${XRS_APT_MIRROR}" -t "$IMAGE" -f "$ROOT/firmware/docker/Dockerfile" "$ROOT/firmware/docker"
else
  docker build -t "$IMAGE" -f "$ROOT/firmware/docker/Dockerfile" "$ROOT/firmware/docker"
fi

echo "[xrs] starting build (source cache volume: $CACHE_VOL)"
docker run --rm \
  -u builder \
  -e HOME=/home/builder \
  ${XRS_BUILD_JOBS:+-e XRS_BUILD_JOBS=$XRS_BUILD_JOBS} \
  ${XRS_FW_REV:+-e XRS_FW_REV=$XRS_FW_REV} \
  ${XRS_EXPECT_KVER:+-e XRS_EXPECT_KVER=$XRS_EXPECT_KVER} \
  ${XRS_ALLOW_KVER_MISMATCH:+-e XRS_ALLOW_KVER_MISMATCH=$XRS_ALLOW_KVER_MISMATCH} \
  ${XRS_BUILD_DRY_PREPARE:+-e XRS_BUILD_DRY_PREPARE=$XRS_BUILD_DRY_PREPARE} \
  -v "$ROOT":/work \
  -v "$CACHE_VOL":/build \
  "$IMAGE" bash /work/firmware/scripts/build_module.sh
