"""Synthetic telemetry source for development / demo.

Every sample produced here is flagged `source="synthetic"` and every UI view
that shows it must label it as synthetic (模拟) data.  It is *not* a model of
real hardware accuracy.
"""
from __future__ import annotations

import asyncio
import math
import random
import time
from typing import Callable

from ..config import Settings

SYN_STATIONS = [
    {"mac": "02:00:00:00:00:01", "ack": -55.0, "sig": -56.0, "rx": 432.3, "tx": 432.3},
    {"mac": "02:00:00:00:00:02", "ack": -59.0, "sig": -57.0, "rx": 288.2, "tx": 432.3},
]

# per-zone static signature: name + [(ack offset, signal offset, rx factor) per station]
SYN_ZONES = {
    "zoneA": ("沙发区", [(+1.8, +1.2, 0.90), (-2.2, -1.5, 1.15)]),
    "zoneB": ("书桌区", [(-2.4, -1.8, 1.10), (+1.4, +1.0, 0.85)]),
    "zoneC": ("门口区", [(+0.5, +2.2, 0.82), (+2.0, -1.2, 0.95)]),
}

RATE_STEPS = [6.0, 43.3, 86.0, 144.1, 216.7, 288.2, 432.3, 576.4, 720.7, 960.7]


def _quantize_rate(kbps: float) -> float:
    """Map to a nearby realistic MCS rate step."""
    return min(RATE_STEPS, key=lambda r: abs(r - kbps))


class SyntheticSource:
    # (AR1 phi, ack sigma dB, signal sigma dB) per occupancy state.  "empty" is
    # quantisation-dominated noise -> motion index ~0.1-0.3 with scale 1.0;
    # "still" (occupant present, not moving) sits around ~0.6-0.9, above the
    # default exit threshold 0.5 but around the enter threshold 1.0, while
    # "moving" is ~1.5-3.
    NOISE = {
        "moving": (0.55, 2.4, 1.8),
        "still": (0.80, 0.28, 0.23),
        "empty": (0.85, 0.06, 0.05),
    }

    def __init__(self, settings: Settings, on_batch: Callable[[list[dict]], None],
                 on_status: Callable[[dict], None] | None = None):
        self.s = settings
        self.on_batch = on_batch
        self.on_status = on_status
        self.status: dict = {"connected": True, "mode": "synthetic", "last_ok": None}
        self._rng = random.Random(settings.synthetic_seed)
        self._n = 0
        self._t0: float | None = None
        self._ack_noise = [0.0] * len(SYN_STATIONS)
        self._sig_noise = [0.0] * len(SYN_STATIONS)
        self._drift = [0.0] * len(SYN_STATIONS)
        self._rx_mul = [1.0] * len(SYN_STATIONS)
        self._forced: dict | None = None
        self._cum = {st["mac"]: {"tx_packets": 0.0, "rx_packets": 0.0, "tx_bytes": 0.0,
                                 "rx_bytes": 0.0, "tx_retries": 0.0, "tx_failed": 0.0,
                                 "connected_s": 3600.0} for st in SYN_STATIONS}

    # -- scenario ---------------------------------------------------------
    def _scenario(self) -> list[dict]:
        dwell = max(2.0, self.s.synthetic_dwell_s)
        motion_s = min(3.0, dwell * 0.35)
        phases = [{"zone": None, "motion": 0.0, "dur": dwell}]
        for z in ("zoneA", "zoneB", "zoneC"):
            phases.append({"zone": z, "motion": 1.0, "dur": motion_s})
            phases.append({"zone": z, "motion": 0.0, "dur": max(1.0, dwell - motion_s)})
        return phases

    def _phase_at(self, el: float) -> tuple[dict, float]:
        phases = self._scenario()
        total = sum(p["dur"] for p in phases)
        t = el % total
        acc = 0.0
        for p in phases:
            if t < acc + p["dur"]:
                return p, t - acc
            acc += p["dur"]
        return phases[-1], 0.0

    def force(self, zone: str | None, motion: float = 0.0) -> None:
        """Test hook: pin the simulated occupant state (used by selftest calibration)."""
        self._forced = {"zone": zone, "motion": float(motion), "since": time.time()}

    def clear_force(self) -> None:
        self._forced = None
        self._t0 = time.time()

    def _state(self, now: float) -> tuple[dict, float]:
        self._t0 = self._t0 or now
        if self._forced is not None:
            return self._forced, now - self._forced["since"]
        return self._phase_at(now - self._t0)

    def current_truth(self, now: float | None = None) -> dict:
        now = now or time.time()
        phase, in_phase = self._state(now)
        return {"zone": phase["zone"], "motion": phase["motion"], "in_phase_s": in_phase,
                "synthetic": True, "forced": self._forced is not None}

    # -- tick -------------------------------------------------------------
    def _tick(self) -> list[dict]:
        now = time.time()
        phase, in_phase = self._state(now)
        zone = phase["zone"]
        moving = phase["motion"] > 0.5
        dt = 1.0 / max(0.5, self.s.poll_hz)
        out: list[dict] = []
        for i, st in enumerate(SYN_STATIONS):
            ack_off = sig_off = 0.0
            rx_factor = 1.0
            if zone is not None:
                ack_off, sig_off, rx_factor = SYN_ZONES[zone][1][i]
            # coloured (AR1) fast noise + slow OU drift
            key = "moving" if moving else ("still" if zone is not None else "empty")
            phi, sigma_ack, sigma_sig = self.NOISE[key]
            self._ack_noise[i] = phi * self._ack_noise[i] + self._rng.gauss(0, sigma_ack)
            self._sig_noise[i] = phi * self._sig_noise[i] + self._rng.gauss(0, sigma_sig)
            self._drift[i] += -self._drift[i] * 0.002 + self._rng.gauss(0, 0.03)
            ack = round(st["ack"] + ack_off + self._ack_noise[i] + self._drift[i])
            sig = round(st["sig"] + sig_off + self._sig_noise[i] + self._drift[i] * 0.8)
            # bitrate: faster when quiet, jitter under motion
            target_rx = st["rx"] * rx_factor * (1.0 + (self._rng.gauss(0, 0.22) if moving else 0.0))
            self._rx_mul[i] = 0.7 * self._rx_mul[i] + 0.3 * (target_rx / st["rx"])
            rx_rate = _quantize_rate(st["rx"] * self._rx_mul[i])
            tx_rate = _quantize_rate(min(st["tx"], rx_rate))
            c = self._cum[st["mac"]]
            pkts = 28 if moving else 9
            c["rx_packets"] += pkts
            c["tx_packets"] += pkts
            c["rx_bytes"] += pkts * 1200
            c["tx_bytes"] += pkts * 900
            if moving:
                c["tx_retries"] += self._rng.randint(0, 3)
                if self._rng.random() < 0.08:
                    c["tx_failed"] += 1
            c["connected_s"] += dt
            out.append({
                "ts": now, "source": "synthetic", "station": st["mac"],
                "signal": float(sig), "signal_avg": float(sig),
                "ack": float(ack), "ack_avg": float(ack),
                "inactive_ms": float(self._rng.randint(0, 25) if not moving else self._rng.randint(0, 8)),
                "tx_kbps": tx_rate, "rx_kbps": rx_rate,
                "tx_nss": 2, "rx_nss": 2, "rx_bw": 160.0,
                "tx_packets": c["tx_packets"], "tx_retries": c["tx_retries"],
                "tx_failed": c["tx_failed"], "rx_packets": c["rx_packets"],
                "tx_bytes": c["tx_bytes"], "rx_bytes": c["rx_bytes"],
                "connected_s": c["connected_s"],
                "syn_zone": zone, "syn_motion": phase["motion"],
            })
        self._n += 1
        return out

    async def run(self, stop: asyncio.Event) -> None:
        period = 1.0 / max(0.5, self.s.poll_hz)
        while not stop.is_set():
            t0 = time.monotonic()
            batch = self._tick()
            self.status["last_ok"] = time.time()
            self.status["rate_hz"] = self.s.poll_hz
            self.status["polls"] = getattr(self, "_polls", 0) + 1
            self._polls = self.status["polls"]
            self.on_batch(batch)
            if self.on_status:
                self.on_status(dict(self.status))
            await asyncio.sleep(max(0.0, period - (time.monotonic() - t0)))

    def close(self) -> None:
        pass
