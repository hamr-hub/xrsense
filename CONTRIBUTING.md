# Contributing to XRSense

Thanks for helping improve XRSense! This project values reproducible results,
honest claims, privacy, and careful firmware work.

## Development setup

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
scripts/run_tests.sh      # 27 tests, ~10 s
scripts/selftest.sh       # synthetic end-to-end, ~95 s
```

For UI work without hardware: `XRS_SOURCE=synthetic scripts/run_server.sh` and
open `http://127.0.0.1:8765/`.

## What we welcome

- Bug fixes and tests, especially parser/calibration edge cases.
- Documentation improvements, translations, and clearer limitations.
- Reproducible measurements on other XR1710G / MT7996 firmwares (include
  kernel version, mt76 commit, vermagic and firmware build id).
- Privacy improvements (e.g. MAC hashing/pseudonymization at ingest).
- New detectors that stay within the honest boundaries in `README.md`; please
  do not claim breathing/heart-rate/fall/identity/continuous tracking without
  strong, reproducible evidence and explicit caveats.

## Privacy checklist (required for fixtures, logs and screenshots)

Before committing or attaching anything:

- Replace real MAC addresses with RFC 7042 locally administered placeholders
  (`02:00:00:00:00:0x`).
- Remove real SSIDs, LAN/WAN IPs, hostnames, usernames, tokens, SSH keys and
  local absolute paths (`/Users/...`, `/home/...`).
- Crop screenshots to the relevant UI area; avoid phone status bars/notifications
  and account names.
- Do not commit `data/` (runtime databases, recordings, config) or
  `firmware/out/` (build artifacts/logs).

## Firmware changes

`firmware/patches/` is sensitive: a bad module can crash or reboot the
router. For any patch/build/install change, please document:

- target kernel version and mt76 commit, and how vermagic was verified;
- that `install_module.sh` and `rollback.sh` still default to dry-run;
- the rollback path (original module backup + reboot) and what was tested on
  real hardware;
- upstream attribution/license headers for any imported code (see `NOTICE`).

Never test firmware changes on a router you do not own or administer, and
warn users that installing a module reboots the device and briefly drops WiFi.

## Pull request process

1. Fork, create a topic branch, keep changes focused.
2. Add/adjust tests for behavior changes. Run `scripts/run_tests.sh` and, for
   pipeline changes, `scripts/selftest.sh`.
3. Update `README.md` / `docs/` if behavior, defaults or limitations change.
4. Ensure no secrets/PII are included (`git diff --cached` review).
5. Open a PR describing motivation, approach, verification evidence, and any
   known limitations. Screenshots/GIFs are welcome if cropped and redacted.

By contributing you agree that your contributions are licensed under the
repository's MIT License (and that firmware patch contributions keep their
compatible upstream licenses/attribution).

## Reporting bugs and ideas

Use the GitHub issue templates. For setup questions include: OS, Python
version, source mode (`live`/`synthetic`/`replay`), and relevant sanitized
logs. For hardware questions include router model, OpenWrt/ImmortalWrt build,
kernel version (`uname -r`), and `vermagic` from the module.
