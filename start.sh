#!/bin/bash
set -e
cd "$(dirname "$0")"

export PORT="${PORT:-3002}"
export NCM_API_BASE="${NCM_API_BASE:-http://localhost:3001}"

(cd ncm-server && node app.js) &
NCM_PID=$!
trap 'kill $NCM_PID 2>/dev/null || true' EXIT

sleep 2
node server.js
