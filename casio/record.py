"""Record parsing and encoding for PCSync protocol."""

from dataclasses import dataclass, field
from . import protocol as P

# Expense type names (0-indexed)
EXPENSE_TYPES = [
    "Meals", "Hotel", "Car", "Phone",
    "Fares", "Entertainment", "Tips", "Miscellaneous",
]

# Expense payment method names (0-indexed)
EXPENSE_PAYMENTS = [
    "Cash", "Check", "Credit Card", "Other",
    "Other 1", "Other 2", "Other 3", "Other 4",
]


def _decode_bcd_amount(b: bytes) -> str:
    """Decode 4-byte BCD amount with F-nibble padding to string.

    E.g. FF FF 10 00 -> "10.00", FF F1 00 00 -> "100.00"
    """
    digits = []
    for byte in b:
        digits.append((byte >> 4) & 0x0F)
        digits.append(byte & 0x0F)
    # Strip leading F nibbles
    while digits and digits[0] == 0xF:
        digits.pop(0)
    if not digits:
        return "0.00"
    # Last 2 digits are cents
    while len(digits) < 3:
        digits.insert(0, 0)
    integer = digits[:-2]
    cents = digits[-2:]
    return "".join(str(d) for d in (integer or [0])) + "." + "".join(str(d) for d in cents)


def _encode_bcd_amount(s: str) -> bytes:
    """Encode a decimal string to 4-byte BCD with F-nibble padding.

    E.g. "10.00" -> FF FF 10 00, "100.00" -> FF F1 00 00
    """
    s = s.replace(".", "")
    # Pad to even length, max 8 digits (4 bytes)
    while len(s) < 8:
        s = "F" + s
    s = s[-8:]  # take last 8 nibbles
    result = bytearray(4)
    for i in range(4):
        hi = int(s[i * 2], 16)
        lo = int(s[i * 2 + 1], 16)
        result[i] = (hi << 4) | lo
    return bytes(result)


@dataclass
class Record:
    """A single data record from the PCSync protocol."""
    category: int = 0
    day: int = 0
    month: int = 0
    year: int = 0  # actual year (e.g. 2026)
    sequence: int = 0
    raw_prefix: bytes = b""  # type-specific metadata before text
    fields: list[str] = field(default_factory=list)

    # -- Telephone field accessors (cat 0x00-0x02) --
    @property
    def name(self) -> str:
        return self.fields[P.FIELD_NAME] if len(self.fields) > P.FIELD_NAME else ""

    @property
    def phone1(self) -> str:
        return self.fields[P.FIELD_PHONE1] if len(self.fields) > P.FIELD_PHONE1 else ""

    @property
    def phone2(self) -> str:
        return self.fields[P.FIELD_PHONE2] if len(self.fields) > P.FIELD_PHONE2 else ""

    @property
    def phone3(self) -> str:
        return self.fields[P.FIELD_PHONE3] if len(self.fields) > P.FIELD_PHONE3 else ""

    @property
    def company(self) -> str:
        return self.fields[P.FIELD_COMPANY] if len(self.fields) > P.FIELD_COMPANY else ""

    @property
    def address(self) -> str:
        return self.fields[P.FIELD_ADDRESS] if len(self.fields) > P.FIELD_ADDRESS else ""

    @property
    def email(self) -> str:
        return self.fields[P.FIELD_EMAIL] if len(self.fields) > P.FIELD_EMAIL else ""

    @property
    def note(self) -> str:
        return self.fields[P.FIELD_NOTE] if len(self.fields) > P.FIELD_NOTE else ""

    # -- Expense accessors (cat 0x09) --
    @property
    def expense_payment(self) -> str:
        if self.category not in (0x09, 0x0A, 0x0B) or len(self.raw_prefix) < 1:
            return ""
        idx = self.raw_prefix[0]
        return EXPENSE_PAYMENTS[idx] if idx < len(EXPENSE_PAYMENTS) else f"Unknown({idx})"

    @property
    def expense_type(self) -> str:
        if self.category not in (0x09, 0x0A, 0x0B) or len(self.raw_prefix) < 2:
            return ""
        idx = self.raw_prefix[1]
        return EXPENSE_TYPES[idx] if idx < len(EXPENSE_TYPES) else f"Unknown({idx})"

    @property
    def expense_receipt(self) -> bool:
        """Receipt flag: 0x00 = yes (True), 0x01 = no (False)."""
        if self.category not in (0x09, 0x0A, 0x0B) or len(self.raw_prefix) < 3:
            return False
        return self.raw_prefix[2] == 0x00

    @property
    def expense_amount(self) -> str:
        if self.category not in (0x09, 0x0A, 0x0B) or len(self.raw_prefix) < 7:
            return ""
        return _decode_bcd_amount(self.raw_prefix[3:7])

    # -- Todo accessors (cat 0x06-0x08) --
    @property
    def todo_priority(self) -> int:
        """Priority 1-8 (1=highest). Returns 0 if not a todo."""
        if self.category not in (0x06, 0x07, 0x08) or len(self.raw_prefix) < 1:
            return 0
        return self.raw_prefix[0] + 1

    @property
    def todo_done(self) -> bool:
        if self.category not in (0x06, 0x07, 0x08) or len(self.raw_prefix) < 2:
            return False
        return self.raw_prefix[1] == 0x08

    # -- Schedule accessors (cat 0x0D, 0x0E) --
    @property
    def schedule_type(self) -> int:
        """Schedule type 1-8. Stored 0-indexed in prefix byte 0 (date-only) or byte 6 (timed)."""
        if self.category == 0x0D and len(self.raw_prefix) >= 1:
            return self.raw_prefix[0] + 1
        if self.category == 0x0E and len(self.raw_prefix) >= 7:
            return self.raw_prefix[6] + 1
        return 1

    @property
    def schedule_start_hour(self) -> int:
        if self.category != 0x0E or len(self.raw_prefix) < 1:
            return 0
        return self.raw_prefix[0]

    @property
    def schedule_start_min(self) -> int:
        """Start minute is stored in the record sequence byte, not the prefix."""
        if self.category != 0x0E:
            return 0
        return self.sequence

    @property
    def schedule_end_hour(self) -> int:
        if self.category != 0x0E or len(self.raw_prefix) < 3:
            return 0
        return self.raw_prefix[2]

    @property
    def schedule_end_min(self) -> int:
        if self.category != 0x0E or len(self.raw_prefix) < 2:
            return 0
        return self.raw_prefix[1]

    @property
    def schedule_alarm_hour(self) -> int:
        """Alarm hour. 0xFF = no alarm, 0xFE = previous-day alarm."""
        if self.category != 0x0E or len(self.raw_prefix) < 5:
            return 0xFF
        return self.raw_prefix[4]

    @property
    def schedule_alarm_min(self) -> int:
        if self.category != 0x0E or len(self.raw_prefix) < 4:
            return 0
        return self.raw_prefix[3]


# Number of metadata prefix bytes before text, by category
_PREFIX_SIZES = {
    0x03: 3,   # Memo: 2 reserved bytes (00 00) + slot index
    0x04: 3,   # Memo list 2
    0x05: 3,   # Memo list 3
    0x06: 5,   # Todo list 1
    0x07: 5,   # Todo list 2
    0x08: 5,   # Todo list 3
    0x09: 12,  # Expense list 1
    0x0A: 12,  # Expense list 2 (SF-7200SY)
    0x0B: 12,  # Expense list 3 (SF-7200SY)
    0x0D: 5,   # Schedule date-only
    0x0E: 11,  # Schedule timed
    0x0F: 11,  # Reminder
}


def parse_record(data: bytes) -> Record:
    """Parse a Record from cmd 0F frame payload.

    Input: bytes after '12 0F' — cat, day, month, year, seq, [prefix], fields, FF.
    Does not include the checksum byte.
    """
    if len(data) < 6:
        raise ValueError(f"record data too short: {len(data)} bytes")

    rec = Record(
        category=data[0],
        day=data[1],
        month=data[2],
        year=data[3] + 1900,
        sequence=data[4],
    )

    # Field data starts at offset 5, ends at FF
    field_data = data[5:]
    if field_data and field_data[-1] == P.RECORD_END:
        field_data = field_data[:-1]

    # Split off type-specific metadata prefix
    prefix_size = _PREFIX_SIZES.get(rec.category, 0)
    if prefix_size and len(field_data) >= prefix_size:
        rec.raw_prefix = bytes(field_data[:prefix_size])
        field_data = field_data[prefix_size:]

    # Split by 0x0A separator (telephone) or 0x0B newline (other types)
    if rec.category in (0x00, 0x01, 0x02):
        rec.fields = [part.decode('cp850', errors='replace')
                      for part in field_data.split(bytes([P.FIELD_SEPARATOR]))]
    else:
        # For non-telephone types, the text is a single field; 0x0B = newline
        text = field_data.decode('cp850', errors='replace').replace('\x0b', '\n')
        rec.fields = [text] if text else []

    return rec


def encode_record(rec: Record) -> bytes:
    """Encode a Record to cmd 0F frame payload (12 0F ... FF, no checksum).

    All categories use a 5-byte header: cat, day, month, year-1900, seq.
    (Device sends and expects 5 bytes for all types including telephone.)
    """
    buf = bytearray([P.HEADER_MODEL, P.CMD_RECORD_DATA])
    buf.extend([rec.category,
                rec.day,
                rec.month,
                rec.year - 1900 if rec.year >= 1900 else rec.year,
                rec.sequence])

    buf.extend(rec.raw_prefix)

    for i, f in enumerate(rec.fields):
        if rec.category in (0x00, 0x01, 0x02):
            buf.extend(f.encode('cp850', errors='replace'))
            if i < len(rec.fields) - 1:
                buf.append(P.FIELD_SEPARATOR)
        else:
            buf.extend(f.replace('\n', '\x0b').encode('cp850', errors='replace'))

    buf.append(P.RECORD_END)
    return bytes(buf)
