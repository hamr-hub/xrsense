#!/usr/bin/env bash
# Start the XRSense web console + API.
#   scripts/run_server.sh                 # live T0 collection from XR1710G (default)
#   XRS_SOURCE=synthetic scripts/run_server.sh
#   XRS_DATA_DIR=/tmp/xrs scripts/run_server.sh --port 8765
#   scripts/run_server.sh --host 0.0.0.0   # expose on LAN (optional)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ -x "$ROOT/.venv/bin/python" ]; then PY="$ROOT/.venv/bin/python"; else PY="${XRS_PYTHON:-python3}"; fi
exec env PYTHONPATH=backend "$PY" -m xrs.cli serve "$@"
