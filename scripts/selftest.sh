#!/usr/bin/env bash
# End-to-end synthetic validation (calibration -> training -> presence/zone tracking).
# Takes ~95 s and never touches the router.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ -x "$ROOT/.venv/bin/python" ]; then PY="$ROOT/.venv/bin/python"; else PY="${XRS_PYTHON:-python3}"; fi
exec env PYTHONPATH=backend XRS_DATA_DIR="${XRS_DATA_DIR:-/tmp/xrs-selftest}" \
  "$PY" -m xrs.cli selftest "$@"
