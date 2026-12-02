#!/bin/bash
# run: ./run.sh [port]   stop: ./stop.sh
cd "$(dirname "$0")"
PORT="${1:-8099}"
if [ -f .pid ] && kill -0 "$(cat .pid)" 2>/dev/null; then
  echo "already running: http://localhost:$PORT (pid $(cat .pid))"
  exit 0
fi
[ -f index.json ] || python3 scan.py
nohup python3 server.py "$PORT" > server.log 2>&1 &
echo $! > .pid
sleep 1
echo "up: http://localhost:$PORT (pid $(cat .pid), log server.log)"
