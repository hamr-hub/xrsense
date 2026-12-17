"""End-to-end synthetic acceptance test (no hardware required).

Runs the real pipeline with the synthetic source:
  calibrate (empty + 3 zones, forced states) -> train -> scenario detection -> evaluate.
Every synthetic sample stays flagged source="synthetic".
"""
from __future__ import annotations

import asyncio
import os
import tempfile
import time

from .config import Settings
from .db import Database
from .pipeline import SensePipeline

ZONES = ["zoneA", "zoneB", "zoneC"]


async def run_selftest(speed: float = 1.0, verbose: bool = True) -> bool:
    tmp = tempfile.mkdtemp(prefix="xrs-selftest-")
    s = Settings()
    s.source = "synthetic"
    s.poll_hz = 10.0
    s.db_hz = 5.0
    s.synthetic_dwell_s = 12.0
    s.synthetic_seed = 7
    s.presence_enter_s = 1.2
    s.presence_exit_s = 3.5
    s.motion_exit = 0.5
    s.zone_window_s = 2.0
    s.zone_hop_s = 1.0
    s.zone_min_confidence = 0.5
    s.zone_stable_n = 2
    s.history_keep_hours = 1.0
    db = Database(os.path.join(tmp, "selftest.db"))
    p = SensePipeline(s, db)
    src = None

    def log(msg: str) -> None:
        if verbose:
            print(msg, flush=True)

    ok = True
    try:
        await p.start()
        await asyncio.sleep(0.5)
        src = p.source_obj
        cal_counts = {}
        # ---- calibration: empty baseline, then each zone (walking 2.2s + still 3.8s)
        for label, zone in [("empty", None)] + [(z, z) for z in ZONES]:
            src.force(zone, 0.0)
            p.start_calibration(label, zone, "selftest")
            await asyncio.sleep(2.2)
            if zone is not None:
                src.force(zone, 1.0)
                await asyncio.sleep(1.8)
            src.force(zone, 0.0)
            await asyncio.sleep(2.4)
            res = p.stop_calibration()
            cal_counts[label] = res["windows"]
            log(f"  calibrate {label:6s}: windows={res['windows']} duration={res['duration_s']}s")
            await asyncio.sleep(0.2)
        src.clear_force()
        if min(cal_counts.values()) < 2:
            log(f"FAIL: calibration produced too few windows {cal_counts}")
            return False
        model = p.train_model()
        m = model["metrics"]
        log(f"  model: classes={model['classes']} n={m['n_total']} "
            f"method={m['method']} acc={m['accuracy']} macroF1={m['macro_f1']}")
        log(f"  noise_scales={p.model.noise_scales}")
        if m["accuracy"] < 0.7:
            log(f"FAIL: model accuracy too low ({m['accuracy']})")
            ok = False

        # ---- detection phase: observe one full scenario cycle (empty + 3 zones)
        start_obs = time.time()
        p.presence.reset()
        p.motion.reset()
        p.zone.reset()
        cycle_s = 4 * s.synthetic_dwell_s
        observe_s = cycle_s + 22.0
        rec = []
        t0 = time.time()
        forced_empty = False
        while time.time() - t0 < observe_s:
            await asyncio.sleep(0.25)
            if not forced_empty and time.time() - t0 >= cycle_s:
                # the built-in scenario would start the next cycle (zoneA) here;
                # pin the room empty instead so the presence exit can be observed
                src.force(None, 0.0)
                forced_empty = True
            snap = p.snapshot()
            truth = src.current_truth()
            rec.append({
                "t": time.time() - t0, "origin_t": time.time(),
                "presence": snap["presence"], "zone": snap["zone"],
                "motion": snap["motion"], "conf": snap["zone_confidence"],
                "truth_zone": truth["zone"], "truth_motion": truth["motion"],
                "in_phase": truth["in_phase_s"],
            })
        events = db.list_events(limit=500, since=start_obs - 1.0)
        kinds = [e["kind"] for e in events if e["kind"] in ("presence_start", "presence_end", "zone_change")]
        n_start = kinds.count("presence_start")
        n_end = kinds.count("presence_end")

        occ = [r for r in rec if r["truth_zone"] is not None and r["in_phase"] >= 4.5]
        emp = [r for r in rec if r["truth_zone"] is None and r["in_phase"] >= 18.0]
        occ_recall = sum(1 for r in occ if r["presence"]) / len(occ) if occ else 0.0
        emp_spec = sum(1 for r in emp if not r["presence"]) / len(emp) if emp else 0.0
        zr = [r for r in rec if r["truth_zone"] is not None and r["in_phase"] >= 4.5 and r["presence"]]
        zone_acc = sum(1 for r in zr if r["zone"] == r["truth_zone"]) / len(zr) if zr else 0.0
        zone_known = sum(1 for r in zr if r["zone"] is not None) / len(zr) if zr else 0.0
        if verbose:
            for r in rec[::12]:
                log(f"    t={r['t']:5.1f} mot={r['motion']:.2f} pres={int(r['presence'])} "
                    f"zone={r['zone']} truth={r['truth_zone']} in={r['in_phase']:.1f}")
        log(f"  events: presence_start={n_start} presence_end={n_end} zone_change={kinds.count('zone_change')}")
        log(f"  presence recall(occupied)={occ_recall:.2f} empty_specificity={emp_spec:.2f} (n_occ={len(occ)}, n_emp={len(emp)})")
        log(f"  zone accuracy={zone_acc:.2f} (zone_known={zone_known:.2f}, n={len(zr)})")
        if n_start < 1:
            log("FAIL: no presence_start event")
            ok = False
        if n_end < 1:
            log("FAIL: no presence_end event observed in window")
            ok = False
        if occ_recall < 0.75:
            log(f"FAIL: presence recall too low ({occ_recall:.2f})")
            ok = False
        if zone_acc < 0.6:
            log(f"FAIL: zone accuracy too low ({zone_acc:.2f})")
            ok = False
        if emp and emp_spec < 0.5:
            log(f"FAIL: empty specificity low ({emp_spec:.2f})")
            ok = False
        return ok
    finally:
        await p.shutdown()
        db.close()
