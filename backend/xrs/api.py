"""FastAPI application: REST + WebSocket + static web UI."""
from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import pathlib
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import DATA_DIR, WEB_DIR, Settings
from .db import Database
from . import pipeline as pipeline_mod
from .detectors import spectrogram
from .pipeline import SensePipeline

log = logging.getLogger("xrs.api")


class SourceBody(BaseModel):
    mode: str
    replay_file: str | None = None


class SettingsBody(BaseModel):
    patch: dict


class CalStartBody(BaseModel):
    label: str
    zone: str | None = None
    notes: str = ""


class RecordingBody(BaseModel):
    name: str = ""


def create_app(settings: Settings | None = None, db: Database | None = None) -> FastAPI:
    settings = settings or Settings.load()
    db = db or Database()
    pipeline = SensePipeline(settings, db)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await pipeline.start()
        log.info("XRSense API started (source=%s)", pipeline.source_name)
        try:
            yield
        finally:
            await pipeline.shutdown()
            db.close()

    app = FastAPI(title="XRSense", version="1.0.0", lifespan=lifespan)
    app.state.pipeline = pipeline

    # ------------------------------------------------------------------ basics
    @app.get("/api/health")
    async def health():
        return {"ok": True, "ts": time.time(), "version": "1.0.0"}

    @app.get("/api/status")
    async def status():
        return pipeline.status()

    @app.get("/api/snapshot")
    async def snapshot():
        return pipeline.snapshot()

    @app.get("/api/history")
    async def history(seconds: float = Query(300.0, ge=10.0, le=86400.0)):
        return db.history(seconds=seconds)

    # ---------------------------------------------------------------- sources
    @app.post("/api/source")
    async def set_source(body: SourceBody):
        try:
            st = await pipeline.set_source(body.mode, body.replay_file)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "source_status": st, "status": pipeline.status()}

    # --------------------------------------------------------------- settings
    @app.get("/api/settings")
    async def get_settings():
        return {"settings": settings.to_dict()}

    @app.put("/api/settings")
    async def put_settings(body: SettingsBody):
        res = pipeline.apply_settings(body.patch)
        if res["restart_needed"]:
            try:
                await pipeline.set_source(settings.source, settings.replay_file)
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
        return {"ok": True, **res, "settings": settings.to_dict(), "status": pipeline.status()}

    # ------------------------------------------------------------------ zones
    @app.get("/api/zones")
    async def get_zones():
        return pipeline.reload_zones()

    @app.put("/api/zones")
    async def put_zones(body: dict):
        if "zones" not in body or not isinstance(body["zones"], list):
            raise HTTPException(400, "zones 字段缺失或格式错误")
        for z in body["zones"]:
            for k in ("id", "name", "x", "y", "w", "h"):
                if k not in z:
                    raise HTTPException(400, f"区域缺少字段: {k}")
        saved = pipeline.zones_update(body)
        return {"ok": True, "zones": saved}

    # ------------------------------------------------------------ calibration
    @app.get("/api/calibrations")
    async def get_calibrations():
        return {"calibrations": pipeline.calibrations(),
                "model": pipeline.model_info(),
                "active": pipeline._cal is not None}

    @app.post("/api/calibration/start")
    async def cal_start(body: CalStartBody):
        try:
            cal = pipeline.start_calibration(body.label, body.zone, body.notes)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "calibration": cal}

    @app.post("/api/calibration/stop")
    async def cal_stop():
        try:
            res = pipeline.stop_calibration()
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "result": res}

    @app.delete("/api/calibrations/{calib_id}")
    async def cal_delete(calib_id: int):
        try:
            pipeline.delete_calibration(calib_id)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True}

    @app.post("/api/model/train")
    async def model_train():
        try:
            res = pipeline.train_model()
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "model": res}

    @app.get("/api/model")
    async def model_get():
        return {"model": pipeline.model_info()}

    # -------------------------------------------------------------- recording
    @app.get("/api/recordings")
    async def recordings():
        return {"active": pipeline.recording_status(), "recordings": db.list_recordings()}

    @app.post("/api/recording/start")
    async def rec_start(body: RecordingBody):
        try:
            return {"ok": True, "recording": pipeline.start_recording(body.name)}
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/recording/stop")
    async def rec_stop():
        try:
            return {"ok": True, "recording": pipeline.stop_recording()}
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get("/api/recordings/{name}/download")
    async def rec_download(name: str):
        safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in name)
        p = pipeline_mod.RECORD_DIR / f"{safe}.jsonl"
        if not p.exists():
            raise HTTPException(404, "录制文件不存在")
        return FileResponse(str(p), media_type="application/x-ndjson", filename=p.name)

    @app.delete("/api/recordings/{name}")
    async def rec_delete(name: str):
        safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in name)
        p = pipeline_mod.RECORD_DIR / f"{safe}.jsonl"
        if p.exists() and (p.parent == pipeline_mod.RECORD_DIR):
            p.unlink()
        return {"ok": True}

    # ------------------------------------------------------------------ events
    @app.get("/api/events")
    async def events(limit: int = Query(100, ge=1, le=1000),
                     since_s: float | None = Query(None, ge=1.0),
                     kind: str | None = None):
        since = time.time() - since_s if since_s else None
        return {"events": db.list_events(limit=limit, since=since, kind=kind),
                "stats": db.event_stats(time.time() - 86400.0)}

    # --------------------------------------------------------------- analysis
    @app.get("/api/spectrogram")
    async def get_spectrogram(station: str | None = None, seconds: float = Query(60.0, ge=8.0, le=3600.0),
                              metric: str = Query("ack_avg")):
        if metric not in ("ack_avg", "signal", "signal_avg", "rx_kbps", "inactive_ms"):
            raise HTTPException(400, "不支持的指标")
        rows = db.station_series(station, seconds)
        by_st: dict[str, dict[str, list]] = {}
        for r in rows:
            d = by_st.setdefault(r["station"], {"ts": [], "v": []})
            if r.get(metric) is not None:
                d["ts"].append(r["ts"])
                d["v"].append(float(r[metric]))
        out = {}
        for st, d in by_st.items():
            out[st] = spectrogram(d["ts"], d["v"], fs=settings.db_hz,
                                  win_s=max(2.0, 32.0 / settings.db_hz),
                                  hop_s=max(0.2, 8.0 / settings.db_hz))
        return {"metric": metric, "seconds": seconds, "stations": out}

    @app.get("/api/stations")
    async def stations(seconds: float = Query(120.0, ge=5.0, le=3600.0)):
        rows = db.station_series(None, seconds, max_points=800)
        by_st: dict[str, dict] = {}
        for r in rows:
            d = by_st.setdefault(r["station"], {"ts": [], "signal": [], "ack_avg": [],
                                                "rx_kbps": [], "tx_kbps": [], "inactive_ms": []})
            d["ts"].append(r["ts"])
            d["signal"].append(r["signal"])
            d["ack_avg"].append(r["ack_avg"])
            d["rx_kbps"].append(r["rx_kbps"])
            d["tx_kbps"].append(r["tx_kbps"])
            d["inactive_ms"].append(r["inactive_ms"])
        return {"stations": by_st, "seconds": seconds}

    @app.get("/api/export/samples.csv")
    async def export_csv(seconds: float = Query(600.0, ge=5.0, le=86400.0)):
        rows = db.export_samples(seconds)
        buf = io.StringIO()
        cols = ["ts", "station", "signal", "signal_avg", "ack", "ack_avg", "inactive_ms",
                "tx_kbps", "rx_kbps", "tx_retries", "tx_packets", "source"]
        w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)
        buf.seek(0)
        return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                                 headers={"Content-Disposition": "attachment; filename=xrsense_samples.csv"})

    # ------------------------------------------------------------- websocket
    @app.websocket("/ws/live")
    async def ws_live(ws: WebSocket):
        await ws.accept()
        q = pipeline.subscribe()
        try:
            await ws.send_text(json.dumps({"type": "hello", "snapshot": pipeline.snapshot(),
                                           "status": pipeline.status()}, ensure_ascii=False))
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=5.0)
                    await ws.send_text(json.dumps(msg, ensure_ascii=False))
                except asyncio.TimeoutError:
                    await ws.send_text(json.dumps({"type": "ping", "t": time.time()}))
        except (WebSocketDisconnect, RuntimeError, ConnectionError):
            pass
        finally:
            pipeline.unsubscribe(q)

    # -------------------------------------------------------------- static UI
    if WEB_DIR.exists():
        app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")

    @app.exception_handler(Exception)
    async def unhandled(_request, exc):  # pragma: no cover
        log.exception("unhandled error: %s", exc)
        return JSONResponse(status_code=500, content={"error": str(exc)})

    return app


app = None  # created by cli / uvicorn factory


def get_app() -> FastAPI:
    return create_app()
