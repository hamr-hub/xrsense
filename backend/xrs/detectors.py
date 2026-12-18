"""Motion index, presence state machine, zone tracking and spectrogram helpers."""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field

import numpy as np

from .classifier import ZoneModel
from .features import extract_window


# --------------------------------------------------------------------------
# Motion index (T0: derived from per-station link telemetry fluctuations)
# --------------------------------------------------------------------------
class MotionEstimator:
    """EWMA-based high-pass fluctuation index, normalised per metric.

    Robust to integer-dBm quantisation and to sleeping stations: only stations
    that recently exchanged frames contribute.  The noisy per-frame `signal`
    field is ignored; `ack_avg` (average ACK RSSI) and `signal_avg` are the
    primary T0 observables because they are smoothed by the firmware.
    Noise scales can be calibrated from an "empty" baseline capture.
    """

    W_ACK = 0.6
    W_SIG = 0.4
    W_RX = 0.25
    RX_CAP = 0.8
    DEFAULT_S_ACK = 1.0
    DEFAULT_S_SIG = 1.0
    TAU_SLOW = 8.0
    TAU_FAST = 0.9
    ACTIVE_MS = 5000.0
    WARMUP_S = 5.0

    def __init__(self, scales: dict[str, tuple[float, float]] | None = None,
                 warmup_s: float = WARMUP_S) -> None:
        self.scales: dict[str, tuple[float, float]] = dict(scales or {})
        self.warmup_s = warmup_s
        self.st: dict[str, dict] = {}
        self.fast_z = 0.0
        self.last_ts: float | None = None
        self.first_ts: float | None = None
        self.last_station_z: dict[str, float] = {}
        self.active_stations: list[str] = []

    def reset(self) -> None:
        scales, warm = self.scales, self.warmup_s
        self.__init__(scales=scales, warmup_s=warm)

    def set_scales(self, scales: dict[str, tuple[float, float]]) -> None:
        self.scales = {str(k): (float(v[0]), float(v[1])) for k, v in (scales or {}).items()}

    def _station_update(self, s: dict, dt: float, ts: float) -> tuple[float, bool]:
        mac = s["station"]
        ack = s.get("ack_avg")
        sig = s.get("signal_avg")
        inactive = s.get("inactive_ms")
        s_ack, s_sig = self.scales.get(mac, (self.DEFAULT_S_ACK, self.DEFAULT_S_SIG))
        st = self.st.get(mac)
        if st is None:
            st = {"slow_ack": ack, "slow_sig": sig, "slow_logrx": None,
                  "prev_rx": s.get("rx_kbps"), "prev_ack": ack, "prev_sig": sig,
                  "last_change_ts": ts}
            self.st[mac] = st
        active = True
        if inactive is not None:
            active = inactive < self.ACTIVE_MS
        changed = (ack != st["prev_ack"]) or (sig != st["prev_sig"]) or (
            s.get("rx_kbps") != st["prev_rx"])
        if changed:
            st["last_change_ts"] = ts

        z = 0.0
        if ack is not None and sig is not None:
            if st["slow_ack"] is None:
                st["slow_ack"], st["slow_sig"] = ack, sig
            elif st["slow_sig"] is None:
                st["slow_sig"] = sig
            a_slow = 1.0 - math.exp(-max(dt, 0.01) / self.TAU_SLOW)
            hp_ack = ack - st["slow_ack"]
            hp_sig = sig - st["slow_sig"]
            st["slow_ack"] += a_slow * hp_ack
            st["slow_sig"] += a_slow * hp_sig
            z = self.W_ACK * abs(hp_ack) / max(0.3, s_ack) + \
                self.W_SIG * abs(hp_sig) / max(0.3, s_sig)
            rx = s.get("rx_kbps")
            if rx and rx > 0:
                lrx = math.log2(rx)
                if st["slow_logrx"] is None:
                    st["slow_logrx"] = lrx
                hp_rx = lrx - st["slow_logrx"]
                st["slow_logrx"] += a_slow * hp_rx
                z += self.W_RX * min(self.RX_CAP, abs(hp_rx))
            z = min(6.0, max(0.0, z))
        st["prev_ack"], st["prev_sig"] = ack, sig
        st["prev_rx"] = s.get("rx_kbps")
        return (z if active else 0.0), active

    def update(self, samples: list[dict], ts: float) -> dict:
        if self.first_ts is None:
            self.first_ts = ts
        warming = (ts - self.first_ts) < self.warmup_s
        dt = 0.1 if self.last_ts is None else max(0.01, min(2.0, ts - self.last_ts))
        self.last_ts = ts
        zs: list[float] = []
        active_list: list[str] = []
        present: set[str] = set()
        for s in samples:
            z, active = self._station_update(s, dt, ts)
            mac = s["station"]
            present.add(mac)
            self.last_station_z[mac] = round(z, 3)
            if active:
                zs.append(z)
                active_list.append(mac)
        # Drop per-station state for clients that disappeared from the dump.
        for mac in list(self.st):
            if mac not in present:
                self.st.pop(mac, None)
        for mac in list(self.last_station_z):
            if mac not in present:
                self.last_station_z.pop(mac, None)
        self.active_stations = active_list
        inst = float(np.mean(zs)) if zs else 0.0
        if warming:
            # let the fast state settle to the environment during warm-up
            self.fast_z = inst
        else:
            a_fast = 1.0 - math.exp(-dt / self.TAU_FAST)
            self.fast_z += a_fast * (inst - self.fast_z)
        return {
            "motion": round(float(self.fast_z), 3),
            "instant": round(inst, 3),
            "warming": warming,
            "station_z": dict(self.last_station_z),
            "active_stations": list(active_list),
        }


# --------------------------------------------------------------------------
# Presence state machine with hysteresis
# --------------------------------------------------------------------------
class PresenceTracker:
    def __init__(self, enter_th: float = 1.0, exit_th: float = 0.35,
                 enter_s: float = 1.5, exit_s: float = 30.0):
        self.enter_th = enter_th
        self.exit_th = exit_th
        self.enter_s = enter_s
        self.exit_s = exit_s
        self.presence = False
        self.since = 0.0
        self._enter_candidate_ts: float | None = None
        self.last_activity_ts: float = 0.0

    def reset(self) -> None:
        self.presence = False
        self.since = 0.0
        self._enter_candidate_ts = None
        self.last_activity_ts = 0.0

    def update(self, ts: float, motion: float) -> str | None:
        """Return 'enter' / 'exit' on state transition, else None."""
        if not self.presence:
            if motion > self.enter_th:
                if self._enter_candidate_ts is None:
                    self._enter_candidate_ts = ts
                elif ts - self._enter_candidate_ts >= self.enter_s:
                    self.presence = True
                    self.since = ts
                    self.last_activity_ts = ts
                    self._enter_candidate_ts = None
                    return "enter"
            else:
                self._enter_candidate_ts = None
        else:
            if motion > self.exit_th:
                self.last_activity_ts = ts
            if ts - self.last_activity_ts >= self.exit_s:
                self.presence = False
                self.since = ts
                return "exit"
        return None


# --------------------------------------------------------------------------
# Zone tracking (temporal stabilisation of classifier predictions)
# --------------------------------------------------------------------------
@dataclass
class ZoneTracker:
    model: ZoneModel | None = None
    window_s: float = 2.5
    hop_s: float = 1.25
    min_conf: float = 0.55
    stable_n: int = 2

    current: str | None = None
    confidence: float = 0.0
    last_update_ts: float = 0.0
    last_valid_ts: float = 0.0
    pending: str | None = None
    pending_count: int = 0
    last_probs: dict = field(default_factory=dict)
    last_error: str | None = None
    stale_after_s: float = 8.0

    def reset(self) -> None:
        self.current = None
        self.confidence = 0.0
        self.last_update_ts = 0.0
        self.last_valid_ts = 0.0
        self.pending = None
        self.pending_count = 0
        self.last_probs = {}
        self.last_error = None

    def step(self, ts: float, samples: list[dict], presence: bool,
             zone_ids: list[str]) -> str | None:
        """Advance tracker if hop elapsed. Returns 'zone_change' on change."""
        if self.model is None:
            return None
        if ts - self.last_update_ts < self.hop_s:
            return None
        self.last_update_ts = ts
        if not presence:
            changed = self.current is not None
            self.current = None
            self.confidence = 0.0
            self.pending, self.pending_count = None, 0
            self.last_probs = {}
            return "zone_change" if changed else None
        vec = extract_window(samples, ts - self.window_s, ts)
        if not vec:
            return None
        try:
            pred = self.model.predict(vec)
        except Exception as exc:  # noqa: BLE001
            self.last_error = str(exc)
            return None
        self.last_error = None
        self.last_probs = pred["probs"]
        label, conf = pred["label"], pred["confidence"]
        if conf >= self.min_conf and label in zone_ids:
            self.last_valid_ts = ts
            self.confidence = round(conf, 3)
            if label != self.current:
                if self.pending == label:
                    self.pending_count += 1
                else:
                    self.pending, self.pending_count = label, 1
                if self.pending_count >= self.stable_n:
                    self.current = label
                    self.pending, self.pending_count = None, 0
                    return "zone_change"
        else:
            # low confidence / empty class
            if ts - self.last_valid_ts > self.stale_after_s and self.current is not None:
                self.current = None
                self.confidence = 0.0
                return "zone_change"
            self.confidence = round(conf, 3)
        return None


# --------------------------------------------------------------------------
# Spectrogram helper (for /api/spectrogram and analysis)
# --------------------------------------------------------------------------
def spectrogram(ts: list[float], values: list[float], fs: float = 10.0,
                win_s: float = 2.0, hop_s: float = 0.25) -> dict:
    """Dynamic-component spectrogram of an irregularly sampled series.

    Removes the slow component (static multipath) with a high-pass filter, then
    computes a Hann-windowed STFT on a uniformly resampled grid.
    """
    if len(ts) < 8 or len(values) < 8:
        return {"freqs": [], "times": [], "power_db": [], "fs": fs}
    t = np.asarray(ts, dtype=np.float64)
    v = np.asarray(values, dtype=np.float64)
    ok = np.isfinite(t) & np.isfinite(v)
    t, v = t[ok], v[ok]
    if t.size < 8 or t[-1] - t[0] < 1.0:
        return {"freqs": [], "times": [], "power_db": [], "fs": fs}
    t0, t1 = t[0], t[-1]
    n = int((t1 - t0) * fs) + 1
    grid = t0 + np.arange(n) / fs
    x = np.interp(grid, t, v)
    # high-pass: subtract 6 s moving average to isolate dynamic multipath
    k = max(3, int(6.0 * fs) | 1)
    if k >= n:
        slow = np.full(n, float(np.mean(x)))
    else:
        kernel = np.ones(k) / k
        slow = np.convolve(x, kernel, mode="same")
    dyn = x - slow
    if np.std(dyn) < 1e-9:
        dyn = x - np.mean(x)
    nperseg = max(8, int(win_s * fs))
    if nperseg > n:
        nperseg = n
    noverlap = max(0, nperseg - max(1, int(hop_s * fs)))
    step = nperseg - noverlap
    win = np.hanning(nperseg)
    frames = []
    times = []
    for start in range(0, n - nperseg + 1, step):
        seg = dyn[start:start + nperseg] * win
        frames.append(np.abs(np.fft.rfft(seg)) ** 2)
        times.append(round((grid[start] + grid[start + nperseg - 1]) / 2 - t1, 2))
    if not frames:
        return {"freqs": [], "times": [], "power_db": [], "fs": fs}
    P = np.asarray(frames)  # (time, freq)
    db = 10.0 * np.log10(P + 1e-12)
    db = db - np.max(db)
    freqs = np.fft.rfftfreq(nperseg, d=1.0 / fs)
    return {
        "fs": fs,
        "freqs": [round(float(f), 3) for f in freqs],
        "times": times,
        "power_db": [[round(float(x), 1) for x in row] for row in db],
    }
