# Changelog

All notable changes to XRSense are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- LuCI plugin `1.1.0`: router-side 10 Hz sensing daemon
  (`/usr/libexec/xrsense-sense`, ucode + nl80211, procd service
  `/etc/init.d/xrsense` with boot autostart) sharing the desktop
  `MotionEstimator` constants (`ack_avg`/`signal_avg`/Rx EWMA high-pass,
  enter 1.0 for 1.5 s, exit 0.5 after 30 s quiet, 5 s warm-up) and atomically
  writing bounded `/tmp/xrsense/live.json` (1 Hz motion history, 2 s station
  history, last 30 presence events). `xrsense-ctl status` merges the fresh
  live snapshot into a `sense` object and falls back to `iw` when stale.
  LuCI page rebuilt as a 5-view dark dashboard matching the desktop Web
  console (Overview / Live Signal / Events / Spectrum / System), polls every
  2 s while visible, and reports `no_clients` / `no_active` / warming /
  daemon offline as “无法判定” instead of a misleading “无人”.
- Tests for empty telemetry batches: `MotionEstimator` decays and prunes
  stations when clients disconnect, and `Pipeline.on_batch([])` advances
  state and emits `sensing_available=false` / `sensing_reason=no_clients`.
- `docs/wifi_sensing_capabilities.md`: capability levels, physical limits
  (bandwidth/wavelength), T0/T1/CSI comparison and WiFi CSI vs UWB/mmWave/vision
  trade-offs, including why facial features are out of scope.
- Regression test and CI check for the 2048-sample IQ dump.
- ImmortalWrt LuCI plugin `luci-app-xrsense` for Gemtek XR1710G (ImmortalWrt
  20261203, kernel 6.18.60, aarch64): release `.apk` with bundled spectrum
  module, live T0 presence/motion/stations page, one-click IQ capture with
  in-browser FFT preview/download, and safe module install/rollback.
  Sources in `firmware/openwrt/luci-app-xrsense/`, build script
  `firmware/scripts/build_plugin.sh`, docs `docs/immortalwrt_plugin.md`.
- CI static checks for the plugin (JS syntax, JSON, shell syntax).

### Fixed

- Web console `live` overview no longer shows “无人/安静” when no WiFi client
  is associated or the collector is disconnected; it shows “无法判定” with
  the reason. Python pipeline now processes empty batches (decays motion,
  exits presence, prunes stale stations) and the SSH collector forwards
  every poll including empty station lists.
- `xrs.cli iq-analyze` now emits complete, valid JSON for large spectrum
  dumps (previously truncated at 8000 characters).
- LuCI plugin `1.0.2`: show CPU / CPU-die temperature in the system card,
  parse stations inside a single `jq` invocation (~20% less CPU per status),
  and poll every 2 s while visible instead of 1 s (hidden tabs stay paused).
  Measured on XR1710G: ~0.07 s CPU per status (~1% of total 4-core CPU at 2 s
  polling); CPU zones 58–61°C / 65–69°C under light load vs 95°C hot trip
  (the 127.9°C `nct7802 temp2` reading is an unconnected/faulted channel).
  Package post-install/post-upgrade hooks now clear the LuCI menu cache and
  reload rpcd, so the XRSense entry appears immediately in LuCI.
- LuCI plugin `1.0.1`: long-running resource and robustness fixes — cached
  module sha256 and AP interface name (no repeated flash reads / `iw dev` scans),
  status no longer mounts debugfs, capture is mutually exclusive, large dumps
  stream base64 without execve argument limits, browser state drops per-MAC
  entries for left clients, uses a monotonic clock for presence timing and
  pauses polling while the tab is hidden. Runtime state stays under
  `/tmp/xrsense/` and is cleared on reboot; nothing is written to flash or logs.

## [1.0.0] - 2026-12-17

### Added

- FastAPI + SQLite + NumPy backend: SSH link-telemetry collector (T0, read-only),
  synthetic simulator, replay collector, DSP features, baseline noise
  calibration, motion/presence/zone detectors, kNN classifier with time-block
  holdout evaluation, REST/WebSocket API and CLI.
- Zero-dependency Web console with six views: Overview, Live Signal, Rooms &
  Localization, Events, Data & Replay, System Settings.
- MT7996 spectrum IQ kernel patch (T1) rebased to mt76 `0936617d` / kernel
  6.18.60, plus Docker cross-build, vermagic-checked install/rollback scripts
  (copy + reboot), IQ capture script, TLV parser and FFT analyzer.
- Synthetic end-to-end self-test (`SELFTEST PASS`) and 27 pytest tests,
  including a 40-second real quiet-room fixture with anonymized MAC addresses.
- Privacy-conscious docs, upstream attribution (`NOTICE`), MIT license,
  contribution/security/conduct guides, CI workflow and issue templates.

### Verified

- Router module installed on a reference XR1710G (kernel 6.18.60) after
  explicit authorization; `spectrum_*` debugfs nodes present; real IQ captures
  (5 GHz / 20 MHz / 256 and 2048 samples × 4 frames, no dropped frames).
- Pre-release privacy cleanup: personal LAN/SSID details removed from docs
  and defaults; fixture MACs replaced with locally administered placeholders;
  screenshot cropped and metadata stripped before publication.
