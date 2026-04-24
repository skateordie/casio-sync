#!/usr/bin/env bash
# Start/stop the Casio PDA dev server (HTTP + WebSocket bridge).
# Usage:
#   ./serve.sh start   — start the server (kills any existing instance)
#   ./serve.sh stop    — stop the server
#   ./serve.sh restart — restart the server
#   ./serve.sh status  — check if running

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PIDFILE="$SCRIPT_DIR/.serve.pid"
LOGFILE="$SCRIPT_DIR/.serve.log"
SERVER="$SCRIPT_DIR/ui/serve.py"

kill_existing() {
    # Kill by pidfile
    if [ -f "$PIDFILE" ]; then
        local pid
        pid=$(cat "$PIDFILE")
        if kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null
            wait "$pid" 2>/dev/null || true
            echo "Stopped server (pid $pid)"
        fi
        rm -f "$PIDFILE"
    fi

    # Kill any remaining instances on ports 8000/8001
    local pids
    pids=$(lsof -ti :8000,:8001 2>/dev/null || true)
    if [ -n "$pids" ]; then
        echo "$pids" | xargs kill 2>/dev/null || true
        sleep 0.5
        # Force kill stragglers
        pids=$(lsof -ti :8000,:8001 2>/dev/null || true)
        if [ -n "$pids" ]; then
            echo "$pids" | xargs kill -9 2>/dev/null || true
        fi
        echo "Killed processes on ports 8000/8001"
    fi
}

do_start() {
    kill_existing

    echo "Starting server..."
    python3 "$SERVER" > "$LOGFILE" 2>&1 &
    local pid=$!
    echo "$pid" > "$PIDFILE"

    # Wait briefly and check it didn't crash
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then
        echo "Server running (pid $pid)"
        echo "  HTTP:      http://localhost:8000"
        echo "  WebSocket: ws://localhost:8001"
        echo "  Log:       $LOGFILE"
    else
        echo "Server failed to start. Log:"
        cat "$LOGFILE"
        rm -f "$PIDFILE"
        exit 1
    fi
}

do_stop() {
    kill_existing
}

do_status() {
    if [ -f "$PIDFILE" ]; then
        local pid
        pid=$(cat "$PIDFILE")
        if kill -0 "$pid" 2>/dev/null; then
            echo "Server running (pid $pid)"
            return 0
        fi
    fi

    local pids
    pids=$(lsof -ti :8000,:8001 2>/dev/null || true)
    if [ -n "$pids" ]; then
        echo "Found processes on ports 8000/8001: $pids"
        return 0
    fi

    echo "Server not running"
    return 1
}

case "${1:-start}" in
    start)   do_start ;;
    stop)    do_stop ;;
    restart) do_stop; do_start ;;
    status)  do_status ;;
    *)       echo "Usage: $0 {start|stop|restart|status}"; exit 1 ;;
esac
