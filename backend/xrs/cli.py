"""XRSense CLI: serve the API/UI, run collectors, selftest, IQ analysis."""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
import time

from .config import DATA_DIR, ROOT, Settings


def cmd_serve(args) -> int:
    import uvicorn

    settings = Settings.load()
    if args.host:
        settings.api_host = args.host
    if args.port:
        settings.api_port = args.port
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from .api import create_app
    app = create_app(settings)
    uvicorn.run(app, host=settings.api_host, port=settings.api_port, log_level="info")
    return 0


def cmd_collect(args) -> int:
    """Headless collector: runs pipeline for N seconds and prints a summary."""
    from .db import Database
    from .pipeline import SensePipeline

    async def run():
        settings = Settings.load()
        settings.source = args.mode
        if args.replay_file:
            settings.replay_file = args.replay_file
        db = Database(args.db or None)
        p = SensePipeline(settings, db)
        await p.start()
        t0 = time.time()
        last = 0.0
        try:
            while time.time() - t0 < args.duration:
                await asyncio.sleep(0.2)
                now = time.time()
                if now - last >= 1.0:
                    last = now
                    s = p.snapshot()
                    print(f"[{now - t0:5.1f}s] src={s['source']:9s} motion={s['motion']:.2f} "
                          f"presence={int(s['presence'])} zone={s['zone']} "
                          f"conf={s['zone_confidence']:.2f} stations={len(s['stations'])}")
        finally:
            await p.shutdown()
        print(json.dumps({"events": len(db.list_events(limit=1000))}))
        db.close()

    asyncio.run(run())
    return 0


def cmd_selftest(args) -> int:
    """End-to-end synthetic acceptance run: calibrate -> train -> detect."""
    from .selftest import run_selftest
    ok = asyncio.run(run_selftest(speed=args.speed, verbose=True))
    print("SELFTEST", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def cmd_iq(args) -> int:
    from .iq import analyze_captures, load_dump
    caps = load_dump(args.path)
    res = analyze_captures(caps)
    print(json.dumps(res, ensure_ascii=False, indent=2)[:8000])
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="xrs")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("serve", help="启动后端 + Web 界面")
    p.add_argument("--host", default=None)
    p.add_argument("--port", type=int, default=None)
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("collect", help="无界面采集（live/synthetic/replay）")
    p.add_argument("--mode", choices=["live", "synthetic", "replay"], default="live")
    p.add_argument("--duration", type=float, default=30.0)
    p.add_argument("--replay-file", default=None)
    p.add_argument("--db", default=None)
    p.set_defaults(func=cmd_collect)

    p = sub.add_parser("selftest", help="合成数据端到端自测")
    p.add_argument("--speed", type=float, default=40.0, help="时间加速倍数")
    p.set_defaults(func=cmd_selftest)

    p = sub.add_parser("iq-analyze", help="分析 MT7996 频谱 IQ dump")
    p.add_argument("path")
    p.set_defaults(func=cmd_iq)

    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.path.insert(0, str(ROOT / "backend"))
    raise SystemExit(main())
