# Casio SF-7100SY Protocol — Standard Protocol Overview

## Serial Parameters

| Parameter  | Standard Value | PCSync Value |
|------------|---------------|--------------|
| Baud rate  | 9600          | 9600         |
| Data bits  | 7             | 8            |
| Parity     | Even          | None         |
| Stop bits  | 1             | 2            |
| Flow ctrl  | None          | None         |

FA-128 briefly sets 7E1 during port init, then switches to 8N2 for PCSync.

## Standard Protocol (non-PCSync)

The standard Casio organizer protocol (used by older software and direct cable transfer)
uses a different framing than PCSync:

1. PC sends `0x16` (SYN) to device
2. Device responds `0x13` (DC3 / XOFF) — ready acknowledgement
3. PC sends record data
4. After each record: PC sends `0x3A` (colon), device responds `0x06` (ACK)

Each byte of raw data is encoded as **two hex ASCII digits** (e.g. byte `0x4A` → ASCII `"4A"`).

### Standard Frame Structure

```
[length:2][flag:1][subtype:1][data:N][LF:1][checksum:2]
```

- **length** — 2 hex-ASCII digits, byte count of flag+subtype+data
- **flag** — record type indicator
- **subtype** — data category within type
- **data** — payload, hex-ASCII encoded
- **LF** — `0x0A` line feed delimiter
- **checksum** — 2 hex-ASCII digits, typically XOR or sum of preceding bytes

## PCSync Protocol

The PCSync protocol (used by FA-128 software) differs significantly from the standard protocol.
See [protocol-pcsync.md](protocol-pcsync.md) for the full specification.

Key differences:
1. **Raw binary** — data is sent as raw bytes, not hex-ASCII encoded
2. **Binary framing** — `EA 12` header with mod-256 checksum
3. **Differential sync** — only changed records transfer after first full sync
4. **Bidirectional** — supports both read and write
5. **Session negotiation** — 4-phase flow (handshake, query, select, transfer)

## Hardware Connection

- **Cable**: Casio FA-128 serial cable (3.5mm stereo jack to DB-9)
  - Tip: TX (data from device)
  - Ring: RX (data to device)
  - Sleeve: GND
- **Voltage**: RS-232 levels (requires level shifter — bare TTL FTDI won't work)
- **Adapter**: USB-to-Serial via FTDI FT232R (e.g. `/dev/cu.usbserial-BG034NXF`)

## SF-7100SY Data Types

| Category | Type | Description |
|----------|------|-------------|
| 0x00–0x02 | Telephone | Contact records (name, phones, company, address, email, note) |
| 0x03 | Memo | Free-text notes with title and body lines |
| 0x04 | Expense | Financial tracking records |
| 0x06 | Todo | Task list items with priority (1=highest) |
| 0x09 | Unknown | Short 3-byte records, purpose unclear |
| 0x0D | Schedule | Date-only events (no time) |
| 0x0E | Schedule | Timed events with start/end time and alarm |
| 0x0F | Reminder | Alarm-based reminders with icon selection |

## References

- Casio FA-128 software (Windows 98 era, archive.org)
- Standard Casio organizer protocol documentation fragments
- FTDI FT232R datasheet for serial adapter specifics
- Portmon v3.03 (Sysinternals) capture logs in `captures/portmon/`
