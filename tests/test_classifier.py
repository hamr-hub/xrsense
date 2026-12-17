import numpy as np
import pytest

from xrs.classifier import ZoneModel, train_zone_model


def _vec(ack_med, ack_std=0.3, sig_std=0.3, logrx=8.5):
    return [ack_med, ack_std, ack_med + 0.5, sig_std, logrx, 0.2, 0.1, 0.0, 10.0]


def _make_rows():
    rng = np.random.default_rng(3)
    bases = {"empty": -55.0, "zoneA": -52.0, "zoneB": -58.0, "zoneC": -54.5}
    rows = []
    ts = 0.0
    for cal, (label, base) in enumerate(bases.items()):
        for k in range(8):
            ts += 1.0
            noise = rng.normal(0, 0.15)
            rows.append({
                "ts": ts, "calib_id": cal + 1, "label": label,
                "zone": None if label == "empty" else label, "source": "test",
                "vector": {
                    "s1": _vec(base + noise, ack_std=0.3 if label != "empty" else 0.45),
                    "s2": _vec(base + 1.0 - noise),
                },
            })
    return rows


def test_train_and_predict_accuracy():
    rows = _make_rows()
    model = train_zone_model(rows, k=3)
    assert model.classes == ["empty", "zoneA", "zoneB", "zoneC"]
    assert model.stations == ["s1", "s2"]
    m = model.metrics
    assert m["accuracy"] >= 0.85, m
    assert m["macro_f1"] >= 0.85
    assert "confusion" in m and set(m["confusion"].keys()) == set(model.classes)
    assert m["n_total"] == 32
    # predict on a clean zoneB sample
    pred = model.predict({"s1": _vec(-58.0), "s2": _vec(-57.0)})
    assert pred["label"] == "zoneB"
    assert pred["confidence"] > 0.6
    assert "probs" in pred and "margin" in pred
    # roundtrip serialisation
    m2 = ZoneModel.from_dict(model.to_dict())
    assert m2.predict({"s1": _vec(-52.0), "s2": _vec(-51.0)})["label"] == "zoneA"


def test_train_requires_two_classes():
    rows = _make_rows()
    only = [r for r in rows if r["label"] == "zoneA"]
    with pytest.raises(ValueError):
        train_zone_model(only)


def test_train_requires_rows():
    with pytest.raises(ValueError):
        train_zone_model([])


def test_missing_station_gets_zero_and_presence_flag():
    rows = _make_rows()
    for r in rows[:8]:
        r["vector"].pop("s2", None)
    model = train_zone_model(rows, k=3)
    assert model.stations == ["s1", "s2"]
    pred = model.predict({"s1": _vec(-58.0), "s2": _vec(-57.0)})
    assert pred["label"] in model.classes
    # no stations at all still yields a prediction without crashing
    pred2 = model.predict({})
    assert pred2["label"] in model.classes


def test_noise_scales_from_empty_class():
    rows = _make_rows()
    # make empty class noisier (std 1.2) → scale should grow beyond 2.2*1.2≈2.64
    for r in rows:
        if r["label"] == "empty":
            r["vector"]["s1"][1] = 1.2
            r["vector"]["s1"][3] = 1.5
    model = train_zone_model(rows, k=3)
    assert "s1" in model.noise_scales
    s_ack, s_sig = model.noise_scales["s1"]
    assert s_ack == pytest.approx(2.64, abs=0.05)
    assert s_sig == pytest.approx(3.3, abs=0.05)
    # s2 kept default std 0.3 → clamped to 1.0
    assert model.noise_scales["s2"][0] == 1.0
