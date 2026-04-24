"""Serial communication with FTDI adapter via pyftdi.

Uses libusb to bypass the macOS kernel serial driver, which cannot
enable CRTSCTS on FTDI devices. No flow control is needed — pyftdi
polls the USB endpoint fast enough at 9600 baud to prevent buffer
overflow (FTDI FT232R has 256-byte RX buffer, ~0.3s at 9600 8N2).
"""

import logging
import time

from pyftdi.ftdi import Ftdi

log = logging.getLogger(__name__)


class FtdiPort:
    """Serial port using pyftdi for Casio SF-7100SY communication.

    No hardware flow control — matches FA-128's behavior on real COM1.
    """

    def __init__(self, serial_number: str = None, baudrate: int = 9600,
                 timeout: float = 30.0, verbose: bool = False):
        self.verbose = verbose
        self.timeout = timeout
        self._ftdi = Ftdi()

        url = f"ftdi://ftdi:232:{serial_number}/1" if serial_number else "ftdi://ftdi:232/1"
        self._ftdi.open_from_url(url)

        self._ftdi.set_baudrate(baudrate)
        self._ftdi.set_line_property(8, 2, 'N')  # 8 data, 2 stop, no parity
        self._ftdi.set_flowctrl('')  # No flow control
        self._ftdi.set_latency_timer(2)
        self._ftdi.purge_buffers()
        log.info("FTDI port open (9600 8N2, no flow control)")

    def read(self, size: int) -> bytes:
        """Read up to size bytes. Returns available data (may be less than size)."""
        data = self._ftdi.read_data(size)
        if self.verbose and data:
            log.info(f"RECV {len(data)} bytes: {data.hex(' ').upper()}")
        return data

    def read_exactly(self, size: int) -> bytes:
        """Read exactly size bytes, retrying until timeout."""
        buf = bytearray()
        deadline = time.monotonic() + self.timeout
        while len(buf) < size:
            chunk = self._ftdi.read_data(size - len(buf))
            if chunk:
                buf.extend(chunk)
                continue
            if time.monotonic() > deadline:
                raise TimeoutError(f"read timeout after {len(buf)}/{size} bytes")
            time.sleep(0.01)
        if self.verbose and buf:
            log.info(f"RECV {len(buf)} bytes: {bytes(buf).hex(' ').upper()}")
        return bytes(buf)

    def read_byte(self) -> int:
        """Read a single byte, retrying until timeout."""
        deadline = time.monotonic() + self.timeout
        while True:
            data = self._ftdi.read_data(1)
            if data:
                if self.verbose:
                    log.info(f"RECV 1 bytes: {data[0]:02X}")
                return data[0]
            if time.monotonic() > deadline:
                raise TimeoutError("read byte timeout")
            time.sleep(0.001)

    def write(self, data: bytes):
        """Write bytes to the port.

        Includes a brief delay before transmitting. The Casio's UART needs
        time to switch from TX to RX mode after sending a frame. Without
        this, writes are lost (device misses our bytes).
        """
        time.sleep(0.05)
        if self.verbose:
            log.info(f"SEND {len(data)} bytes: {data.hex(' ').upper()}")
        self._ftdi.write_data(data)

    def close(self):
        """Close the port."""
        self._ftdi.close()
        log.info("FTDI port closed")

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
