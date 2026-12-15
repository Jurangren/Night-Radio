#!/bin/bash
# 本地（非 Docker）开发启动：NCM API 代理 3001 + 电台主服务 3002
# 用法: ./start-local.sh [start|stop|restart|status|logs]
set -e
cd "$(dirname "$0")"
mkdir -p logs cache/tts
export PORT="${PORT:-3002}"
export NCM_PORT="${NCM_PORT:-3001}"
export NCM_API_BASE="${NCM_API_BASE:-http://127.0.0.1:3001}"

pids() { pgrep -f "node (ncm-server/app.js|server.js)" || true; }

stop_all() {
  for p in $(pids); do kill "$p" 2>/dev/null || true; done
  sleep 1
  for p in $(pids); do kill -9 "$p" 2>/dev/null || true; done
}

start_all() {
  stop_all
  setsid nohup node ncm-server/app.js > logs/ncm.log 2>&1 < /dev/null &
  sleep 2
  setsid nohup node server.js > logs/app.log 2>&1 < /dev/null &
  sleep 2
  status
}

status() {
  for port in "$NCM_PORT" "$PORT"; do
    code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$port/" || true)
    echo "  port $port -> HTTP $code"
  done
  ps -o pid,args -p $(pids | tr '\n' ',' | sed 's/,$//') 2>/dev/null || true
}

case "${1:-start}" in
  start) start_all ;;
  stop) stop_all; echo "stopped" ;;
  restart) start_all ;;
  status) status ;;
  logs) tail -n 30 logs/ncm.log; echo '---'; tail -n 30 logs/app.log ;;
  *) echo "usage: $0 [start|stop|restart|status|logs]" ;;
esac
