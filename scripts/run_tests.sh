#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ -x "$ROOT/.venv/bin/python" ]; then PY="$ROOT/.venv/bin/python"; else PY="${XRS_PYTHON:-python3}"; fi
exec env PYTHONPATH=backend "$PY" -m pytest tests -q "$@"
