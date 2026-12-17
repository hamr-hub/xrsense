#!/bin/sh
# Configure the MT7996 spectrum capture (after install_module.sh succeeded and
# the patched module is loaded). Runs ON the router (busybox sh).
#
#   sh setup_iq_capture.sh [band 2|5|6] [bw 20|40|80|160|320|auto] [samples <=2048] [repeat N]
#
# Writes a binary TLV dump to /tmp/spectrum.dump; copy it to the analysis host:
#   scp -P 22 root@<router-ip>:/tmp/spectrum.dump .
#   .venv/bin/python -m xrs.cli iq-analyze spectrum.dump
set -e
BAND="${1:-2}"; BW="${2:-20}"; SAMPLES="${3:-256}"; REPEAT="${4:-8}"
DBG="$(ls -d /sys/kernel/debug/ieee80211/phy*/mt76 2>/dev/null | head -n1)"
[ -n "$DBG" ] || { mount -t debugfs none /sys/kernel/debug 2>/dev/null || true; DBG="$(ls -d /sys/kernel/debug/ieee80211/phy*/mt76 2>/dev/null | head -n1)"; }
[ -n "$DBG" ] || { echo "mt76 debugfs not found (patched module not loaded?)"; exit 1; }
echo disable > "$DBG/spectrum_trigger" 2>/dev/null || true
echo "$BAND"    > "$DBG/spectrum_band"     || { echo "cannot write spectrum_band"; exit 1; }
echo "$BW"      > "$DBG/spectrum_bandwidth"
echo "$SAMPLES" > "$DBG/spectrum_samples"
echo "$REPEAT"  > "$DBG/spectrum_repeat"
echo "== available gains:"; cat "$DBG/spectrum_available_gains" 2>/dev/null || true
echo "--> gain:"; cat "$DBG/spectrum_gain" 2>/dev/null || true
# enable relay channel then trigger one manual burst, then read it out
echo manual > "$DBG/spectrum_trigger"
sleep 3
# relay file returns the buffered captures; read a bounded chunk
dd if="$DBG/spectrum_data0" of=/tmp/spectrum.dump bs=65536 count=64 2>/dev/null || true
echo disable > "$DBG/spectrum_trigger" 2>/dev/null || true
ls -l /tmp/spectrum.dump
echo "done: copy /tmp/spectrum.dump to the host and run iq-analyze"
