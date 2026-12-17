"""XRSense configuration and paths."""
from __future__ import annotations

import json
import os
import pathlib
from dataclasses import dataclass, asdict, fields

ROOT = pathlib.Path(__file__).resolve().parents[2]
DATA_DIR = pathlib.Path(os.environ.get("XRS_DATA_DIR", str(ROOT / "data")))
WEB_DIR = ROOT / "web"
CONFIG_PATH = DATA_DIR / "config.json"
ZONES_PATH = DATA_DIR / "zones.json"

DEFAULT_ZONES = {
    "room": {"width": 8.0, "height": 6.0, "unit": "m"},
    "router": {"x": 4.0, "y": 0.35},
    "zones": [
        {"id": "zoneA", "name": "沙发区", "color": "#22d3ee", "x": 0.5, "y": 3.5, "w": 3.0, "h": 2.1},
        {"id": "zoneB", "name": "书桌区", "color": "#a78bfa", "x": 4.9, "y": 0.9, "w": 2.6, "h": 2.2},
        {"id": "zoneC", "name": "门口区", "color": "#f59e0b", "x": 0.4, "y": 0.4, "w": 2.0, "h": 1.9},
    ],
}


def load_zones() -> dict:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if ZONES_PATH.exists():
        try:
            return json.loads(ZONES_PATH.read_text())
        except Exception:
            pass
    return json.loads(json.dumps(DEFAULT_ZONES))


def save_zones(zones: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ZONES_PATH.write_text(json.dumps(zones, indent=2, ensure_ascii=False))


@dataclass
class Settings:
    # --- router (read-only SSH telemetry collector, T0) ---
    router_host: str = "192.168.1.1"
    router_port: int = 22
    router_user: str = "root"
    wifi_iface: str = "ap-mld0"  # XR1710G MLO AP interface; adjust to your setup
    poll_hz: float = 10.0

    # --- data source: idle | live | synthetic | replay ---
    source: str = "live"
    replay_file: str = ""
    replay_speed: float = 1.0
    replay_loop: bool = True

    # --- persistence ---
    db_hz: float = 5.0
    history_keep_hours: float = 72.0

    # --- detectors ---
    motion_enter: float = 1.0        # motion index threshold to become occupied
    motion_exit: float = 0.5         # below this counts as quiet
    presence_enter_s: float = 1.5    # debounce before declaring occupied
    presence_exit_s: float = 30.0    # quiet time before declaring empty
    zone_window_s: float = 2.5       # feature window for zone classification
    zone_hop_s: float = 1.25         # window hop / prediction interval
    zone_min_confidence: float = 0.55
    zone_stable_n: int = 2           # consecutive windows needed to change zone

    # --- synthetic simulator (dev / demo only; always labelled synthetic) ---
    synthetic_seed: int = 42
    synthetic_dwell_s: float = 9.0

    # --- API ---
    api_host: str = "127.0.0.1"
    api_port: int = 8765

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def load(cls) -> "Settings":
        s = cls()
        if CONFIG_PATH.exists():
            try:
                raw = json.loads(CONFIG_PATH.read_text())
                names = {f.name for f in fields(cls)}
                for k, v in raw.items():
                    if k in names and v is not None:
                        cur = getattr(s, k)
                        try:
                            setattr(s, k, type(cur)(v) if cur is not None else v)
                        except (TypeError, ValueError):
                            pass
            except Exception:
                pass
        # env overrides (deployment convenience)
        for env_key, attr in (("XRS_ROUTER_HOST", "router_host"),
                              ("XRS_ROUTER_PORT", "router_port"),
                              ("XRS_SOURCE", "source")):
            if env_key in os.environ:
                try:
                    cur = getattr(s, attr)
                    setattr(s, attr, type(cur)(os.environ[env_key]))
                except ValueError:
                    pass
        return s

    def save(self) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        CONFIG_PATH.write_text(json.dumps(self.to_dict(), indent=2, ensure_ascii=False))

    def update(self, patch: dict) -> dict:
        allowed = {f.name for f in fields(self)}
        changed = {}
        for k, v in patch.items():
            if k not in allowed or v is None:
                continue
            cur = getattr(self, k)
            try:
                nv = type(cur)(v) if cur is not None else v
            except (TypeError, ValueError):
                continue
            if nv != cur:
                setattr(self, k, nv)
                changed[k] = nv
        if changed:
            self.save()
        return changed
