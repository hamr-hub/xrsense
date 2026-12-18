"""T0 collector: read-only Wi-Fi link telemetry from the XR1710G over SSH.

Polls `iw dev <iface> station dump` at a fixed rate through a persistent
paramiko connection.  It never modifies router state.
"""
from __future__ import annotations

import asyncio
import re
import time
from typing import Callable

import paramiko

from ..config import Settings

_STATION_RE = re.compile(r"^Station\s+([0-9a-fA-F:]{17})")
_ACK_RE = re.compile(r"^avg ack signal:\s*(-?\d+)")
_LAST_ACK_RE = re.compile(r"^last ack signal:\s*(-?\d+)")
_BW_RE = re.compile(r"(\d+)MHz")
_NSS_RE = re.compile(r"NSS (\d+)")
_MCS_RE = re.compile(r"MCS (\d+)")


def _num(tok: str) -> float | None:
    try:
        return float(tok)
    except (TypeError, ValueError):
        return None


def _parse_rate(text: str) -> dict:
    out = {"kbps": None, "bw": None, "mcs": None, "nss": None}
    parts = text.split()
    if parts:
        out["kbps"] = _num(parts[0])
    m = _BW_RE.search(text)
    if m:
        out["bw"] = float(m.group(1))
    m = _NSS_RE.search(text)
    if m:
        out["nss"] = int(m.group(1))
    m = _MCS_RE.search(text)
    if m:
        out["mcs"] = int(m.group(1))
    return out


def parse_station_dump(text: str, ts: float | None = None, source: str = "live") -> list[dict]:
    """Parse `iw dev <iface> station dump` output into flat sample dicts."""
    ts = ts if ts is not None else time.time()
    samples: list[dict] = []
    cur: dict | None = None

    def finish():
        nonlocal cur
        if cur is not None:
            cur["ts"] = ts
            cur["source"] = source
            samples.append(cur)
            cur = None

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        m = _STATION_RE.match(line)
        if m:
            finish()
            cur = {
                "station": m.group(1).lower(),
                "signal": None, "signal_avg": None, "ack": None, "ack_avg": None,
                "inactive_ms": None, "tx_kbps": None, "rx_kbps": None,
                "tx_nss": None, "rx_nss": None, "rx_bw": None,
                "tx_bw": None, "tx_mcs": None, "rx_mcs": None,
                "tx_packets": None, "tx_retries": None, "tx_failed": None,
                "rx_packets": None, "tx_bytes": None, "rx_bytes": None,
                "connected_s": None,
            }
            continue
        if cur is None:
            continue
        if line.startswith("signal:"):
            cur["signal"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("signal avg:"):
            cur["signal_avg"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("inactive time:"):
            cur["inactive_ms"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("rx bytes:"):
            cur["rx_bytes"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("rx packets:"):
            cur["rx_packets"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("tx bytes:"):
            cur["tx_bytes"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("tx packets:"):
            cur["tx_packets"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("tx retries:"):
            cur["tx_retries"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("tx failed:"):
            cur["tx_failed"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("tx bitrate:"):
            r = _parse_rate(line.split(":", 1)[1].strip())
            cur["tx_kbps"] = r["kbps"]
            cur["tx_bw"] = r["bw"]
            cur["tx_mcs"] = r["mcs"]
            cur["tx_nss"] = r["nss"]
        elif line.startswith("rx bitrate:"):
            r = _parse_rate(line.split(":", 1)[1].strip())
            cur["rx_kbps"] = r["kbps"]
            cur["rx_bw"] = r["bw"]
            cur["rx_mcs"] = r["mcs"]
            cur["rx_nss"] = r["nss"]
        elif line.startswith("last ack signal:"):
            m2 = _LAST_ACK_RE.match(line)
            if m2:
                cur["ack"] = float(m2.group(1))
            else:
                cur["ack"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("avg ack signal:"):
            m2 = _ACK_RE.match(line)
            if m2:
                cur["ack_avg"] = float(m2.group(1))
            else:
                cur["ack_avg"] = _num(line.split(":", 1)[1].strip().split()[0])
        elif line.startswith("connected time:"):
            cur["connected_s"] = _num(line.split(":", 1)[1].strip().split()[0])
    finish()
    return samples


class RouterSSHCollector:
    """Async wrapper around a persistent paramiko SSH connection."""

    def __init__(self, settings: Settings, on_batch: Callable[[list[dict]], None],
                 on_status: Callable[[dict], None] | None = None):
        self.s = settings
        self.on_batch = on_batch
        self.on_status = on_status
        self._client: paramiko.SSHClient | None = None
        self.status: dict = {
            "connected": False, "last_ok": None, "last_error": None,
            "latency_ms": None, "rate_hz": None, "polls": 0, "fails": 0,
        }
        self._poll_times: list[float] = []
        self._channel_info: dict = {}

    # -- connection -------------------------------------------------------
    def _connect_sync(self) -> paramiko.SSHClient:
        c = paramiko.SSHClient()
        c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        c.connect(
            self.s.router_host, port=self.s.router_port, username=self.s.router_user,
            timeout=6, banner_timeout=6, auth_timeout=6, look_for_keys=True,
            allow_agent=False,
        )
        t = c.get_transport()
        if t is not None:
            t.set_keepalive(10)
        return c

    def _ensure(self) -> paramiko.SSHClient:
        if self._client is None:
            self._client = self._connect_sync()
        else:
            t = self._client.get_transport()
            if t is None or not t.is_active():
                try:
                    self._client.close()
                except Exception:
                    pass
                self._client = self._connect_sync()
        return self._client

    def _poll_sync(self) -> tuple[list[dict], float, dict | None]:
        c = self._ensure()
        cmd = (f"printf '@T '; cut -d' ' -f1 /proc/uptime; "
               f"iw dev {self.s.wifi_iface} station dump 2>/dev/null; echo '@E'")
        t0 = time.time()
        _stdin, stdout, _stderr = c.exec_command(cmd, timeout=3)
        text = stdout.read().decode("utf-8", "replace")
        dt = time.time() - t0
        samples = parse_station_dump(text, ts=time.time(), source="live")
        info = None
        # occasionally also fetch interface info (channel / bandwidth)
        if self.status["polls"] % 20 == 0:
            try:
                _in, out2, _er = c.exec_command(f"iw dev {self.s.wifi_iface} info 2>/dev/null",
                                                timeout=3)
                txt = out2.read().decode("utf-8", "replace")
                info = {}
                for ln in txt.splitlines():
                    ln = ln.strip()
                    if ln.startswith("channel"):
                        info["channel_line"] = ln
                    elif ln.startswith("txpower"):
                        info["txpower"] = ln
                m = re.search(r"channel\s+(\d+)\s+\((\d+) MHz\),\s+width\s+(\d+) MHz", txt)
                if m:
                    info["channel"] = int(m.group(1))
                    info["freq_mhz"] = int(m.group(2))
                    info["width_mhz"] = int(m.group(3))
                elif re.search(r"channel\s+(\d+)\s+\((\d+) MHz\)", txt):
                    m = re.search(r"channel\s+(\d+)\s+\((\d+) MHz\)", txt)
                    info["channel"] = int(m.group(1))
                    info["freq_mhz"] = int(m.group(2))
                uw = re.search(r"width:\s*(\d+)\s*MHz", txt)
                if uw:
                    info["width_mhz"] = int(uw.group(1))
            except Exception:
                info = None
        return samples, dt, info

    # -- main loop --------------------------------------------------------
    async def run(self, stop: asyncio.Event) -> None:
        period = 1.0 / max(0.5, self.s.poll_hz)
        fail_backoff = 1.0
        while not stop.is_set():
            t_start = time.monotonic()
            try:
                samples, dt, info = await asyncio.to_thread(self._poll_sync)
                now = time.time()
                self.status["polls"] += 1
                self.status["last_ok"] = now
                self.status["latency_ms"] = round(dt * 1000, 2)
                self.status["connected"] = True
                self.status["last_error"] = None
                self.status["stations"] = len(samples)
                if info:
                    self._channel_info.update(info)
                    self.status.update({k: v for k, v in info.items() if k != "channel_line"})
                self._poll_times.append(now)
                self._poll_times = [t for t in self._poll_times if now - t <= 5.0]
                if len(self._poll_times) > 1:
                    self.status["rate_hz"] = round(
                        len(self._poll_times) / (self._poll_times[-1] - self._poll_times[0]), 1)
                fail_backoff = 1.0
                # Always deliver the batch (even when empty) so the motion
                # estimator decays and a presence session can expire after the
                # last client disconnects instead of freezing forever.
                self.on_batch(samples)
                if self.on_status:
                    self.on_status(dict(self.status))
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - collector must never die
                self.status["fails"] += 1
                self.status["connected"] = False
                self.status["last_error"] = f"{type(exc).__name__}: {exc}"
                if self.on_status:
                    self.on_status(dict(self.status))
                try:
                    if self._client is not None:
                        self._client.close()
                except Exception:
                    pass
                self._client = None
                await asyncio.sleep(fail_backoff)
                fail_backoff = min(10.0, fail_backoff * 2)
                continue
            elapsed = time.monotonic() - t_start
            await asyncio.sleep(max(0.0, period - elapsed))

    def close(self) -> None:
        try:
            if self._client is not None:
                self._client.close()
        except Exception:
            pass
        self._client = None
        self.status["connected"] = False
