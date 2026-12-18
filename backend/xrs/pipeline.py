"""Core sensing pipeline: source -> DSP/detectors -> storage & event bus."""
from __future__ import annotations

import asyncio
import collections
import json
import logging
import pathlib
import time
import uuid
from typing import Any

from .classifier import ZoneModel, train_zone_model
from .collectors.replay import ReplaySource
from .collectors.router_ssh import RouterSSHCollector
from .collectors.simulator import SyntheticSource
from .config import DATA_DIR, Settings, load_zones
from .db import Database
from .detectors import MotionEstimator, PresenceTracker, ZoneTracker
from .features import extract_window, station_feature_vector

log = logging.getLogger("xrs.pipeline")

RECORD_DIR = DATA_DIR / "recordings"


class SensePipeline:
    def __init__(self, settings: Settings, db: Database):
        self.s = settings
        self.db = db
        self.zones = load_zones()

        self.ring: dict[str, collections.deque] = {}
        self.ring_maxlen = int(max(60.0, settings.zone_window_s * 12) * settings.poll_hz)
        self.motion = MotionEstimator()
        self.presence = PresenceTracker(
            settings.motion_enter, settings.motion_exit,
            settings.presence_enter_s, settings.presence_exit_s)
        self.zone = ZoneTracker(
            window_s=settings.zone_window_s, hop_s=settings.zone_hop_s,
            min_conf=settings.zone_min_confidence, stable_n=settings.zone_stable_n)

        self.model: ZoneModel | None = None
        mrow = db.latest_model()
        if mrow:
            try:
                self.model = ZoneModel.from_dict(mrow["payload"])
                self.zone.model = self.model
                self._apply_model_scales(self.model)
            except Exception:
                self.model = None

        self.source_name: str = "idle"
        self.source_obj: Any = None
        self.source_task: asyncio.Task | None = None
        self._stop = asyncio.Event()
        self.source_status: dict = {"connected": False, "mode": "idle"}

        self.subscribers: set[asyncio.Queue] = set()
        self.stations: dict[str, dict] = {}
        self.last_snapshot: dict = {}
        self.started_at = time.time()
        self.last_error: str | None = None

        self._presence_event_id: int | None = None
        self._presence_started: float = 0.0
        self._last_tick_bcast = 0.0
        self._last_state_db = 0.0
        self._last_sample_db = 0.0
        self._last_cal_feature = 0.0
        self._last_cal_bcast = 0.0
        self._cal: dict | None = None
        self._cal_windows = 0
        self._recording: dict | None = None
        self._rec_fh = None
        self._prune_ts = 0.0
        self._task: asyncio.Task | None = None

    # ------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop = asyncio.Event()
            self._task = asyncio.create_task(self._ticker())
        await self.set_source(self.s.source, self.s.replay_file)

    async def shutdown(self) -> None:
        await self._stop_source()
        self._stop.set()
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
        if self._recording is not None:
            try:
                self.stop_recording()
            except Exception:
                pass
        if self._rec_fh:
            try:
                self._rec_fh.close()
            except Exception:
                pass

    async def _ticker(self) -> None:
        """Housekeeping: periodic snapshot broadcast even if source is quiet."""
        while not self._stop.is_set():
            try:
                await asyncio.sleep(0.5)
                now = time.time()
                if now - self._last_tick_bcast >= 0.3 and self.last_snapshot:
                    await self._broadcast({"type": "tick", "snapshot": self.snapshot()})
                    self._last_tick_bcast = now
                if now - self._prune_ts > 300:
                    self._prune_ts = now
                    try:
                        self.db.prune(self.s.history_keep_hours)
                    except Exception:
                        pass
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                log.warning("ticker error: %s", exc)

    # --------------------------------------------------------------- source
    def _make_source(self, mode: str):
        if mode == "live":
            return RouterSSHCollector(self.s, self.on_batch, self._on_source_status)
        if mode == "synthetic":
            return SyntheticSource(self.s, self.on_batch, self._on_source_status)
        if mode == "replay":
            return ReplaySource(self.s, self.on_batch, self._on_source_status)
        return None

    async def _stop_source(self) -> None:
        if self.source_task:
            self.source_task.cancel()
            try:
                await self.source_task
            except (asyncio.CancelledError, Exception):
                pass
            self.source_task = None
        if self.source_obj is not None:
            try:
                self.source_obj.close()
            except Exception:
                pass
            self.source_obj = None
        self.source_status = {"connected": False, "mode": self.source_name}

    async def set_source(self, mode: str, replay_file: str | None = None) -> dict:
        if mode not in ("idle", "live", "synthetic", "replay"):
            raise ValueError(f"未知数据源: {mode}")
        if mode == "replay":
            rf = replay_file if replay_file is not None else self.s.replay_file
            if not rf or not pathlib.Path(rf).exists():
                raise ValueError("回放文件不存在")
            self.s.replay_file = rf
        await self._stop_source()
        self.source_name = mode
        self.s.source = mode
        self.s.save()
        self.motion.reset()
        self.presence.reset()
        self.zone.reset()
        self.ring.clear()
        self.stations.clear()
        self.source_status = {"connected": True, "mode": mode, "last_ok": None}
        if mode == "idle":
            return self.source_status
        self.source_obj = self._make_source(mode)
        self.source_task = asyncio.create_task(self.source_obj.run(self._stop))
        ev = self._emit_event("source_changed", meta={"source": mode,
                                                     "replay_file": self.s.replay_file if mode == "replay" else ""})
        await self._broadcast({"type": "event", "event": ev})
        return self.source_status

    def _on_source_status(self, status: dict) -> None:
        self.source_status = dict(status)
        self.source_status["mode"] = self.source_name

    # ------------------------------------------------------------- ingestion
    def on_batch(self, samples: list[dict], ts: float | None = None) -> None:
        """Called by collectors for every batch, including empty batches.

        Empty batches are meaningful: they advance the motion decay and the
        presence exit timer once all clients have disconnected.
        """
        try:
            self._on_batch(samples or [], ts)
        except Exception as exc:  # noqa: BLE001 - never kill collector callbacks
            self.last_error = f"{type(exc).__name__}: {exc}"
            log.exception("on_batch failed: %s", exc)

    def _on_batch(self, samples: list[dict], ts: float | None = None) -> None:
        now = time.time()
        if ts is None:
            ts = max((float(s.get("ts") or now) for s in samples), default=now)
        else:
            ts = float(ts)
        # store in rings
        for s in samples:
            mac = s["station"]
            dq = self.ring.get(mac)
            if dq is None:
                dq = collections.deque(maxlen=self.ring_maxlen)
                self.ring[mac] = dq
            dq.append(s)
            self.stations[mac] = s
        # recording + decimated persistence
        if samples and self._recording is not None and self._rec_fh is not None:
            for s in samples:
                self._rec_fh.write(json.dumps(s, ensure_ascii=False) + "\n")
            self._recording["n_samples"] += len(samples)
        if samples and ts - self._last_sample_db >= 1.0 / max(0.5, self.s.db_hz):
            self._last_sample_db = ts
            self.db.insert_samples(samples)
            # refresh "current" station values in snapshot view
            self.stations.update({s["station"]: s for s in samples})
        # Expire stations that are no longer present in the link telemetry.
        stale = [mac for mac, st in self.stations.items()
                 if ts - float(st.get("ts") or 0.0) > 5.0]
        for mac in stale:
            self.stations.pop(mac, None)

        # --- motion & presence -------------------------------------------
        m = self.motion.update(samples, ts)
        motion = m["motion"]
        warming = bool(m.get("warming"))
        trans = None if warming else self.presence.update(ts, motion)
        if trans == "enter":
            self._presence_started = ts
            ev = self._emit_event("presence_start", meta={"motion": motion})
            self._presence_event_id = ev["id"]
            self._push_event(ev)
        elif trans == "exit":
            dur = round(ts - self._presence_started, 1) if self._presence_started else None
            pid = self._presence_event_id
            if pid:
                # close the presence_start session row, then record a first-class
                # presence_end event so the DB, REST API and UI all agree
                self.db.finish_presence_event(pid, ts, self.zone.current,
                                              meta={"duration_s": dur})
                self._presence_event_id = None
            ev = self._emit_event("presence_end", zone=self.zone.current,
                                  meta={"duration_s": dur, "presence_event_id": pid},
                                  ts_start=ts, ts_end=ts)
            self._push_event(ev)

        # --- zone tracking -----------------------------------------------
        zone_ids = [z["id"] for z in self.zones.get("zones", [])]
        recent = self._recent_samples(ts - max(self.zone.window_s, 1.0) - self.zone.hop_s)
        prev_zone = self.zone.current
        zchg = None if warming else self.zone.step(ts, recent, self.presence.presence, zone_ids)
        if zchg == "zone_change" and self.zone.current != prev_zone:
            ev = self._emit_event(
                "zone_change", zone=self.zone.current, confidence=self.zone.confidence,
                meta={"previous": prev_zone, "probs": self.zone.last_probs})
            self._push_event(ev)
            if self._presence_event_id:
                self.db.update_event_zone(self._presence_event_id, self.zone.current,
                                          self.zone.confidence)

        # --- calibration feature capture ---------------------------------
        if self._cal is not None:
            feat_ts = ts
            if feat_ts - self._last_cal_feature >= self.zone.hop_s:
                cal = self._cal
                win_start = max(ts - self.zone.window_s, cal["started"] + 0.2)
                if ts - win_start >= self.zone.window_s * 0.6:
                    vec = extract_window(recent, win_start, ts)
                    if vec:
                        self._last_cal_feature = feat_ts
                        self.db.add_features([{
                            "ts": ts, "calib_id": cal["id"], "label": cal["label"],
                            "zone": cal["zone"], "source": self.source_name, "vector": vec}])
                        self._cal_windows += 1

        # --- snapshot + broadcast ----------------------------------------
        snap = self._build_snapshot(ts, motion, m)
        self.last_snapshot = snap
        # When there are no stations, avoid writing a zero state row at db_hz;
        # only persist transitions / warming so idle storage stays bounded.
        if samples or self.presence.presence or trans is not None or warming:
            if ts - self._last_state_db >= 1.0 / max(0.5, self.s.db_hz):
                self._last_state_db = ts
                self.db.insert_state(ts, self.source_name, motion, self.presence.presence,
                                     self.zone.current, self.zone.confidence)
        if ts - self._last_tick_bcast >= 0.18:
            self._last_tick_bcast = ts
            self._fire_and_forget({"type": "tick", "snapshot": snap})

    def _recent_samples(self, t0: float) -> list[dict]:
        out: list[dict] = []
        for dq in self.ring.values():
            for s in dq:
                if s["ts"] >= t0:
                    out.append(s)
        out.sort(key=lambda x: x["ts"])
        return out

    def _sensing_state(self, stations: int, active: int, warming: bool) -> tuple[bool, str]:
        if self.source_name == "idle":
            return False, "idle"
        if self.source_name == "live":
            ss = self.source_status or {}
            if ss.get("connected") is False:
                return False, "disconnected"
            if "last_ok" in ss and ss.get("last_ok") is None:
                return False, "starting"
            if stations == 0:
                return False, "no_clients"
            if active == 0:
                return False, "no_active"
            if warming:
                return True, "warming"
            return True, "ok"
        # synthetic / replay: occupancy is defined when station data exists
        if stations == 0:
            return False, "no_data"
        return True, ("warming" if warming else "ok")

    def _build_snapshot(self, ts: float, motion: float, m: dict) -> dict:
        now = time.time()
        zdef = {z["id"]: z for z in self.zones.get("zones", [])}
        sensing_available, sensing_reason = self._sensing_state(
            len(self.stations), len(m.get("active_stations", [])),
            bool(m.get("warming")))
        st_view = {}
        for mac, s in self.stations.items():
            st_view[mac] = {
                "signal": s.get("signal"), "signal_avg": s.get("signal_avg"),
                "ack": s.get("ack"), "ack_avg": s.get("ack_avg"),
                "rx_kbps": s.get("rx_kbps"), "tx_kbps": s.get("tx_kbps"),
                "inactive_ms": s.get("inactive_ms"), "tx_retries": s.get("tx_retries"),
                "tx_packets": s.get("tx_packets"), "connected_s": s.get("connected_s"),
                "z": m["station_z"].get(mac),
                "active": mac in m["active_stations"],
                "ts": s.get("ts"),
            }
        cal = None
        if self._cal is not None:
            cal = {"active": True, "id": self._cal["id"], "label": self._cal["label"],
                   "zone": self._cal["zone"], "notes": self._cal["notes"],
                   "elapsed_s": round(now - self._cal["started"], 1),
                   "windows": self._cal_windows}
        return {
            "t": ts, "server_t": now, "source": self.source_name,
            "synthetic": self.source_name == "synthetic",
            "motion": round(motion, 4), "instant": m.get("instant", 0.0),
            "presence": self.presence.presence,
            "presence_seconds": round(now - self.presence.since, 1) if self.presence.presence else 0.0,
            "zone": self.zone.current,
            "zone_name": zdef.get(self.zone.current, {}).get("name") if self.zone.current else None,
            "zone_confidence": self.zone.confidence if self.zone.current else 0.0,
            "zone_probs": self.zone.last_probs,
            "zone_error": self.zone.last_error,
            "model_ready": self.model is not None,
            "stations": st_view,
            "calibration": cal,
            "recording": ({"active": True, "name": self._recording["name"],
                           "n_samples": self._recording["n_samples"]}
                          if self._recording else {"active": False}),
            "thresholds": {
                "motion_enter": self.presence.enter_th,
                "motion_exit": self.presence.exit_th,
                "presence_enter_s": self.presence.enter_s,
                "presence_exit_s": self.presence.exit_s,
            },
            "source_status": self.source_status,
            "active_stations": m["active_stations"],
            "sensing_available": sensing_available,
            "sensing_reason": sensing_reason,
            "error": self.last_error,
        }

    def snapshot(self) -> dict:
        if not self.last_snapshot:
            avail, reason = self._sensing_state(0, 0, False)
            return {
                "t": time.time(), "server_t": time.time(), "source": self.source_name,
                "synthetic": self.source_name == "synthetic",
                "motion": 0.0, "presence": False, "presence_seconds": 0.0,
                "zone": None, "zone_name": None, "zone_confidence": 0.0,
                "zone_probs": {}, "zone_error": None, "model_ready": self.model is not None,
                "stations": {}, "calibration": None, "recording": {"active": False},
                "thresholds": {
                    "motion_enter": self.presence.enter_th, "motion_exit": self.presence.exit_th,
                    "presence_enter_s": self.presence.enter_s,
                    "presence_exit_s": self.presence.exit_s},
                "source_status": self.source_status, "active_stations": [],
                "sensing_available": avail, "sensing_reason": reason, "error": self.last_error,
            }
        snap = dict(self.last_snapshot)
        snap["server_t"] = time.time()
        if snap.get("calibration"):
            snap["calibration"] = dict(snap["calibration"])
            snap["calibration"]["elapsed_s"] = round(time.time() - self._cal["started"], 1) if self._cal else 0
        return snap

    # ---------------------------------------------------------------- events
    def _emit_event(self, kind: str, zone: str | None = None, confidence: float | None = None,
                    meta: dict | None = None, ts_start: float | None = None,
                    ts_end: float | None = None) -> dict:
        ts_start = ts_start or time.time()
        meta = meta or {}
        ev_id = self.db.add_event(kind, zone=zone, confidence=confidence, meta=meta,
                                  ts_start=ts_start, ts_end=ts_end)
        return {"id": ev_id, "ts_start": ts_start, "ts_end": ts_end, "kind": kind,
                "zone": zone, "confidence": confidence, "meta": meta}

    def _push_event(self, ev: dict) -> None:
        self._fire_and_forget({"type": "event", "event": ev})

    def _fire_and_forget(self, msg: dict) -> None:
        for q in list(self.subscribers):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                try:
                    q.get_nowait()
                except Exception:
                    pass
                try:
                    q.put_nowait(msg)
                except Exception:
                    pass

    async def _broadcast(self, msg: dict) -> None:
        self._fire_and_forget(msg)

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=200)
        self.subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self.subscribers.discard(q)

    # ------------------------------------------------------------ calibration
    def start_calibration(self, label: str, zone: str | None = None,
                          notes: str = "") -> dict:
        if self._cal is not None:
            raise ValueError("已有校准采集在进行中")
        label = (label or "").strip()
        if not label:
            raise ValueError("校准标签不能为空")
        if self.model is None and self.source_name == "idle":
            raise ValueError("数据源未启动：请先连接路由器或切换到模拟数据")
        cal_id = self.db.create_calibration(label, zone, notes, self.source_name)
        self._cal = {"id": cal_id, "label": label, "zone": zone, "notes": notes,
                     "started": time.time()}
        self._cal_windows = 0
        self._last_cal_feature = 0.0
        # On the synthetic source the scenario keeps cycling through zones on
        # its own, which would label samples with the wrong zone.  Pin the
        # simulated occupant to the calibration target while capturing (this
        # is also visible in the synthetic banner: source stays "synthetic").
        if self.source_name == "synthetic" and isinstance(self.source_obj, SyntheticSource):
            zone_ids = {z["id"] for z in self.zones.get("zones", [])}
            target = zone if (zone and zone in zone_ids and label != "empty") else None
            self.source_obj.force(target, 0.0)
        return {"id": cal_id, "label": label, "zone": zone, "notes": notes,
                "started": self._cal["started"]}

    def stop_calibration(self) -> dict:
        if self._cal is None:
            raise ValueError("当前没有进行中的校准采集")
        cal = self._cal
        self.db.finish_calibration(cal["id"])
        out = {"id": cal["id"], "label": cal["label"], "zone": cal["zone"],
               "windows": self._cal_windows,
               "duration_s": round(time.time() - cal["started"], 1)}
        self._cal = None
        if self.source_name == "synthetic" and isinstance(self.source_obj, SyntheticSource):
            self.source_obj.clear_force()
        return out

    def calibrations(self) -> list[dict]:
        rows = self.db.list_calibrations()
        out = []
        for r in rows:
            d = dict(r)
            d["active"] = bool(self._cal and self._cal["id"] == d["id"])
            out.append(d)
        return out

    def delete_calibration(self, calib_id: int) -> None:
        if self._cal and self._cal["id"] == calib_id:
            raise ValueError("校准采集进行中，不能删除")
        self.db.delete_calibration(calib_id)

    def train_model(self) -> dict:
        rows = self.db.fetch_features()
        if len(rows) < 4:
            raise ValueError(f"校准特征窗口不足（当前 {len(rows)} 个），请先完成各区域的校准采集")
        scales = self._baseline_motion_scales(rows)
        model = train_zone_model(rows, noise_scales=scales)
        model.metrics["window_s"] = self.zone.window_s
        model.metrics["hop_s"] = self.zone.hop_s
        model_id = self.db.save_model(model.to_dict())
        self.model = model
        self.zone.model = model
        self._apply_model_scales(model)
        self.zone.reset()
        ev = self._emit_event("model_trained", meta={
            "model_id": model_id, "accuracy": model.metrics.get("accuracy"),
            "n_total": model.metrics.get("n_total"), "classes": model.classes})
        self._push_event(ev)
        return {"id": model_id, "created": model.created, "classes": model.classes,
                "stations": model.stations, "metrics": model.metrics,
                "feature_names": model.feature_names or [], "k": model.k,
                "noise_scales": model.noise_scales}

    def _baseline_motion_scales(self, rows: list[dict]) -> dict[str, list[float]] | None:
        """Derive per-station motion noise scales from the empty-baseline samples.

        The same MotionEstimator is replayed over the raw telemetry recorded
        during empty-labelled calibrations.  Its median station z there is the
        real noise floor (including dBm quantisation and slow drift); scales
        are chosen so that floor lands at QUIET_TARGET (0.30), i.e. clearly
        below the default exit threshold 0.5.
        """
        QUIET_TARGET = 0.30
        empty_ids = {int(r["calib_id"]) for r in rows
                     if r.get("label") == "empty" and r.get("calib_id")}
        if not empty_ids:
            return None
        cals = [c for c in self.db.list_calibrations()
                if c["id"] in empty_ids and c.get("ended")]
        if not cals:
            return None
        t0 = min(c["started"] for c in cals)
        t1 = max(c["ended"] for c in cals)
        samples = self.db.samples_between(t0, t1)
        if not samples:
            return None
        est = MotionEstimator(warmup_s=0.0)
        per: dict[str, list[float]] = {}
        cur_ts = None
        batch: list[dict] = []

        def flush(ts: float, b: list[dict]) -> None:
            out = est.update(b, ts)
            if ts - t0 < 2.0:
                return
            for mac, z in out.get("station_z", {}).items():
                per.setdefault(mac, []).append(z)

        for row in samples:
            ts = row["ts"]
            if cur_ts is None:
                cur_ts = ts
            if ts != cur_ts:
                flush(cur_ts, batch)
                batch = []
                cur_ts = ts
            batch.append(row)
        if batch:
            flush(cur_ts, batch)
        scales: dict[str, list[float]] = {}
        for mac, zs in per.items():
            if not zs:
                continue
            zs_sorted = sorted(zs)
            med = zs_sorted[len(zs_sorted) // 2]
            k = max(1.0, min(20.0, med / QUIET_TARGET))
            scales[mac] = [round(k, 3), round(k, 3)]
        return scales or None

    def _apply_model_scales(self, model: ZoneModel) -> None:
        scales = {}
        for st, v in (model.noise_scales or {}).items():
            try:
                scales[st] = (float(v[0]), float(v[1]))
            except Exception:
                continue
        self.motion.set_scales(scales)

    def model_info(self) -> dict | None:
        if self.model is None:
            return None
        return {"created": self.model.created, "classes": self.model.classes,
                "stations": self.model.stations, "metrics": self.model.metrics,
                "k": self.model.k, "noise_scales": self.model.noise_scales}

    # -------------------------------------------------------------- recording
    def start_recording(self, name: str = "") -> dict:
        if self._recording is not None:
            raise ValueError("已有录制在进行中")
        RECORD_DIR.mkdir(parents=True, exist_ok=True)
        ts = time.time()
        name = (name or "").strip() or time.strftime("rec_%Y%m%d_%H%M%S", time.localtime(ts))
        safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in name)
        path = RECORD_DIR / f"{safe}.jsonl"
        self._rec_fh = open(path, "a", encoding="utf-8")
        self._recording = {"name": safe, "path": str(path), "started": ts,
                           "n_samples": 0, "source": self.source_name}
        # persist a header line with metadata
        self._rec_fh.write(json.dumps({"_meta": True, "name": safe, "started": ts,
                                       "source": self.source_name,
                                       "router": self.s.router_host,
                                       "iface": self.s.wifi_iface}, ensure_ascii=False) + "\n")
        self._rec_fh.flush()
        return self.recording_status()

    def stop_recording(self) -> dict:
        if self._recording is None:
            raise ValueError("当前没有进行中的录制")
        rec = self._recording
        try:
            if self._rec_fh:
                self._rec_fh.close()
        except Exception:
            pass
        self._rec_fh = None
        self._recording = None
        ended = time.time()
        rid = self.db.add_recording(rec["name"], rec["started"], ended, rec["source"],
                                    rec["path"], rec["n_samples"])
        return {"id": rid, "name": rec["name"], "path": rec["path"], "n_samples": rec["n_samples"],
                "started": rec["started"], "ended": ended, "duration_s": round(ended - rec["started"], 1),
                "source": rec["source"]}

    def recording_status(self) -> dict:
        if self._recording is None:
            return {"active": False}
        return {"active": True, "name": self._recording["name"], "path": self._recording["path"],
                "n_samples": self._recording["n_samples"],
                "elapsed_s": round(time.time() - self._recording["started"], 1)}

    # --------------------------------------------------------------- settings
    def apply_settings(self, patch: dict) -> dict:
        old_src = self.s.source
        old_poll = self.s.poll_hz
        old_replay = self.s.replay_file
        changed = self.s.update(patch)
        self.presence.enter_th = self.s.motion_enter
        self.presence.exit_th = self.s.motion_exit
        self.presence.enter_s = self.s.presence_enter_s
        self.presence.exit_s = self.s.presence_exit_s
        self.zone.window_s = self.s.zone_window_s
        self.zone.hop_s = self.s.zone_hop_s
        self.zone.min_conf = self.s.zone_min_confidence
        self.zone.stable_n = self.s.zone_stable_n
        restart = False
        if "source" in changed and self.s.source != old_src:
            restart = True
        if "replay_file" in changed and self.s.replay_file != old_replay and self.s.source == "replay":
            restart = True
        if "poll_hz" in changed and self.s.poll_hz != old_poll and self.s.source in ("live", "synthetic", "replay"):
            restart = True
        return {"changed": changed, "restart_needed": restart}

    def zones_update(self, zones: dict) -> dict:
        self.zones = zones
        from .config import save_zones
        save_zones(zones)
        self.db.add_event("zones_updated", meta={"n": len(zones.get("zones", []))})
        return self.zones

    def reload_zones(self) -> dict:
        self.zones = load_zones()
        return self.zones

    # ---------------------------------------------------------------- status
    def status(self) -> dict:
        zones = self.zones.get("zones", [])
        src = self.source_status or {}
        if self.source_name == "live":
            src = self.source_obj.status if self.source_obj else {"connected": False}
        return {
            "source": self.source_name,
            "synthetic": self.source_name == "synthetic",
            "source_status": src,
            "router": {"host": self.s.router_host, "port": self.s.router_port,
                       "user": self.s.router_user, "iface": self.s.wifi_iface},
            "poll_hz": self.s.poll_hz, "db_hz": self.s.db_hz,
            "uptime_s": round(time.time() - self.started_at, 1),
            "stations": len(self.stations),
            "presence": self.presence.presence,
            "zone": self.zone.current,
            "model_ready": self.model is not None,
            "model": self.model_info(),
            "zones": zones,
            "thresholds": {
                "motion_enter": self.s.motion_enter, "motion_exit": self.s.motion_exit,
                "presence_enter_s": self.s.presence_enter_s,
                "presence_exit_s": self.s.presence_exit_s,
                "zone_window_s": self.s.zone_window_s, "zone_hop_s": self.s.zone_hop_s,
                "zone_min_confidence": self.s.zone_min_confidence,
                "zone_stable_n": self.s.zone_stable_n,
            },
            "calibration": ({"active": True, "id": self._cal["id"], "label": self._cal["label"],
                             "zone": self._cal["zone"], "windows": self._cal_windows}
                            if self._cal else {"active": False}),
            "recording": self.recording_status(),
            "db_counts": self.db.counts(),
            "last_error": self.last_error,
            "settings": self.s.to_dict(),
        }
