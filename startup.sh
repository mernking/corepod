#!/bin/sh
set -eu
cd /workspace
# :8081 is QA-only — a revive must never inherit a stale built-output preview.
node scripts/preview.mjs stop || true

if ! curl -sf -o /dev/null --max-time 1 http://127.0.0.1:8090/api/health; then
  if [ -x /workspace/booth/target/release/booth-server ]; then
    mkdir -p /workspace/booth-data
    BOOTH_DATA=/workspace/booth-data /workspace/booth/target/release/booth-server >>/tmp/booth-server.log 2>&1 &
  elif [ -x /workspace/booth/target/debug/booth-server ]; then
    mkdir -p /workspace/booth-data
    BOOTH_DATA=/workspace/booth-data /workspace/booth/target/debug/booth-server >>/tmp/booth-server.log 2>&1 &
  fi
fi

if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
npm run dev >>/tmp/app-startup.log 2>&1 &
