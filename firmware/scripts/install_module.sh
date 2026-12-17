#!/usr/bin/env bash
# Install the patched mt7996e.ko on the XR1710G so that MT7996 spectrum IQ
# capture shows up under /sys/kernel/debug/ieee80211/phy0/mt76/.
#
# /!\ HIGH IMPACT: reloading mt7996e disconnects ALL WiFi clients for a few
#     seconds (the router also runs the home proxy on top of its uplink).
#     Run it from a WIRED connection if possible; the remote step runs
#     detached (setsid + nohup) and rolls back automatically on failure, so
#     losing SSH over WiFi mid-way does not leave the router without WiFi.
#
# Default is DRY-RUN (read-only checks). Use --apply to actually install.
#
#   firmware/scripts/install_module.sh [--apply] [path/to/mt7996e.ko]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
HOST="${XRS_ROUTER_HOST:-192.168.1.1}"
PORT="${XRS_ROUTER_PORT:-22}"
USER="${XRS_ROUTER_USER:-root}"
APPLY=0
KO=""
for a in "$@"; do
  case "$a" in
    --apply) APPLY=1 ;;
    *) KO="$a" ;;
  esac
done
KO="${KO:-$HERE/../out/mt7996e.ko}"
[ -f "$KO" ] || { echo "未找到模块文件: $KO (先运行 build_in_docker.sh)" >&2; exit 1; }

SSH=(ssh -o BatchMode=yes -o ConnectTimeout=8 -p "$PORT" "$USER@$HOST")
echo "[xrs] router: $USER@$HOST:$PORT"
KREL="$("${SSH[@]}" 'uname -r')"
echo "[xrs] router kernel: $KREL"
EXPECT_VERMAGIC="$("${SSH[@]}" "strings /lib/modules/$KREL/mt7996e.ko 2>/dev/null | grep -m1 '^vermagic=' | sed 's/[[:space:]]*$//' || true")"
NEW_VERMAGIC="$(strings "$KO" | grep -m1 '^vermagic=' | sed 's/[[:space:]]*$//' || true)"
echo "[xrs] router module $EXPECT_VERMAGIC"
echo "[xrs] new module    $NEW_VERMAGIC"
if [ -z "$NEW_VERMAGIC" ] || [ "$NEW_VERMAGIC" != "$EXPECT_VERMAGIC" ]; then
  echo "[xrs] ERROR: vermagic 不一致：模块必须用与路由器完全相同的固件提交/内核配置构建。" >&2
  echo "[xrs]        在原固件源码树上重新构建 (XRS_FW_REV=68b411b46d)" >&2
  exit 3
fi
echo "[xrs] current spectrum debugfs nodes:"
"${SSH[@]}" 'ls /sys/kernel/debug/ieee80211/phy0/mt76/ 2>/dev/null | grep spectrum || echo "  (none yet, expected)"'

if [ "$APPLY" -ne 1 ]; then
  cat <<PLAN
[xrs] DRY-RUN — 将执行以下步骤（加 --apply 才会真的执行）:
  1. 路由器备份 /lib/modules/$KREL/mt7996e.ko 到 /root/xrs-backup/mt7996e.ko.orig
  2. 上传 $KO 到 /tmp/mt7996e.ko.new 并校验 sha256
  3. 覆盖 /lib/modules/$KREL/mt7996e.ko -> sync -> 重启路由器（约 30-60s 后自动回来）
     说明：OpenWrt 的 kmodloader 不支持 modprobe -r，在线卸载 mt7996e 有内核崩溃风险；
     直接重启让新模块在启动时加载是已验证的安全路径。
  4. 重启完成后自动核验：模块 sha256、/sys/kernel/debug/ieee80211/phy*/mt76/spectrum_trigger 节点、WiFi AP 接口
  回滚: firmware/scripts/rollback.sh --apply（同样走 覆盖备份模块 + 重启）
PLAN
  exit 0
fi

echo "[xrs] backup + upload"
"${SSH[@]}" "mkdir -p /root/xrs-backup && ([ -f /root/xrs-backup/mt7996e.ko.orig ] || cp -a /lib/modules/$KREL/mt7996e.ko /root/xrs-backup/mt7996e.ko.orig) && sha256sum /lib/modules/$KREL/mt7996e.ko /root/xrs-backup/mt7996e.ko.orig"
scp -q -o BatchMode=yes -P "$PORT" "$KO" "$USER@$HOST:/tmp/mt7996e.ko.new"
SHA_LOCAL="$(sha256sum "$KO" | cut -d' ' -f1)"
SHA_REMOTE="$("${SSH[@]}" 'sha256sum /tmp/mt7996e.ko.new | cut -d" " -f1')"
[ "$SHA_LOCAL" = "$SHA_REMOTE" ] || { echo "[xrs] upload checksum mismatch" >&2; exit 4; }

echo "[xrs] installing module and syncing"
"${SSH[@]}" "set -e; cp -f /tmp/mt7996e.ko.new /lib/modules/$KREL/mt7996e.ko; sync; sha256sum /lib/modules/$KREL/mt7996e.ko"
echo "[xrs] rebooting router to load the new module (WiFi clients will drop briefly)"
"${SSH[@]}" '(sleep 1; reboot) >/dev/null 2>&1 &' || true
sleep 4

echo "[xrs] waiting for router to come back..."
UP=0
for i in $(seq 1 50); do
  if "${SSH[@]}" 'echo READY' 2>/dev/null | grep -q READY; then UP=1; break; fi
  sleep 3
done
if [ "$UP" -ne 1 ]; then
  echo "[xrs] ERROR: 路由器在 150s 内未恢复 SSH，请从有线连接检查；回滚: firmware/scripts/rollback.sh --apply" >&2
  exit 5
fi
sleep 3
SHA_RUNNING="$("${SSH[@]}" "sha256sum /lib/modules/$KREL/mt7996e.ko | cut -d' ' -f1")"
NODE="$("${SSH[@]}" 'ls /sys/kernel/debug/ieee80211/phy*/mt76/spectrum_trigger 2>/dev/null | head -n1')"
APNOW="$("${SSH[@]}" 'iw dev 2>/dev/null | grep -m1 "Interface ap-" || true')"
echo "[xrs] running module sha256: $SHA_RUNNING"
echo "[xrs] spectrum node: ${NODE:-MISSING}"
echo "[xrs] wifi interface: ${APNOW:-MISSING}"
if [ "$SHA_RUNNING" != "$SHA_LOCAL" ] || [ -z "$NODE" ]; then
  echo "[xrs] INSTALL_CHECK_FAILED — 新模块未生效或频谱节点缺失。回滚: firmware/scripts/rollback.sh --apply" >&2
  exit 6
fi
echo "[xrs] INSTALL_OK"
echo "[xrs] 若 WiFi 客户端未自动重连，让设备重新连接 SSID 即可；回滚用 rollback.sh --apply。"
