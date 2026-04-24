# casio-sync

Sync tool for the Casio SF-7100SY digital diary. Communicates over serial via an FTDI USB-to-RS-232 adapter using the reverse-engineered PCSync protocol.

## Requirements

- Python 3.10+
- [pyftdi](https://github.com/eblot/pyftdi) (`pip install pyftdi`)
- FTDI USB-to-RS-232 adapter with level shifter (e.g. FT232R-based)
- Casio FA-128 serial cable

## Hardware Setup

- **Device**: Casio SF-7100SY (1MB digital diary, late 1990s)
- **Cable**: FA-128 serial cable with FTDI FT232R USB-to-RS-232 adapter
- **Serial**: 9600 baud, 8 data bits, No parity, 2 stop bits (8N2)

The adapter must have an RS-232 level shifter — a bare TTL FTDI board won't work.

On macOS, the FTDI kernel driver may need to be unloaded so pyftdi can claim the device:

```bash
sudo kextunload /Library/Extensions/FTDIUSBSerialDriver.kext
```

## Usage

On the Casio, enter PCSync mode (`MENU → PC Sync → Data Synchronization`), then run a command. The tool will wait for the device to connect.

### Pull data from the device

```bash
# Download all records to data/casio-sync-YYYYMMDD-HHMMSS.json
python3 casio-sync.py pull

# Save to a custom directory
python3 casio-sync.py pull --data-dir backups

# Dry run — connect and download but don't write to disk
python3 casio-sync.py pull -n

# Verbose mode — log every protocol frame
python3 casio-sync.py -v pull
```

### Display data without saving

```bash
python3 casio-sync.py dump
```

### Export to other formats

Export the most recent sync file to CSV, JSON, or vCard:

```bash
python3 casio-sync.py export contacts.csv -f csv
python3 casio-sync.py export contacts.json -f json
python3 casio-sync.py export contacts.vcf -f vcf
```

### Import from file

Import contacts from a CSV or JSON file into the sync data directory:

```bash
python3 casio-sync.py import contacts.csv -f csv
python3 casio-sync.py import contacts.json -f json
```

### Options

| Flag | Default | Description |
|------|---------|-------------|
| `-s`, `--serial` | (auto-detect) | FTDI adapter serial number (e.g. `BG034NXF`) |
| `--baud` | `9600` | Baud rate |
| `--data-dir` | `data` | Data directory |
| `-v`, `--verbose` | off | Verbose protocol logging |
| `-n`, `--dry-run` | off | Show what would be done without writing |

## Data Format

Sync files are stored as JSON:

```json
{
  "sync_date": "2026-03-22T14:30:24.123456",
  "categories": {
    "0x00": [
      {
        "sequence": 0,
        "name": "John Doe",
        "phone1": "555-1234",
        "phone2": "",
        "phone3": "",
        "company": "Acme Corp",
        "address": "123 Main St",
        "email": "john@example.com",
        "note": ""
      }
    ],
    "0x01": []
  }
}
```

## Protocol

The PCSync protocol uses a 4-phase flow:

1. **Handshake**: Identify → FullSync (05) → 2nd Identify → SyncStart (02)
2. **Category Query**: cycle through 16 categories checking status
3. **Select Categories**: select all 16 categories for data transfer
4. **Record Transfer**: receive records per category, ACK each

Frame format: `[BD] EA 12 <cmd> [payload] <checksum>`

- Checksum: sum of bytes from `12` onward, mod 256
- Records: fields separated by `0x0A`, terminated by `0xFF`
- Fields: Name, Phone1, Phone2, Phone3, Company, Address, Email, Note

## Troubleshooting

- **Device not detected**: make sure the FTDI adapter is plugged in and no other process is using it. The macOS FTDI kernel driver must be unloaded.
- **Timeout after Identify**: exit PCSync mode on the Casio and re-enter it before retrying.
- **No response after FullSync**: power cycle the Casio. Incomplete sessions can leave persistent state that blocks subsequent syncs.
- **Multiple FTDI adapters**: use `-s BG034NXF` to select by serial number.

## Project Structure

```
casio/
├── casio-sync.py          CLI entry point
├── casio/
│   ├── protocol.py        Protocol constants, framing, checksum
│   ├── serial.py          FTDI serial port (pyftdi)
│   ├── connection.py      Protocol state machine and frame I/O
│   ├── session.py         High-level sync session (4-phase flow)
│   └── record.py          Record parsing and encoding
├── captures/portmon/      Portmon capture files (reverse engineering)
└── data/                  Sync data (JSON)
```
