# Spectrum IQ examples

These files were captured on an XR1710G (MT7996AV) with the patched
`mt7996e.ko` (T1, MT7996 spectrum IQ capture via debugfs/relay TLV), using
`firmware/scripts/setup_iq_capture.sh`:

| File | Command on router | Size | Contents |
|---|---|---|---|
| `iq-live-5g-20m.dump` | `sh /tmp/setup_iq_capture.sh 5 20 256 4` | 8,320 B | 4 captures × 256 samples; 5 GHz / 20 MHz / 40 MHz sample rate / gain 9900 mB / 14-bit ADC |
| `iq-live-5g-20m-2048.dump` | `sh /tmp/setup_iq_capture.sh 5 20 2048 4` | 65,664 B | 4 captures × 2048 samples; same band/bandwidth |

Both dumps contain TLV type 5 records with `seq 0..3` and `dropped=0`.
Analysis (`.venv/bin/python -m xrs.cli iq-analyze ...`):

- 256 samples: `mean_power_db=29.8`, `peak_power_db=41.65`,
  `noise_floor_db=-14.84`, `dyn_std_db=5.172`
- 2048 samples: `mean_power_db=34.23`, `peak_power_db=71.83`,
  `noise_floor_db=-21.13`, `dyn_std_db=10.886`

The dumps contain baseband I/Q samples and timing metadata only (no MAC
addresses, SSIDs, payloads or network identifiers). They are provided as
format/parser regression samples and as evidence of real-hardware capture,
not as a calibrated sensing dataset. These are **spectrum magnitude dynamics**,
not CSI phase; claims about human sensing from them require further
measurement and validation.
