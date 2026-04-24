#!/usr/bin/env python3
"""Dev server: static files (HTTP) + WebSocket serial bridge (pyftdi).

The browser UI connects via WebSocket for serial I/O, bypassing the
broken macOS FTDI kernel driver RX path.

Usage:
    python3 serve.py [--port 8000]
"""

import argparse
import asyncio
import json
import logging
import sys
from http.server import SimpleHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

import websockets

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from casio.serial import FtdiPort

log = logging.getLogger("bridge")

ftdi: FtdiPort | None = None


async def handle_ws(ws):
    """Handle WebSocket serial I/O.

    Messages (JSON):
      → {"cmd":"open","serial":null,"baud":9600}
      ← {"ok":true}
      → {"cmd":"write","data":[0xBD,...]}
      ← {"ok":true}
      → {"cmd":"read","size":1,"timeout":30}
      ← {"ok":true,"data":[...]}
      → {"cmd":"close"}
    """
    global ftdi
    log.info("WS connected")

    try:
        async for raw in ws:
            try:
                msg = json.loads(raw)
                cmd = msg.get("cmd")

                if cmd == "open":
                    if ftdi:
                        try: ftdi.close()
                        except: pass
                    ftdi = FtdiPort(
                        serial_number=msg.get("serial") or None,
                        baudrate=msg.get("baud", 9600),
                        timeout=msg.get("timeout", 30),
                        verbose=True,
                    )
                    await ws.send(json.dumps({"ok": True}))

                elif cmd == "write":
                    if not ftdi:
                        await ws.send(json.dumps({"ok": False, "error": "not open"}))
                        continue
                    ftdi.write(bytes(msg["data"]))
                    await ws.send(json.dumps({"ok": True}))

                elif cmd == "read":
                    if not ftdi:
                        await ws.send(json.dumps({"ok": False, "error": "not open"}))
                        continue
                    size = msg.get("size", 1)
                    timeout = msg.get("timeout", ftdi.timeout)
                    old = ftdi.timeout
                    ftdi.timeout = timeout
                    try:
                        if size == 1:
                            b = await asyncio.get_event_loop().run_in_executor(
                                None, ftdi.read_byte)
                            await ws.send(json.dumps({"ok": True, "data": [b]}))
                        else:
                            data = await asyncio.get_event_loop().run_in_executor(
                                None, ftdi.read_exactly, size)
                            await ws.send(json.dumps({"ok": True, "data": list(data)}))
                    except (TimeoutError, Exception) as e:
                        await ws.send(json.dumps({"ok": False, "error": str(e)}))
                    finally:
                        ftdi.timeout = old

                elif cmd == "close":
                    if ftdi:
                        ftdi.close()
                        ftdi = None
                    await ws.send(json.dumps({"ok": True}))

                elif cmd == "ping":
                    await ws.send(json.dumps({"ok": True, "connected": ftdi is not None}))

                else:
                    await ws.send(json.dumps({"ok": False, "error": f"unknown: {cmd}"}))

            except Exception as e:
                log.exception("Error")
                try:
                    await ws.send(json.dumps({"ok": False, "error": str(e)}))
                except: pass

    except websockets.ConnectionClosed:
        pass
    log.info("WS disconnected")


def run_http(port):
    """Serve static files on HTTP."""
    import os
    os.chdir(Path(__file__).parent)

    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            pass  # quiet

    server = HTTPServer(("localhost", port), Handler)
    log.info(f"HTTP server on http://localhost:{port}")
    server.serve_forever()


async def main(args):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")

    # HTTP server in background thread
    http_thread = Thread(target=run_http, args=(args.port,), daemon=True)
    http_thread.start()

    # WebSocket server on port+1
    ws_port = args.port + 1
    async with websockets.serve(handle_ws, "localhost", ws_port):
        log.info(f"WebSocket on ws://localhost:{ws_port}")
        log.info("Ready!")
        await asyncio.Future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    try:
        asyncio.run(main(args))
    except KeyboardInterrupt:
        pass
