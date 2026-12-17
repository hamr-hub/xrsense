"""Parser and analysis for MT7996 spectrum IQ capture dumps (T1 path).

Binary layout (from the mt76 RFC v2 spectrum patch, struct
mt7996_spectrum_capture, __packed, little-endian host fields):

    u8  tlv.type            (MT7996_SPECTRUM_CAPTURE_TYPE = 5)
    be16 tlv.length         (bytes after this 3-byte header)
    u8  adc_bits
    le32 seq
    le64 timestamp          (ns since boot)
    le32 capture_node
    le32 center_freq_mhz
    le16 bandwidth_mhz
    le16 samplerate_mhz
    le16 gain_mb
    u8  band
    u8  rsv
    { le32 i, le32 q } * n_samples
"""
from __future__ import annotations

import struct
from dataclasses import dataclass

import numpy as np

MT7996_SPECTRUM_CAPTURE_TYPE = 5
_BODY = struct.Struct("<B I Q I I H H H B B")  # adc_bits, seq, ts, node, freq, bw, sr, gain, band, rsv
_HEADER_SIZE = 3 + _BODY.size  # 3-byte TLV header + 29-byte body = 32


@dataclass
class SpectrumCapture:
    type: int
    length: int
    adc_bits: int
    seq: int
    timestamp_ns: int
    capture_node: int
    center_freq_mhz: int
    bandwidth_mhz: int
    samplerate_mhz: int
    gain_mb: int
    band: int
    iq: np.ndarray  # complex64, length n_samples

    def meta(self) -> dict:
        return {
            "seq": self.seq, "timestamp_ns": self.timestamp_ns,
            "capture_node": hex(self.capture_node),
            "center_freq_mhz": self.center_freq_mhz,
            "bandwidth_mhz": self.bandwidth_mhz,
            "samplerate_mhz": self.samplerate_mhz,
            "gain_mb": self.gain_mb, "band": self.band, "adc_bits": self.adc_bits,
            "n_samples": int(self.iq.size),
        }


def parse_tlv_stream(data: bytes) -> list[SpectrumCapture | dict]:
    """Parse concatenated relay TLV records. Unknown types are returned as dicts."""
    out: list[SpectrumCapture | dict] = []
    off = 0
    n = len(data)
    while off + 3 <= n:
        typ = data[off]
        length = struct.unpack_from(">H", data, off + 1)[0]
        if off + 3 + length > n:
            break
        payload = data[off + 3: off + 3 + length]
        if typ == MT7996_SPECTRUM_CAPTURE_TYPE and length >= _BODY.size:
            (adc_bits, seq, timestamp_ns, capture_node, center_freq_mhz,
             bandwidth_mhz, samplerate_mhz, gain_mb, band, _rsv) = _BODY.unpack_from(data, off + 3)
            n_samples = (length - _BODY.size) // 8
            arr = np.frombuffer(payload, dtype="<i4", offset=_BODY.size,
                                count=n_samples * 2).astype(np.float32)
            iq = (arr[0::2] + 1j * arr[1::2]).astype(np.complex64)
            out.append(SpectrumCapture(
                type=typ, length=length, adc_bits=adc_bits, seq=seq,
                timestamp_ns=timestamp_ns, capture_node=capture_node,
                center_freq_mhz=center_freq_mhz, bandwidth_mhz=bandwidth_mhz,
                samplerate_mhz=samplerate_mhz, gain_mb=gain_mb, band=band, iq=iq))
        else:
            out.append({"type": typ, "length": length})
        off += 3 + length
    return out


def fft_power_db(iq: np.ndarray, nfft: int | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Hann-windowed power spectrum in dB, fftshifted. Returns (freq_bins, power_db)."""
    n = iq.size
    if n == 0:
        return np.array([]), np.array([])
    nfft = int(nfft or max(256, 1 << int(np.ceil(np.log2(n)))))
    win = np.hanning(n)
    spec = np.fft.fftshift(np.fft.fft(iq * win, nfft))
    p = (np.abs(spec) ** 2) / (np.sum(win ** 2) + 1e-12)
    db = 10.0 * np.log10(p + 1e-12)
    k = np.arange(nfft) - nfft // 2
    return k / nfft, db


def analyze_captures(caps: list[SpectrumCapture]) -> dict:
    """Aggregate spectrum + temporal dynamics across consecutive captures."""
    caps = [c for c in caps if isinstance(c, SpectrumCapture) and c.iq.size > 0]
    if not caps:
        return {"n_captures": 0}
    # use a fixed nfft for all captures
    nmin = min(c.iq.size for c in caps)
    nfft = max(64, 1 << int(np.floor(np.log2(max(64, nmin)))))
    P = []
    for c in caps:
        k, db = fft_power_db(c.iq[:nmin], nfft=nfft)
        P.append(db)
    P = np.asarray(P)  # (n_caps, n_freq)
    Pn = P - np.max(P, axis=1, keepdims=True)
    mean_spec = Pn.mean(axis=0)
    dyn = Pn - mean_spec
    # Dynamics are measured on occupied bins only: near the noise floor the ADC
    # quantisation error fluctuates by several dB from capture to capture even
    # for a perfectly static signal, which would dominate an unmasked std.
    occ = mean_spec >= (float(np.max(mean_spec)) - 30.0)
    if not np.any(occ):
        occ = np.ones(mean_spec.shape, dtype=bool)
    # motion indicator: temporal std of normalised spectrum (dB), 0 = perfectly static
    dyn_std = float(np.std(dyn[:, occ]))
    # band energy features after removing the noise floor (10th percentile)
    floor = np.percentile(mean_spec, 10)
    sig = np.clip(mean_spec - floor, 0, None)
    half = sig.size // 2
    feats = {
        "mean_power_db": round(float(np.mean(P)), 2),
        "peak_power_db": round(float(np.max(P)), 2),
        "noise_floor_db": round(float(floor), 2),
        "dyn_std_db": round(dyn_std, 3),
        "center_energy": round(float(np.sum(sig[max(0, half - sig.size // 8): half + sig.size // 8])
                                      / (np.sum(sig) + 1e-9)), 4),
        "left_energy": round(float(np.sum(sig[:half]) / (np.sum(sig) + 1e-9)), 4),
        "right_energy": round(float(np.sum(sig[half:]) / (np.sum(sig) + 1e-9)), 4),
    }
    first = caps[0]
    sr = float(first.samplerate_mhz or first.bandwidth_mhz * 2 or 20.0)
    freqs_mhz = [round(float(f * sr), 3) for f in k]
    return {
        "n_captures": len(caps),
        "seq_range": [caps[0].seq, caps[-1].seq],
        "dropped": int(max(0, caps[-1].seq - caps[0].seq + 1 - len(caps))),
        "meta": first.meta(),
        "freqs_mhz": freqs_mhz,
        "mean_spectrum_db": [round(float(v), 2) for v in mean_spec],
        "dyn_std_db": dyn_std,
        "features": feats,
        "traces": [{
            "seq": c.seq, "timestamp_ns": c.timestamp_ns,
            "total_power_db": round(float(10 * np.log10(np.mean(np.abs(c.iq) ** 2) + 1e-12)), 2),
            "dyn_db": round(float(np.std(dyn[i, occ])) if len(caps) > 1 else 0.0, 3),
        } for i, c in enumerate(caps)],
    }


def load_dump(path: str) -> list:
    with open(path, "rb") as f:
        return parse_tlv_stream(f.read())
