#!/usr/bin/env bash
set -euo pipefail

if ! command -v luajit >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq luajit
fi

npm install --no-audit --no-fund --silent

if ! python3 -c "import pymorphy3" >/dev/null 2>&1; then
  python3 -m pip install --quiet -r tools/requirements.txt \
    || python3 -m pip install --quiet --break-system-packages -r tools/requirements.txt
fi
