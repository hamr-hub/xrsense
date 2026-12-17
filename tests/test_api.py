import json
import time

import pytest
from fastapi.testclient import TestClient

import xrs.config as cfg
import xrs.pipeline as pl


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg, "ZONES_PATH", tmp_path / "zones.json")
    monkeypatch.setattr(cfg, "CONFIG_PATH", tmp_path / "config.json")
    monkeypatch.setattr(pl, "RECORD_DIR", tmp_path / "recordings")
    from xrs.api import create_app
    from xrs.db import Database
    s = cfg.Settings()
    s.source = "idle"
    s.poll_hz = 10.0
    s.db_hz = 5.0
    s.replay_speed = 20.0
    s.replay_loop = False
    db = Database(str(tmp_path / "t.db"))
    app = create_app(s, db)
    with TestClient(app) as c:
        c.db = db
        c.settings = s
        yield c


def test_health_status_zones(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["ok"] is True
    r = client.get("/api/status")
    assert r.status_code == 200
    st = r.json()
    assert st["source"] == "idle"
    assert st["model_ready"] is False
    r = client.get("/api/zones")
    z = r.json()
    assert len(z["zones"]) == 3
    z["zones"][0]["name"] = "测试区"
    r = client.put("/api/zones", json=z)
    assert r.status_code == 200 and r.json()["ok"]
    assert client.get("/api/zones").json()["zones"][0]["name"] == "测试区"


def test_settings_and_source_switch(client):
    r = client.put("/api/settings", json={"patch": {"presence_exit_s": 12.0}})
    assert r.status_code == 200
    assert r.json()["settings"]["presence_exit_s"] == 12.0
    # connect synthetic source
    r = client.post("/api/source", json={"mode": "synthetic"})
    assert r.status_code == 200
    assert r.json()["status"]["source"] == "synthetic"
    time.sleep(1.5)
    snap = client.get("/api/snapshot").json()
    assert snap["source"] == "synthetic" and snap["synthetic"] is True
    assert len(snap["stations"]) == 2
    assert snap["stations"]["02:00:00:00:00:01"]["ack_avg"] is not None
    # bad source
    assert client.post("/api/source", json={"mode": "nope"}).status_code == 400
    # history has data
    h = client.get("/api/history?seconds=60").json()
    assert len(h["states"]) >= 3
    # spectrogram endpoint
    sg = client.get("/api/spectrogram?seconds=30").json()
    assert sg["metric"] == "ack_avg"


def test_calibration_train_events_and_recording(client, tmp_path):
    client.post("/api/source", json={"mode": "synthetic"})
    time.sleep(0.8)
    r = client.post("/api/calibration/start", json={"label": "zoneA", "zone": "zoneA", "notes": ""})
    assert r.status_code == 200
    # second concurrent calibration rejected
    assert client.post("/api/calibration/start", json={"label": "x"}).status_code == 400
    time.sleep(3.2)
    r = client.post("/api/calibration/stop")
    assert r.status_code == 200
    assert r.json()["result"]["windows"] >= 1
    cals = client.get("/api/calibrations").json()
    assert any(c["label"] == "zoneA" and not c["active"] for c in cals["calibrations"])
    # inject a second class of features to allow training
    rows = client.db.fetch_features()
    assert rows
    extra = []
    for r0 in rows:
        v = {k: list(v2) for k, v2 in r0["vector"].items()}
        for k in v:
            v[k][0] -= 4.0  # shift median ack to separate the class
        extra.append({"ts": r0["ts"] + 100.0, "calib_id": 999, "label": "zoneB",
                      "zone": "zoneB", "source": "synthetic", "vector": v})
    client.db.add_features(extra)
    r = client.post("/api/model/train")
    assert r.status_code == 200
    model = r.json()["model"]
    assert set(model["classes"]) == {"zoneA", "zoneB"}
    assert "accuracy" in model["metrics"]
    assert client.get("/api/model").json()["model"]["classes"] == ["zoneA", "zoneB"]
    # recording
    r = client.post("/api/recording/start", json={"name": "unit_test_rec"})
    assert r.status_code == 200
    time.sleep(1.2)
    r = client.post("/api/recording/stop")
    assert r.status_code == 200
    rec = r.json()["recording"]
    assert rec["n_samples"] > 0
    recs = client.get("/api/recordings").json()
    assert any(x["name"] == "unit_test_rec" for x in recs["recordings"])
    dl = client.get("/api/recordings/unit_test_rec/download")
    assert dl.status_code == 200 and b"_meta" in dl.content
    assert client.post("/api/recording/stop").status_code == 400
    # events list
    ev = client.get("/api/events?limit=50").json()
    assert "events" in ev and "stats" in ev
    # export csv
    csv_r = client.get("/api/export/samples.csv?seconds=120")
    assert csv_r.status_code == 200 and "station" in csv_r.text.splitlines()[0]


def test_replay_source(client, tmp_path):
    rec = tmp_path / "replay.jsonl"
    t0 = time.time() - 5
    with rec.open("w") as f:
        f.write(json.dumps({"_meta": True, "name": "x"}) + "\n")
        for i in range(20):
            for mac in ("02:00:00:00:00:01", "02:00:00:00:00:02"):
                f.write(json.dumps({
                    "ts": t0 + i * 0.1, "source": "live", "station": mac,
                    "signal": -55.0, "signal_avg": -55.0, "ack": -55.0, "ack_avg": -56.0,
                    "inactive_ms": 10.0, "tx_kbps": 432.3, "rx_kbps": 432.3,
                    "tx_nss": 2, "rx_nss": 2, "rx_bw": 160.0, "tx_packets": 100 + i,
                    "tx_retries": 0, "tx_failed": 0, "rx_packets": 100 + i,
                    "tx_bytes": 0, "rx_bytes": 0, "connected_s": 100.0}) + "\n")
    r = client.post("/api/source", json={"mode": "replay", "replay_file": str(rec)})
    assert r.status_code == 200
    time.sleep(1.5)
    snap = client.get("/api/snapshot").json()
    assert snap["source"] == "replay"
    assert len(snap["stations"]) == 2
    # missing replay file rejected
    r = client.post("/api/source", json={"mode": "replay", "replay_file": "/nonexistent.jsonl"})
    assert r.status_code == 400
