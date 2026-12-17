# Test fixture provenance

`live_quiet_40s.jsonl` is a 40-second real capture of read-only link telemetry
(`iw station dump` samples at ~10 Hz) from an XR1710G router in a quiet room,
used to regression-test baseline motion noise calibration and motion-scale
behavior (`tests/test_baseline_calibration.py`, `tests/test_collectors.py`).

Privacy treatment before publication:

- Both station MAC addresses were replaced with RFC 7042 locally administered
  unicast placeholders: `02:00:00:00:00:01` and `02:00:00:00:00:02`.
- No SSID, BSSID, IP address, hostname or payload content is present; the
  records contain only link statistics (signal/ACK, rates, packet/byte
  counters, inactive time) and timestamps.
- Timestamps and counter values are kept so the calibration test remains
  meaningful; they do not identify a person or device.

License: same as the repository (MIT). If you contribute a fixture, anonymize
all MAC addresses and network identifiers first.
