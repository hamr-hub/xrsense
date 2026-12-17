"""Windowed feature extraction shared by calibration and runtime zone models."""
from __future__ import annotations

import math
from typing import Iterable

import numpy as np

# per-station feature vector layout (order matters; persisted in models)
STATION_FEATURES = [
    "ack_med", "ack_std", "sig_med", "sig_std",
    "logrx_med", "logrx_std", "rx_switch", "retry_rate", "inactive_med",
]
FEATURE_DIM_PER_STATION = len(STATION_FEATURES) + 1  # + present flag
MIN_WINDOW_SAMPLES = 5


def _col(samples: list[dict], key: str) -> np.ndarray:
    vals = [s.get(key) for s in samples if s.get(key) is not None]
    return np.asarray(vals, dtype=np.float64) if vals else np.empty(0)


def station_feature_vector(samples: list[dict]) -> list[float] | None:
    """Compute the per-station feature vector for one time window."""
    if len(samples) < MIN_WINDOW_SAMPLES:
        return None
    ack = _col(samples, "ack_avg")
    if ack.size == 0:
        ack = _col(samples, "ack")
    sig = _col(samples, "signal_avg")
    if sig.size == 0:
        sig = _col(samples, "signal")
    rx = _col(samples, "rx_kbps")
    if ack.size == 0 or sig.size == 0:
        return None
    logrx = np.log2(np.maximum(rx, 1.0)) if rx.size else np.array([0.0])
    rx_switch = 0.0
    if rx.size >= 2:
        rx_switch = float(np.mean(np.abs(np.diff(rx)) > 1e-6))
    retry_rate = 0.0
    txp = _col(samples, "tx_packets")
    txr = _col(samples, "tx_retries")
    if txp.size >= 2 and txr.size >= 2:
        d_p = txp[-1] - txp[0]
        d_r = txr[-1] - txr[0]
        if d_p > 0 and d_r >= 0:
            retry_rate = min(1.0, d_r / d_p)
    inactive = _col(samples, "inactive_ms")
    return [
        float(np.median(ack)), float(np.std(ack)),
        float(np.median(sig)), float(np.std(sig)),
        float(np.median(logrx)), float(np.std(logrx)),
        rx_switch, retry_rate,
        float(np.median(inactive)) if inactive.size else 0.0,
    ]


def window_by_station(samples: list[dict], t_start: float, t_end: float) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for s in samples:
        if t_start <= s["ts"] <= t_end:
            out.setdefault(s["station"], []).append(s)
    return out


def extract_window(samples: Iterable[dict], t_start: float, t_end: float) -> dict[str, list[float]]:
    """Return {station: feature_vector} for samples inside [t_start, t_end]."""
    by_st: dict[str, list[dict]] = {}
    for s in samples:
        if t_start <= s["ts"] <= t_end:
            by_st.setdefault(s["station"], []).append(s)
    res: dict[str, list[float]] = {}
    for st, rows in by_st.items():
        vec = station_feature_vector(rows)
        if vec is not None:
            res[st] = vec
    return res


def assemble_matrix(rows: list[dict], stations: list[str]) -> tuple[np.ndarray, list[str], list[dict]]:
    """Turn stored feature payloads into a fixed-length design matrix.

    Each row is {"vector": {station: [9 features]}, "label": str, ...}.
    Layout per station: 9 features + present flag.
    """
    labels, kept = [], []
    mat = np.zeros((len(rows), len(stations) * FEATURE_DIM_PER_STATION), dtype=np.float64)
    for i, r in enumerate(rows):
        vec = r.get("vector") or {}
        for j, st in enumerate(stations):
            off = j * FEATURE_DIM_PER_STATION
            f = vec.get(st)
            if f is None or len(f) != len(STATION_FEATURES):
                mat[i, off + len(STATION_FEATURES)] = 0.0
                continue
            mat[i, off:off + len(STATION_FEATURES)] = np.asarray(f, dtype=np.float64)
            mat[i, off + len(STATION_FEATURES)] = 1.0
        labels.append(r.get("label") or "unknown")
        kept.append(r)
    return mat, labels, kept


def feature_layout(stations: list[str]) -> list[str]:
    names: list[str] = []
    for st in stations:
        for f in STATION_FEATURES:
            names.append(f"{st[-5:]}:{f}")
        names.append(f"{st[-5:]}:present")
    return names


def _log2(x: float) -> float:
    return math.log2(max(x, 1.0))
