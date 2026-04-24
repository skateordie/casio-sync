"""Protocol connection: frame reading/writing and connection state machine."""

import logging
import time
from enum import IntEnum
from . import protocol as P
from .serial import FtdiPort

log = logging.getLogger(__name__)


class ConnState(IntEnum):
    DISCONNECTED = 0
    IDENTIFIED = 1
    CONNECTED = 2
    SYNCING = 3


class Connection:
    """Manages the PCSync protocol connection to a Casio device."""

    def __init__(self, port: FtdiPort):
        self.port = port
        self.state = ConnState.DISCONNECTED

    def connect(self):
        """Wait for device identification and start a sync session.

        Protocol flow (from FA-128 Portmon captures):
        1. Device sends Identify
        2. PC sends FullSync (05) → device sends second Identify
        3. PC sends SyncStart (02) → device sends CategoryStatus
        """
        if self.state != ConnState.DISCONNECTED:
            raise RuntimeError(f"connect: already in state {self.state.name}")

        # Wait for Identify frame
        frame = self.read_frame()
        self.state = ConnState.IDENTIFIED
        log.info("Device identified")

        # FullSync (05) → second Identify → SyncStart (02)
        # FullSync requests all data; without it, only changes since last sync.
        self.send_command(P.CMD_FULL_SYNC)
        frame = self.read_frame()
        log.info("Second identify received")
        self.send_command(P.CMD_SYNC_START)

        self.state = ConnState.CONNECTED
        log.info("Connected")

    def close(self):
        """Send disconnect and reset state."""
        if self.state == ConnState.DISCONNECTED:
            return
        try:
            self.send_command(P.CMD_DISCONNECT)
        except Exception as e:
            log.warning(f"disconnect error: {e}")
        self.state = ConnState.DISCONNECTED

    # -- Frame I/O --

    def read_frame(self) -> bytes:
        """Read a complete frame from the device.

        Skips leading BD bytes and garbage until EA header.
        Returns payload after EA: [12 cmd payload... checksum].
        Verifies checksum.
        """
        # Skip BD prefixes and garbage until EA
        skipped = 0
        while True:
            b = self.port.read_byte()
            if b == P.HEADER_EA:
                break
            if b != P.SYNC:
                skipped += 1
                if skipped > 256:
                    raise RuntimeError(f"too many garbage bytes (last: 0x{b:02X})")
                continue

        # Read model byte
        model = self.port.read_byte()
        if model != P.HEADER_MODEL:
            raise RuntimeError(f"unexpected model byte 0x{model:02X}")

        # Read command
        cmd = self.port.read_byte()
        log.debug(f"Frame cmd: {P.cmd_name(cmd)} (0x{cmd:02X})")

        # Read payload based on command
        payload = self._read_payload(cmd)

        # Build full frame for checksum verification
        frame = bytes([P.HEADER_MODEL, cmd]) + payload
        if not P.verify_checksum(frame):
            expected = P.checksum(frame[:-1])
            got = frame[-1]
            log.warning(f"Checksum mismatch for {P.cmd_name(cmd)}: "
                        f"expected 0x{expected:02X}, got 0x{got:02X} "
                        f"({len(frame)} bytes)")

        return frame

    def _read_payload(self, cmd: int) -> bytes:
        """Read remaining frame bytes based on command type."""
        if cmd == P.CMD_RECORD_DATA:
            return self._read_until_record_end()

        size = P.PAYLOAD_SIZES.get(cmd)
        if size is None:
            raise RuntimeError(f"unknown command 0x{cmd:02X}")

        return self.port.read_exactly(size)

    def _read_until_record_end(self) -> bytes:
        """Read record data until FF terminator + checksum byte.

        Some record types (e.g. expense) contain embedded FF bytes in their
        data.  We distinguish the real terminator by verifying the checksum:
        the byte after FF must equal the mod-256 sum of [12 0F <payload…> FF].
        """
        # Running checksum includes the already-read 12 0F bytes
        running = P.HEADER_MODEL + P.CMD_RECORD_DATA
        buf = bytearray()
        while True:
            b = self.port.read_byte()
            buf.append(b)
            running = (running + b) & 0xFF
            if b == P.RECORD_END:
                # Read potential checksum byte
                chk = self.port.read_byte()
                if chk == running:
                    # Valid checksum — this is the real terminator
                    buf.append(chk)
                    return bytes(buf)
                # Checksum mismatch — FF was embedded data, keep reading
                buf.append(chk)
                running = (running + chk) & 0xFF

    def send_sync(self):
        """Send a BD sync/ack byte."""
        self.port.write(bytes([P.SYNC]))

    def send_command(self, cmd: int):
        """Send a simple command frame: BD EA 12 <cmd> <checksum>."""
        payload = P.append_checksum(bytes([P.HEADER_MODEL, cmd]))
        frame = bytes([P.SYNC, P.HEADER_EA]) + payload
        self.port.write(frame)
        log.debug(f"Sent {P.cmd_name(cmd)}")

    def send_frame(self, payload: bytes):
        """Send a complete frame: BD EA <payload> <checksum>.

        payload should include 12 <cmd> [data...] but NOT checksum.
        """
        frame = bytes([P.SYNC, P.HEADER_EA]) + P.append_checksum(payload)
        self.port.write(frame)
