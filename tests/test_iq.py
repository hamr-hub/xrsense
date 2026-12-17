import json
import os
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from xrs.iq import (
    MT7996_SPECTRUM_CAPTURE_TYPE,
    SpectrumCapture,
    analyze_captures,
    fft_power_db,
    parse_tlv_stream,
)


def make_capture(seq=0, n=256, ts=123456789, freq=5180, bw=20, sr=40, gain=1200,
                 amp=1000.0, phase=0.0, tone_bin=10):
    t = np.arange(n)
    iq = amp * np.exp(1j * (2 * np.pi * tone_bin * t / n + phase))
    body = struct.pack("<B I Q I I H H H B B", 14, seq, ts, 0x10504000, freq, bw, sr, gain, 0, 0)
    payload = body + np.round(iq.real).astype("<i4").tobytes() + np.round(iq.imag).astype("<i4").tobytes()
    # interleave I,Q properly
    inter = np.empty(2 * n, dtype="<i4")
    inter[0::2] = np.round(iq.real).astype("<i4")
    inter[1::2] = np.round(iq.imag).astype("<i4")
    payload = body + inter.tobytes()
    return struct.pack("<B", MT7996_SPECTRUM_CAPTURE_TYPE) + struct.pack(">H", len(payload)) + payload


def test_parse_roundtrip():
    data = make_capture(seq=3, n=128)
    caps = parse_tlv_stream(data)
    assert len(caps) == 1
    c = caps[0]
    assert isinstance(c, SpectrumCapture)
    assert c.seq == 3 and c.bandwidth_mhz == 20 and c.samplerate_mhz == 40
    assert c.center_freq_mhz == 5180 and c.gain_mb == 1200 and c.adc_bits == 14
    assert c.band == 0 and c.capture_node == 0x10504000
    assert c.iq.size == 128
    assert c.iq.dtype == np.complex64


def test_parse_concatenated_and_unknown():
    unknown = struct.pack("<B", 9) + struct.pack(">H", 4) + b"abcd"
    data = unknown + make_capture(seq=1) + make_capture(seq=2) + b"\x05\x00"  # truncated tail
    caps = parse_tlv_stream(data)
    assert len(caps) == 3
    assert isinstance(caps[0], dict) and caps[0]["type"] == 9
    assert caps[1].seq == 1 and caps[2].seq == 2


def test_fft_finds_tone():
    c = parse_tlv_stream(make_capture(n=256, tone_bin=20))[0]
    freqs, db = fft_power_db(c.iq, nfft=256)
    # normalized bin frequency * sr(40MHz) = 3.125 MHz
    assert len(freqs) == 256 and len(db) == 256
    # power is symmetric around center; peak should sit at +- 20/256
    k = int(np.argmax(db))
    assert abs(abs(freqs[k]) - 20 / 256) < 1e-6


def test_analyze_captures_static_vs_dynamic():
    static = [parse_tlv_stream(make_capture(seq=i, n=128, phase=0.3 * i))[0] for i in range(10)]
    res_s = analyze_captures(static)
    assert res_s["n_captures"] == 10
    assert res_s["dropped"] == 0
    assert res_s["features"]["dyn_std_db"] < 0.05
    # changing tone bin between captures → dynamic spectrum
    dyn = []
    for i in range(10):
        tone = 5 + (i % 5) * 10
        dyn.append(parse_tlv_stream(make_capture(seq=i, n=128, tone_bin=tone))[0])
    res_d = analyze_captures(dyn)
    assert res_d["features"]["dyn_std_db"] > res_s["features"]["dyn_std_db"]
    assert len(res_d["freqs_mhz"]) == 128
    assert len(res_d["traces"]) == 10


def test_analyze_empty():
    assert analyze_captures([]) == {"n_captures": 0}


def test_cli_iq_analyze_2048_dump_is_valid_json():
    """Large spectrum output must stay valid JSON (no truncation)."""
    root = Path(__file__).resolve().parents[1]
    dump = root / "examples" / "iq" / "iq-live-5g-20m-2048.dump"
    out = subprocess.check_output(
        [sys.executable, "-m", "xrs.cli", "iq-analyze", str(dump)],
        cwd=root,
        env={**os.environ, "PYTHONPATH": str(root / "backend")},
        text=True,
    )
    res = json.loads(out)
    assert res["n_captures"] == 4
    assert res["dropped"] == 0
    assert len(res["mean_spectrum_db"]) == 2048
    assert len(res["freqs_mhz"]) == 2048
    assert res["meta"]["n_samples"] == 2048
