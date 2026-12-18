import math

import numpy as np
import pytest

from xrs.classifier import ZoneModel
from xrs.detectors import MotionEstimator, PresenceTracker, ZoneTracker, spectrogram


def _samples(ts, ack, sig, rx=432.3, inactive=10.0, mac="aa:bb:cc:dd:ee:01"):
    return [{
        "ts": ts, "station": mac, "signal": sig, "signal_avg": sig,
        "ack": ack, "ack_avg": ack, "rx_kbps": rx, "tx_kbps": rx,
        "inactive_ms": inactive, "tx_retries": 0, "tx_packets": 100,
        "tx_failed": 0, "rx_packets": 100, "tx_bytes": 0, "rx_bytes": 0,
        "connected_s": 10.0, "source": "test",
    }]


def test_motion_estimator_quiet_then_motion():
    rng = np.random.default_rng(1)
    est = MotionEstimator()
    t = 100.0
    quiet = []
    for i in range(100):  # 10s quiet
        s = _samples(t, -55.0, -56.0)
        quiet.append(est.update(s, t)["motion"])
        t += 0.1
    assert np.median(quiet[-40:]) < 0.2, quiet[-10:]

    moving = []
    for i in range(40):  # 4s of strong fluctuation
        s = _samples(t, -55.0 + rng.choice([-3.0, 0.0, 3.0]), -56.0 + rng.choice([-2.5, 2.5]))
        moving.append(est.update(s, t)["motion"])
        t += 0.1
    assert max(moving) > 1.0
    assert moving[-1] > 0.8


def test_motion_estimator_warmup_flag():
    est = MotionEstimator(warmup_s=2.0)
    t = 50.0
    for i in range(5):
        out = est.update(_samples(t, -55.0, -56.0), t)
        assert out["warming"] is True
        t += 0.1
    for i in range(25):
        out = est.update(_samples(t, -55.0, -56.0), t)
        t += 0.1
    assert out["warming"] is False


def test_motion_estimator_ignores_sleeping_station():
    est = MotionEstimator()
    t = 200.0
    for i in range(10):
        est.update(_samples(t, -55.0, -56.0, inactive=100.0), t)
        t += 0.1
    out = est.update(_samples(t, -40.0, -40.0, inactive=9000.0), t)
    assert out["active_stations"] == []
    assert out["instant"] == 0.0


def test_motion_estimator_calibrated_scale_reduces_noise():
    rng = np.random.default_rng(2)
    t = 300.0
    seq = []
    for i in range(60):
        ack = -55.0 + rng.integers(-2, 3)
        seq.append((t, float(ack)))
        t += 0.1
    e1 = MotionEstimator()
    v1 = []
    for ts, ack in seq:
        v1.append(e1.update(_samples(ts, ack, ack), ts)["motion"])
    e2 = MotionEstimator(scales={"aa:bb:cc:dd:ee:01": (4.0, 4.0)})
    v2 = []
    for ts, ack in seq:
        v2.append(e2.update(_samples(ts, ack, ack), ts)["motion"])
    assert np.median(v2[-30:]) < np.median(v1[-30:])


def test_presence_tracker_hysteresis():
    p = PresenceTracker(enter_th=1.0, exit_th=0.35, enter_s=1.5, exit_s=10.0)
    t = 0.0
    # brief spike shorter than enter_s must not trigger
    assert p.update(0.0, 2.0) is None
    assert p.update(0.5, 2.0) is None
    assert p.update(1.0, 0.1) is None
    # sustained motion triggers enter
    trans = []
    for i in range(25):
        t = 2.0 + i * 0.1
        trans.append(p.update(t, 1.5))
    assert "enter" in trans and p.presence is True
    enter_ts = 2.0 + trans.index("enter") * 0.1
    assert enter_ts == pytest.approx(3.5, abs=0.11)
    # small motion keeps it alive
    for i in range(50):
        assert p.update(t + 0.1 * (i + 1), 0.5) is None
    t = t + 5.0
    # quiet: after exit_s without motion -> exit
    exits = []
    for i in range(120):
        exits.append(p.update(t + 0.1 * (i + 1), 0.1))
    assert "exit" in exits and p.presence is False


def _ws(sig):
    return _samples(0.0, -55.0, sig)[0]


def test_spectrogram_detects_breathing_frequency():
    fs = 10.0
    n = int(30 * fs)
    t = np.arange(n) / fs
    rng = np.random.default_rng(0)
    x = 0.5 * np.sin(2 * np.pi * 0.4 * t) + 0.01 * rng.standard_normal(n)
    res = spectrogram(list(t), list(x), fs=fs, win_s=6.0, hop_s=0.5)
    freqs = np.asarray(res["freqs"])
    P = np.asarray(res["power_db"])
    assert P.ndim == 2 and P.shape[1] == len(freqs)
    peak_f = freqs[np.argmax(P.mean(axis=0))]
    assert abs(peak_f - 0.4) < 0.12


def test_spectrogram_handles_short_input():
    res = spectrogram([0.0, 0.1], [1.0, 2.0])
    assert res["freqs"] == []


class _StubModel:
    def __init__(self, seq):
        self.seq = list(seq)
        self.i = 0

    def predict(self, vec):
        lab, conf = self.seq[min(self.i, len(self.seq) - 1)]
        self.i += 1
        return {"label": lab, "confidence": conf, "probs": {lab: conf}, "margin": conf}


def test_zone_tracker_requires_stability():
    zt = ZoneTracker(model=_StubModel([("zoneA", 0.9), ("zoneB", 0.8), ("zoneB", 0.8)]),
                     window_s=1.0, hop_s=0.1, min_conf=0.5, stable_n=2)
    samples = [_ws(-55.0 + i * 0.1) for i in range(20)]
    samples = [dict(s, ts=i * 0.1) for i, s in enumerate(samples)]
    res = []
    t = 0.5
    for _ in range(3):
        res.append(zt.step(t, samples, True, ["zoneA", "zoneB"]))
        t += 0.2
    assert res[0] is None  # first vote is pending only
    assert zt.current == "zoneB"
    assert res[2] == "zone_change"
    # leaving presence clears zone
    assert zt.step(t + 1.0, samples, False, ["zoneA", "zoneB"]) == "zone_change"
    assert zt.current is None


def test_zone_tracker_low_confidence_goes_stale():
    zt = ZoneTracker(model=_StubModel([("zoneA", 0.9), ("zoneA", 0.9), ("zoneB", 0.2), ("zoneB", 0.2)]),
                     window_s=1.0, hop_s=0.1, min_conf=0.5, stable_n=2, stale_after_s=1.0)
    samples = [dict(_ws(-55.0), ts=i * 0.1) for i in range(20)]
    t = 0.5
    for _ in range(2):
        zt.step(t, samples, True, ["zoneA", "zoneB"])
        t += 0.2
    assert zt.current == "zoneA"
    zt.step(t, samples, True, ["zoneA", "zoneB"])
    t += 1.5
    r = zt.step(t, samples, True, ["zoneA", "zoneB"])
    assert r == "zone_change" and zt.current is None


def test_motion_estimator_empty_batches_decay_and_prune():
    rng = np.random.default_rng(3)
    est = MotionEstimator()
    t = 500.0
    for i in range(100):
        est.update(_samples(t, -55.0, -56.0), t)
        t += 0.1
    for i in range(30):
        ack = -55.0 + rng.choice([-3.0, 3.0])
        est.update(_samples(t, ack, -56.0 + rng.choice([-2.0, 2.0])), t)
        t += 0.1
    assert est.last_station_z
    for i in range(60):  # 6 s of empty batches
        out = est.update([], t)
        t += 0.1
    assert out["motion"] < 0.5
    assert out["active_stations"] == []
    assert est.st == {} and est.last_station_z == {}
