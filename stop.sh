#!/bin/bash
# stop: ./stop.sh
cd "$(dirname "$0")"
[ -f .pid ] && kill "$(cat .pid)" 2>/dev/null && rm .pid && echo "stopped" || echo "not running"
