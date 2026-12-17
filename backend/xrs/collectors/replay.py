"""Replay a recorded JSONL telemetry file (as produced by the recorder)."""
from __future__ import annotations

import asyncio
import json
import pathlib
import time
from typing import Callable

from ..config import Settings


class ReplaySource:
    def __init__(self, settings: Settings, on_batch: Callable[[list[dict]], None],
                 on_status: Callable[[dict], None] | None = None):
        self.s = settings
        self.on_batch = on_batch
        self.on_status = on_status
        self.status = {"connected": True, "mode": "replay", "file": settings.replay_file,
                       "progress": 0.0, "groups": 0, "index": 0, "last_ok": None}

    def _load_groups(self) -> list[list[dict]]:
        path = pathlib.Path(self.s.replay_file)
        groups: dict[float, list[dict]] = {}
        with path.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if obj.get("_meta"):
                    continue
                ts = obj.get("ts")
                if ts is None:
                    continue
                obj["source"] = "replay"
                # group samples of one poll together (same timestamp)
                groups.setdefault(round(float(ts), 3), []).append(obj)
        keys = sorted(groups)
        return [groups[k] for k in keys]

    async def run(self, stop: asyncio.Event) -> None:
        try:
            groups = await asyncio.to_thread(self._load_groups)
        except Exception as exc:  # noqa: BLE001
            self.status["connected"] = False
            self.status["error"] = str(exc)
            if self.on_status:
                self.on_status(dict(self.status))
            return
        if not groups:
            self.status["connected"] = False
            self.status["error"] = "录制文件为空"
            return
        self.status["groups"] = len(groups)
        speed = max(0.1, float(self.s.replay_speed or 1.0))
        while not stop.is_set():
            t_wall0 = time.monotonic()
            # original timeline from per-sample ts
            orig: list[float] = []
            for g in groups:
                orig.append(min(x["ts"] for x in g))
            t_orig0 = orig[0]
            for i, g in enumerate(groups):
                if stop.is_set():
                    break
                wait = (orig[i] - t_orig0) / speed - (time.monotonic() - t_wall0)
                if wait > 0:
                    try:
                        await asyncio.wait_for(stop.wait(), timeout=min(wait, 5.0))
                        if stop.is_set():
                            break
                    except asyncio.TimeoutError:
                        pass
                    # coarse re-check for long waits
                    while wait > 6.0 and not stop.is_set():
                        await asyncio.sleep(5.0)
                        wait = (orig[i] - t_orig0) / speed - (time.monotonic() - t_wall0)
                now = time.time()
                batch = []
                for x in g:
                    y = dict(x)
                    y["ts"] = now
                    batch.append(y)
                self.on_batch(batch)
                self.status["index"] = i + 1
                self.status["progress"] = round((i + 1) / len(groups), 3)
                self.status["last_ok"] = now
                if self.on_status and (i % 10 == 0):
                    self.on_status(dict(self.status))
            if not self.s.replay_loop:
                break
            await asyncio.sleep(0.5)
        self.status["connected"] = False

    def close(self) -> None:
        pass
