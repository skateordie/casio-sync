"""Casio SF-7100SY PCSync protocol constants, framing, and checksum.

Frame structure: [BD] EA 12 <cmd> [payload...] <checksum>

BD (0xBD) = Sync/ACK byte (optional prefix / standalone ACK)
EA (0xEA) + 12 (0x12) = Device model identifier (constant for SF-7100SY)
Checksum = sum of all bytes after EA (from 0x12 onwards) mod 256
"""

# Frame markers
SYNC = 0xBD
HEADER_EA = 0xEA
HEADER_MODEL = 0x12

# Command bytes (after EA 12)
CMD_IDENTIFY = 0x01        # DEV→PC: device identification (172 bytes)
CMD_SYNC_START = 0x02      # PC→DEV: start differential sync
CMD_DISCONNECT = 0x03      # PC→DEV: end session
CMD_FULL_SYNC = 0x05       # PC→DEV: start full download
CMD_READY = 0x08           # DEV→PC: device ready for next command
CMD_QUERY_CATEGORY = 0x0A  # PC→DEV: query current category
CMD_CATEGORY_STATUS = 0x0C # DEV→PC: category status
CMD_READY_FOR_NEXT = 0x0E  # PC→DEV: ready for next operation
CMD_RECORD_DATA = 0x0F     # both:   transfer a complete record
CMD_READY_TO_RECV = 0x10   # DEV→PC: ready to receive record data
CMD_NEXT_RECORD = 0x11     # PC→DEV: request next record / no more data
CMD_SELECT_CATEGORY = 0x12 # PC→DEV: select category (payload: cat_id 00 00)

# Record format
FIELD_SEPARATOR = 0x0A
RECORD_END = 0xFF

# Telephone field indices and labels
FIELD_NAME = 0
FIELD_PHONE1 = 1
FIELD_PHONE2 = 2
FIELD_PHONE3 = 3
FIELD_COMPANY = 4
FIELD_ADDRESS = 5
FIELD_EMAIL = 6
FIELD_NOTE = 7
TELEPHONE_FIELD_COUNT = 8
TELEPHONE_FIELD_NAMES = [
    "Name", "Phone1", "Phone2", "Phone3",
    "Company", "Address", "E-Mail", "Note/Title",
]

# Identification
IDENT_LEN = 172
MAX_CATEGORIES = 16

# Payload sizes by command (bytes after cmd, including checksum)
PAYLOAD_SIZES = {
    CMD_IDENTIFY: 169,       # 168 data + checksum
    CMD_READY: 1,
    CMD_SYNC_START: 1,
    CMD_DISCONNECT: 1,
    CMD_FULL_SYNC: 1,
    CMD_QUERY_CATEGORY: 1,
    CMD_READY_FOR_NEXT: 1,
    CMD_READY_TO_RECV: 1,
    CMD_NEXT_RECORD: 1,
    CMD_CATEGORY_STATUS: 3,  # 2 status + checksum
    CMD_SELECT_CATEGORY: 4,  # 3 data + checksum
    # CMD_RECORD_DATA: variable (read until FF + checksum)
}

CMD_NAMES = {
    CMD_IDENTIFY: "Identify",
    CMD_SYNC_START: "SyncStart",
    CMD_DISCONNECT: "Disconnect",
    CMD_FULL_SYNC: "FullSync",
    CMD_READY: "Ready",
    CMD_QUERY_CATEGORY: "QueryCategory",
    CMD_CATEGORY_STATUS: "CategoryStatus",
    CMD_READY_FOR_NEXT: "ReadyForNext",
    CMD_RECORD_DATA: "RecordData",
    CMD_READY_TO_RECV: "ReadyToReceive",
    CMD_NEXT_RECORD: "NextRecord",
    CMD_SELECT_CATEGORY: "SelectCategory",
}


def cmd_name(cmd: int) -> str:
    return CMD_NAMES.get(cmd, f"Unknown(0x{cmd:02X})")


def checksum(data: bytes) -> int:
    """Compute checksum: sum of bytes mod 256."""
    return sum(data) & 0xFF


def verify_checksum(data: bytes) -> bool:
    """Verify checksum. data = all bytes after EA including checksum at end."""
    if len(data) < 2:
        return False
    return checksum(data[:-1]) == data[-1]


def append_checksum(data: bytes) -> bytes:
    """Append checksum byte to payload."""
    return data + bytes([checksum(data)])
