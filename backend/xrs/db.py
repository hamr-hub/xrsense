"""SQLite persistence for XRSense (samples, states, events, calibration, models)."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from typing import Any, Iterable

from .config import DATA_DIR

SAMPLE_COLS = [
    "ts", "source", "station", "signal", "signal_avg", "ack", "ack_avg",
    "inactive_ms", "tx_kbps", "rx_kbps", "tx_nss", "rx_nss", "rx_bw",
    "tx_packets", "tx_retries", "tx_failed", "rx_packets", "tx_bytes",
    "rx_bytes", "connected_s",
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL, source TEXT, station TEXT NOT NULL,
  signal REAL, signal_avg REAL, ack REAL, ack_avg REAL,
  inactive_ms REAL, tx_kbps REAL, rx_kbps REAL,
  tx_nss INTEGER, rx_nss INTEGER, rx_bw REAL,
  tx_packets REAL, tx_retries REAL, tx_failed REAL,
  rx_packets REAL, tx_bytes REAL, rx_bytes REAL, connected_s REAL
);
CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts);
CREATE INDEX IF NOT EXISTS idx_samples_station_ts ON samples(station, ts);

CREATE TABLE IF NOT EXISTS states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL, source TEXT, motion REAL,
  presence INTEGER, zone TEXT, confidence REAL
);
CREATE INDEX IF NOT EXISTS idx_states_ts ON states(ts);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_start REAL NOT NULL, ts_end REAL, kind TEXT NOT NULL, zone TEXT,
  confidence REAL, meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts_start);

CREATE TABLE IF NOT EXISTS calibrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started REAL, ended REAL, label TEXT, zone TEXT, notes TEXT, source TEXT
);

CREATE TABLE IF NOT EXISTS features (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL, calib_id INTEGER, label TEXT, zone TEXT, source TEXT, payload TEXT
);
CREATE INDEX IF NOT EXISTS idx_features_calib ON features(calib_id);

CREATE TABLE IF NOT EXISTS models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created REAL, payload TEXT
);

CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, started REAL, ended REAL, source TEXT, path TEXT,
  n_samples INTEGER, notes TEXT
);
"""


class Database:
    def __init__(self, path: str | None = None):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.path = path or str(DATA_DIR / "xrsense.db")
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------ samples
    def insert_samples(self, rows: Iterable[dict]) -> int:
        rows = list(rows)
        if not rows:
            return 0
        placeholders = ",".join("?" for _ in SAMPLE_COLS)
        vals = [tuple(r.get(c) for c in SAMPLE_COLS) for r in rows]
        with self._lock:
            self._conn.executemany(
                f"INSERT INTO samples ({','.join(SAMPLE_COLS)}) VALUES ({placeholders})", vals
            )
            self._conn.commit()
        return len(vals)

    def insert_state(self, ts: float, source: str, motion: float,
                     presence: bool, zone: str | None, confidence: float | None) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO states (ts, source, motion, presence, zone, confidence) "
                "VALUES (?,?,?,?,?,?)",
                (ts, source, float(motion), 1 if presence else 0, zone, confidence),
            )
            self._conn.commit()

    def history(self, seconds: float = 600.0, max_points: int = 1200) -> dict[str, Any]:
        """Return downsampled states + station time-series for charts."""
        now = time.time()
        t0 = now - seconds
        with self._lock:
            rows = self._conn.execute(
                "SELECT ts, motion, presence, zone, confidence FROM states "
                "WHERE ts >= ? ORDER BY ts", (t0,)).fetchall()
            srows = self._conn.execute(
                "SELECT ts, station, signal, signal_avg, ack, ack_avg, rx_kbps, tx_kbps, "
                "inactive_ms, tx_retries, tx_packets FROM samples WHERE ts >= ? ORDER BY ts",
                (t0,)).fetchall()
        step = max(1, len(rows) // max_points)
        states = []
        for i in range(0, len(rows), step):
            chunk = rows[i:i + step]
            last = chunk[-1]
            states.append({
                "ts": last["ts"],
                "motion": round(max(r["motion"] for r in chunk), 3),
                "presence": bool(last["presence"]),
                "zone": last["zone"],
                "confidence": last["confidence"],
            })
        series: dict[str, dict[str, list]] = {}
        for r in srows:
            st = series.setdefault(r["station"], {
                "ts": [], "signal": [], "ack_avg": [], "rx_kbps": [], "tx_kbps": [],
                "inactive_ms": []})
            st["ts"].append(r["ts"])
            st["signal"].append(r["signal"])
            st["ack_avg"].append(r["ack_avg"])
            st["rx_kbps"].append(r["rx_kbps"])
            st["tx_kbps"].append(r["tx_kbps"])
            st["inactive_ms"].append(r["inactive_ms"])
        # downsample per-station series as well
        for st in series.values():
            n = len(st["ts"])
            if n > max_points:
                stride = max(1, n // max_points)
                for k in list(st.keys()):
                    st[k] = st[k][::stride]
        return {"states": states, "stations": series, "window_s": seconds}

    def station_series(self, station: str | None, seconds: float, max_points: int = 3000) -> list[dict]:
        t0 = time.time() - seconds
        with self._lock:
            if station:
                rows = self._conn.execute(
                    "SELECT ts, station, signal, signal_avg, ack, ack_avg, rx_kbps, tx_kbps, "
                    "inactive_ms, tx_retries FROM samples WHERE ts >= ? AND station = ? ORDER BY ts",
                    (t0, station)).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT ts, station, signal, signal_avg, ack, ack_avg, rx_kbps, tx_kbps, "
                    "inactive_ms, tx_retries FROM samples WHERE ts >= ? ORDER BY ts",
                    (t0,)).fetchall()
        out = [dict(r) for r in rows]
        if len(out) > max_points:
            stride = max(1, len(out) // max_points)
            out = out[::stride]
        return out

    def samples_between(self, t0: float, t1: float) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM samples WHERE ts >= ? AND ts <= ? ORDER BY ts, station",
                (t0, t1)).fetchall()
        return [dict(r) for r in rows]

    def export_samples(self, seconds: float) -> list[dict]:
        t0 = time.time() - seconds
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM samples WHERE ts >= ? ORDER BY ts", (t0,)).fetchall()
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------- events
    def add_event(self, kind: str, zone: str | None = None,
                  confidence: float | None = None, meta: dict | None = None,
                  ts_start: float | None = None, ts_end: float | None = None) -> int:
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO events (ts_start, ts_end, kind, zone, confidence, meta) "
                "VALUES (?,?,?,?,?,?)",
                (ts_start or time.time(), ts_end, kind, zone, confidence,
                 json.dumps(meta or {}, ensure_ascii=False)),
            )
            self._conn.commit()
            return int(cur.lastrowid)

    def close_event(self, event_id: int, ts_end: float | None = None) -> None:
        with self._lock:
            self._conn.execute("UPDATE events SET ts_end = ? WHERE id = ?",
                               (ts_end or time.time(), event_id))
            self._conn.commit()

    def update_event_zone(self, event_id: int, zone: str | None,
                          confidence: float | None = None) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE events SET zone = COALESCE(?, zone), confidence = COALESCE(?, confidence) "
                "WHERE id = ?", (zone, confidence, event_id))
            self._conn.commit()

    def finish_presence_event(self, event_id: int, ts_end: float, zone: str | None,
                              meta: dict | None = None) -> None:
        with self._lock:
            if meta is not None:
                self._conn.execute(
                    "UPDATE events SET ts_end = ?, zone = COALESCE(?, zone), meta = ? WHERE id = ?",
                    (ts_end, zone, json.dumps(meta, ensure_ascii=False), event_id))
            else:
                self._conn.execute(
                    "UPDATE events SET ts_end = ?, zone = COALESCE(?, zone) WHERE id = ?",
                    (ts_end, zone, event_id))
            self._conn.commit()

    def list_events(self, limit: int = 100, since: float | None = None,
                    kind: str | None = None) -> list[dict]:
        q = "SELECT * FROM events WHERE 1=1"
        args: list[Any] = []
        if since:
            q += " AND ts_start >= ?"
            args.append(since)
        if kind:
            q += " AND kind = ?"
            args.append(kind)
        q += " ORDER BY ts_start DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            rows = self._conn.execute(q, args).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            try:
                d["meta"] = json.loads(d.get("meta") or "{}")
            except Exception:
                d["meta"] = {}
            out.append(d)
        return out

    def event_stats(self, since: float) -> dict:
        with self._lock:
            rows = self._conn.execute(
                "SELECT kind, COUNT(*) n FROM events WHERE ts_start >= ? GROUP BY kind",
                (since,)).fetchall()
            total_occupied = self._conn.execute(
                "SELECT COALESCE(SUM(COALESCE(ts_end, ?) - ts_start), 0) FROM events "
                "WHERE kind = 'presence_start' AND ts_start >= ?", (time.time(), since)).fetchone()[0]
        return {"by_kind": {r["kind"]: r["n"] for r in rows},
                "occupied_seconds": float(total_occupied or 0.0)}

    # -------------------------------------------------------------- calibration
    def create_calibration(self, label: str, zone: str | None, notes: str, source: str,
                           started: float | None = None) -> int:
        now = started if started is not None else time.time()
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO calibrations (started, ended, label, zone, notes, source) "
                "VALUES (?,?,?,?,?,?)", (now, None, label, zone, notes, source))
            self._conn.commit()
            return int(cur.lastrowid)

    def finish_calibration(self, calib_id: int, ended: float | None = None) -> None:
        with self._lock:
            self._conn.execute("UPDATE calibrations SET ended = ? WHERE id = ?",
                               (ended or time.time(), calib_id))
            self._conn.commit()

    def delete_calibration(self, calib_id: int) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM features WHERE calib_id = ?", (calib_id,))
            self._conn.execute("DELETE FROM calibrations WHERE id = ?", (calib_id,))
            self._conn.commit()

    def list_calibrations(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT c.*, (SELECT COUNT(*) FROM features f WHERE f.calib_id = c.id) n_windows "
                "FROM calibrations c ORDER BY c.id DESC").fetchall()
        return [dict(r) for r in rows]

    def add_features(self, rows: list[dict]) -> int:
        if not rows:
            return 0
        vals = [(r["ts"], r.get("calib_id"), r.get("label"), r.get("zone"),
                 r.get("source"), json.dumps(r["vector"])) for r in rows]
        with self._lock:
            self._conn.executemany(
                "INSERT INTO features (ts, calib_id, label, zone, source, payload) "
                "VALUES (?,?,?,?,?,?)", vals)
            self._conn.commit()
        return len(vals)

    def fetch_features(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT ts, calib_id, label, zone, source, payload FROM features "
                "ORDER BY ts").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            try:
                d["vector"] = json.loads(d["payload"])
            except Exception:
                continue
            out.append(d)
        return out

    # ------------------------------------------------------------------- models
    def save_model(self, payload: dict) -> int:
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO models (created, payload) VALUES (?,?)",
                (time.time(), json.dumps(payload, ensure_ascii=False)))
            self._conn.commit()
            return int(cur.lastrowid)

    def latest_model(self) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM models ORDER BY id DESC LIMIT 1").fetchone()
        if not row:
            return None
        d = dict(row)
        try:
            d["payload"] = json.loads(d["payload"])
        except Exception:
            d["payload"] = {}
        return d

    # --------------------------------------------------------------- recordings
    def add_recording(self, name: str, started: float, ended: float | None,
                      source: str, path: str, n_samples: int, notes: str = "") -> int:
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO recordings (name, started, ended, source, path, n_samples, notes) "
                "VALUES (?,?,?,?,?,?,?)",
                (name, started, ended, source, path, n_samples, notes))
            self._conn.commit()
            return int(cur.lastrowid)

    def list_recordings(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM recordings ORDER BY id DESC LIMIT 200").fetchall()
        return [dict(r) for r in rows]

    # -------------------------------------------------------------- maintenance
    def prune(self, keep_hours: float) -> None:
        cutoff = time.time() - keep_hours * 3600.0
        with self._lock:
            self._conn.execute("DELETE FROM samples WHERE ts < ?", (cutoff,))
            self._conn.execute("DELETE FROM states WHERE ts < ?", (cutoff,))
            self._conn.execute("DELETE FROM events WHERE ts_start < ?", (cutoff,))
            self._conn.commit()

    def counts(self) -> dict:
        with self._lock:
            return {
                "samples": self._conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0],
                "states": self._conn.execute("SELECT COUNT(*) FROM states").fetchone()[0],
                "events": self._conn.execute("SELECT COUNT(*) FROM events").fetchone()[0],
                "features": self._conn.execute("SELECT COUNT(*) FROM features").fetchone()[0],
            }
