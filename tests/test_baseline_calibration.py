import json
import pathlib
import statistics
import time
from collections import defaultdict

import pytest

import xrs.config as cfg
from xrs.db import Database
from xrs.detectors import MotionEstimator
from xrs.pipeline import SensePipeline

FIXTURE = pathlib.Path(__file__).parent / "fixtures" / "live_quiet_40s.jsonl"


def test_baseline_motion_scales_from_real_quiet_fixture(tmp_path):
    """Empty-baseline replay of the real 40 s router capture must yield scales
    that push the quiet-room motion index below the default exit threshold."""
    rows = []
    for line in FIXTURE.read_text().splitlines():
        try:
            r = json.loads(line)
        except Exception:
            continue
        if not r.get("_meta"):
            rows.append(r)
    t_max = max(r["ts"] for r in rows)
    shift = (time.time() - 50.0) - t_max
    for r in rows:
        r["ts"] += shift
    t0 = min(r["ts"] for r in rows)
    t1 = max(r["ts"] for r in rows)

    db = Database(str(tmp_path / "t.db"))
    db.insert_samples(rows)
    cid = db.create_calibration("empty", None, "", "live", started=t0)
    db.finish_calibration(cid, ended=t1)
    s = cfg.Settings()
    s.source = "idle"
    p = SensePipeline(s, db)
    scales = p._baseline_motion_scales([{"calib_id": cid, "label": "empty"}])
    assert scales, "expected scales for the active station"
    # the quiet active station showed a ~0.9 uncalibrated motion floor
    active = "02:00:00:00:00:02"
    assert scales[active][0] > 1.5

    by_ts = defaultdict(list)
    for r in rows:
        by_ts[round(r["ts"], 2)].append(r)
    est = MotionEstimator(scales={k: tuple(v) for k, v in scales.items()})
    vals = [est.update(by_ts[t], t)["motion"] for t in sorted(by_ts)]
    assert statistics.median(vals[len(vals) // 2:]) < 0.5
    db.close()
