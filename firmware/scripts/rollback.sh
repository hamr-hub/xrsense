#!/usr/bin/env bash
# Restore the original mt7996e.ko backed up by install_module.sh.
# Uses copy + reboot (OpenWrt kmodloader does not support `modprobe -r`).
# Dry-run unless --apply is given.
set -euo pipefail
HOST="${XRS_ROUTER_HOST:-192.168.1.1}"
PORT="${XRS_ROUTER_PORT:-22}"
USER="${XRS_ROUTER_USER:-root}"
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=8 -p "$PORT" "$USER@$HOST")
KREL="$("${SSH[@]}" 'uname -r')"
"${SSH[@]}" "ls -la /root/xrs-backup/mt7996e.ko.orig" || { echo "没有备份文件"; exit 1; }
if [ "$APPLY" -ne 1 ]; then
  echo "DRY-RUN: 将把 /root/xrs-backup/mt7996e.ko.orig 恢复到 /lib/modules/$KREL/mt7996e.ko，重启路由器加载原模块。加 --apply 执行。"
  exit 0
fi
ORIG_SHA="$("${SSH[@]}" 'sha256sum /root/xrs-backup/mt7996e.ko.orig | cut -d" " -f1')"
"${SSH[@]}" "set -e; cp -f /root/xrs-backup/mt7996e.ko.orig /lib/modules/$KREL/mt7996e.ko; sync; sha256sum /lib/modules/$KREL/mt7996e.ko"
echo "[rollback] rebooting router..."
"${SSH[@]}" '(sleep 1; reboot) >/dev/null 2>&1 &' || true
sleep 4
UP=0
for i in $(seq 1 50); do
  if "${SSH[@]}" 'echo READY' 2>/dev/null | grep -q READY; then UP=1; break; fi
  sleep 3
done
if [ "$UP" -ne 1 ]; then
  echo "[rollback] ERROR: 路由器在 150s 内未恢复 SSH" >&2
  exit 5
fi
sleep 3
CUR_SHA="$("${SSH[@]}" "sha256sum /lib/modules/$KREL/mt7996e.ko | cut -d' ' -f1")"
NODES="$("${SSH[@]}" 'ls /sys/kernel/debug/ieee80211/phy0/mt76/ 2>/dev/null | grep spectrum || true')"
echo "[rollback] running sha256: $CUR_SHA (expected $ORIG_SHA)"
echo "[rollback] spectrum nodes: ${NODES:-none}"
if [ "$CUR_SHA" != "$ORIG_SHA" ]; then
  echo "[rollback] FAILED: module checksum mismatch" >&2
  exit 6
fi
echo "[rollback] ROLLED_BACK"
"${SSH[@]}" 'iw dev 2>/dev/null | grep -m1 "Interface ap-" || true'
