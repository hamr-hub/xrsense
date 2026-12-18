import time

import numpy as np

import xrs.config as cfg
from xrs.db import Database
from xrs.pipeline import SensePipeline


def _sample(ts, ack, sig, mac="02:00:00:00:00:09"):
    return {
        "ts": ts, "station": mac, "signal": sig, "signal_avg": sig,
        "ack": ack, "ack_avg": ack, "rx_kbps": 432.3, "tx_kbps": 6.0,
        "inactive_ms": 10.0, "tx_retries": 0, "tx_packets": 100,
        "tx_failed": 0, "rx_packets": 100, "tx_bytes": 0, "rx_bytes": 0,
        "connected_s": 10.0, "source": "test",
    }


def test_presence_exits_and_sensing_flags_no_clients_after_disconnect(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    s = cfg.Settings()
    s.source = "idle"
    p = SensePipeline(s, db)
    p.source_name = "live"
    p.source_status = {"connected": True, "last_ok": 1.0}

    t = 1000.0
    rng = np.random.default_rng(7)
    for i in range(100):  # 10 s warm-up with a quiet active station
        p.on_batch([_sample(t, -55.0, -56.0)], ts=t)
        t += 0.1
    for i in range(60):  # 6 s of strong fluctuation -> presence_start
        ack = -55.0 + rng.choice([-3.0, 3.0])
        p.on_batch([_sample(t, ack, -56.0 + rng.choice([-2.5, 2.5]))], ts=t)
        t += 0.1
    assert p.presence.presence is True
    snap = p.last_snapshot
    assert snap["sensing_available"] is True
    assert snap["sensing_reason"] == "ok"

    # All clients disconnect: empty batches must decay motion, expire presence,
    # clear the station map and report "no_clients" (not a confident "empty").
    for i in range(350):  # 35 s
        p.on_batch([], ts=t)
        t += 0.1
    snap = p.last_snapshot
    assert p.presence.presence is False
    assert snap["motion"] < 0.5
    assert snap["stations"] == {}
    assert snap["presence"] is False
    assert snap["sensing_available"] is False
    assert snap["sensing_reason"] == "no_clients"
    db.close()
