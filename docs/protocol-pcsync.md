# PCSync Protocol Specification — Casio SF-7100SY

Reverse-engineered from Portmon captures of FA-128 (SFIWIN) on Windows 98
and live protocol analysis with Python/pyftdi.

## Serial Parameters

| Parameter | Value |
|-----------|-------|
| Baud rate | 9600 |
| Data bits | 8 |
| Parity | None |
| Stop bits | 2 |
| Flow ctrl | None |

FA-128 briefly sets 7E1 during port init, then switches to 8N2 before any data transfer.
No hardware or software flow control (no RTS/CTS/DTR manipulation observed in Portmon).

### Timing

The device needs ~50ms to switch its UART from TX to RX after transmitting.
Without a delay before each write, bytes are silently lost. This is critical
for pyftdi which bypasses the OS serial driver and writes directly to the
USB endpoint.

## Frame Format

```
[BD] EA 12 <cmd> [payload...] <checksum>
```

- `BD` (0xBD) — sync/acknowledgment byte. Optional prefix on frames; also sent alone as ACK.
- `EA 12` — frame header. `EA` marks frame start, `12` is the device model byte (constant for SF-7100SY).
- `<cmd>` — command byte (see Command Table)
- `<checksum>` — **sum of all bytes from `12` onwards (inclusive), mod 256**

The `EA` byte is excluded from the checksum. The `BD` prefix is also excluded.

### Checksum Examples

| Frame (after EA) | Sum | Checksum |
|-------------------|-----|----------|
| `12 02` | 0x14 | `14` |
| `12 11` | 0x23 | `23` |
| `12 0C 00 00` | 0x1E | `1E` |
| `12 12 00 00 00` | 0x24 | `24` |

## Command Table

| Cmd | Direction | Name | Payload | Description |
|-----|-----------|------|---------|-------------|
| `01` | DEV→PC | Identify | 168-byte status block | Device identification and status |
| `02` | PC→DEV | SyncStart | (none) | Start sync session |
| `03` | PC→DEV | Disconnect | (none) | End session cleanly |
| `05` | PC→DEV | FullSync | (none) | Request full download (all records) |
| `08` | DEV→PC | Ready | (none) | Device ready for next command |
| `0A` | PC→DEV | QueryCategory | (none) | Query current category status |
| `0C` | DEV→PC | CategoryStatus | `00 00` | Category status response |
| `0E` | PC→DEV | ReadyForNext | (none) | PC ready for next operation |
| `0F` | both | RecordData | record (see below) | Transfer a complete record |
| `10` | DEV→PC | ReadyToReceive | (none) | End of category / ready to receive |
| `11` | PC→DEV | NextRecord | (none) | Advance to next category |
| `12` | PC→DEV | SelectCategory | `<cat> 00 00` | Select category by ID (0x00–0x0F) |

## Session Flow

### Phase 1: Handshake

Two modes depending on sync history:

**Full sync** (first sync or after device reset):
```
DEV→PC:  EA 12 01 ...                    (Identify, 172 bytes)
PC→DEV:  BD EA 12 05 17                  (FullSync)
DEV→PC:  BD EA 12 01 ...                 (second Identify)
PC→DEV:  BD EA 12 02 14                  (SyncStart)
```

**Differential sync** (subsequent syncs, FA-128 only):
```
DEV→PC:  EA 12 01 ...                    (Identify, 172 bytes)
PC→DEV:  BD EA 12 02 14                  (SyncStart)
```

FA-128 sends FullSync (05) only when its local database is new/empty.
After a successful full sync, the device marks all records as "synced"
in battery-backed RAM. Subsequent FullSync requests transfer only
records changed since the last successful sync. A device reset
(pinhole button) clears this state and allows a fresh full download.

### Phase 2: Category Query (×16)

```
  ┌── repeat 16 times ─────────────────────┐
  │ DEV→PC:  BD EA 12 0C 00 00 1E          │  (CategoryStatus)
  │ PC→DEV:  BD                             │  (ACK)
  │ DEV→PC:  EA 12 08 1A                    │  (Ready)
  │ PC→DEV:  BD                             │  (ACK)
  │ PC→DEV:  BD EA 12 0A 1C                │  (QueryCategory)
  └─────────────────────────────────────────┘
```

### Phase 3: Select Categories (×16)

FA-128 sends SelectCategory and ReadyForNext **without** the BD prefix
in Portmon captures. However, sending with BD prefix also works.

```
  ┌── repeat 16 times ─────────────────────┐
  │ PC→DEV:  [BD] EA 12 12 <cat> 00 00 <chk>  │  (SelectCategory)
  │ DEV→PC:  BD                                │  (ACK)
  │ PC→DEV:  [BD] EA 12 0E 20                 │  (ReadyForNext)
  │ DEV→PC:  BD                                │  (ACK, except after last)
  └────────────────────────────────────────────┘
```

### Phase 4: Record Data Transfer

For each category with data, the device sends records. Empty categories
send ReadyToReceive immediately.

```
  ┌── for each category ───────────────────┐
  │                                         │
  │   ┌── for each record ──────────────┐  │
  │   │ DEV→PC: [BD] EA 12 0F ... FF <chk> │  (RecordData)
  │   │ PC→DEV: BD                         │  (ACK)
  │   └────────────────────────────────────┘  │
  │                                         │
  │ DEV→PC:  EA 12 10 22                    │  (ReadyToReceive / end of category)
  │ PC→DEV:  BD EA 12 11 23                │  (NextRecord)
  └─────────────────────────────────────────┘

DEV→PC:  EA 12 01 ...                      (final Identify — sync complete)
PC→DEV:  BD EA 12 03 15                    (Disconnect)
DEV→PC:  BD                                (ACK)
```

## Record Format (cmd 0F)

### Wire Format

The header format differs between telephone and non-telephone records:

**Telephone (cat 0x00–0x02) — 4-byte header, no year:**
```
EA 12 0F <cat> <day> <month> <seq> <field_data...> FF <checksum>
```

**All other categories — 5-byte header:**
```
EA 12 0F <cat> <day> <month> <year> <seq> <field_data...> FF <checksum>
```

#### Telephone record header (cat 0x00–0x02)

| Offset | Size | Field |
|--------|------|-------|
| 0–1 | 2 | Frame header `EA 12` |
| 2 | 1 | Command `0F` |
| 3 | 1 | Category ID (0x00–0x02) |
| 4 | 1 | Day (always `00` — telephone has no date) |
| 5 | 1 | Month (always `00`) |
| 6 | 1 | Sequence: record index within category (0, 1, 2, ...) |
| 7+ | var | Field data (0x0A-separated text fields) |
| N–1 | 1 | End marker `FF` |
| N | 1 | Checksum |

**Note**: the device sends telephone records with a 5-byte header
(day, month, year=`00`, seq) during reads, but FA-128 writes them with
a 4-byte header (day, month, seq — no year byte). The device accepts
both formats for reads, but the 4-byte format is required for writes
to avoid creating duplicate records.

#### Non-telephone record header (all other categories)

| Offset | Size | Field |
|--------|------|-------|
| 0–1 | 2 | Frame header `EA 12` |
| 2 | 1 | Command `0F` |
| 3 | 1 | Category ID |
| 4 | 1 | Day (1–31, binary) |
| 5 | 1 | Month (1–12, binary) |
| 6 | 1 | Year (binary, add 1900 to get calendar year) |
| 7 | 1 | Sequence / type-specific byte |
| 8+ | var | Field data (type-dependent, see below) |
| N–1 | 1 | End marker `FF` |
| N | 1 | Checksum |

**Date bytes**: encode a date as `DD MM YY` where year = byte + 1900.
For other record types, this is typically the creation or event date.

**Year byte exceptions**: the Reminder type (cat 0x0F) stores a non-standard
value in the year byte (e.g. `0xFC` instead of `0x7E` for 2026). This byte
may encode alarm/icon configuration flags instead of or in addition to the year.

**Sequence byte**: meaning varies by record type:
- Memo: always 0
- Todo: observed as 0x27 (39) — meaning unknown
- Schedule (no time): observed as 0x24 (36) — meaning unknown
- Schedule (timed): start minute of the event
- Reminder: observed as 0x16 (22) — meaning unknown

## Categories and Record Types

### Category Map

| Cat ID | Type | Description |
|--------|------|-------------|
| `0x00` | Telephone | Contact group 1 |
| `0x01` | Telephone | Contact group 2 |
| `0x02` | Telephone | Contact group 3 |
| `0x03` | Memo 1 | Free-text notes |
| `0x04` | Memo 2 | Same format as 0x03 |
| `0x05` | Memo 3 | Same format as 0x03 |
| `0x06` | Todo List 1 | Task list items with priority (1–8) and done flag |
| `0x07` | Todo List 2 | Same format as 0x06 |
| `0x08` | Todo List 3 | Same format as 0x06 |
| `0x09` | Expense 1 | Financial tracking records with type, payment, amount |
| `0x0A` | Expense 2 | Same format as 0x09 (observed on SF-7200SY) |
| `0x0B` | Expense 3 | Same format as 0x09 (observed on SF-7200SY) |
| `0x0D` | Schedule | Date-only events (no time) |
| `0x0E` | Schedule | Timed events (with start/end time and alarm) |
| `0x0F` | Reminder | Alarm-based reminders with icon |

Categories `0x05` and `0x0C` have not been observed with data.

**Note**: Categories `0x0A` and `0x0B` were first observed on the SF-7200SY.
They use the same 12-byte prefix format as Expense 1 (0x09).

### Telephone (cat 0x00–0x02)

Date bytes: `00 00 00` (none).
Sequence: record index.

Field data is 8 text fields separated by `0x0A`, encoded in CP850 (DOS Western
European). This encoding maps `0x9C` to `£` and supports accented Latin characters:

| # | Field | Example |
|---|-------|---------|
| 0 | Name | `DAVID MCMICHEAL` |
| 1 | Phone 1 | `123 456 7909` |
| 2 | Phone 2 | `CELL 123 2920` |
| 3 | Phone 3 | `CELL 123 0469` |
| 4 | Company | `MICROSOFT` |
| 5 | Address | `N5806 5th ST` |
| 6 | Email | `david.mcmi@gmail.com` |
| 7 | Note | `BIRTH JUNE26 1955` |

Multi-line address/note fields use `0x0B` as a line separator within the field.

### Memo (cat 0x03–0x05)

Date bytes: creation date (e.g. `16 03 7E` = March 22, 2026).
Sequence: always 0.

Field data is a single blob (no `0x0A` separators):

```
<00> <00> <slot> <title> [0B <line> [0B <line> ...]]
```

| Offset | Size | Field |
|--------|------|-------|
| 0–1 | 2 | Reserved (`00 00`) |
| 2 | 1 | Memo slot index (0, 1, 2, 3, ...) |
| 3+ | var | Title text, followed by `0x0B`-separated body lines |

`0x0B` acts as a newline character within memo text. The title is the text
before the first `0x0B`.

**Example**: slot 2, title "TITLE", 3 body lines:
```
00 00 02 54 49 54 4C 45 0B 54 48 49 53 20 ...
         T  I  T  L  E  \n T  H  I  S  SP ...
```

### Expense (cat 0x09)

Date bytes: creation date.
Sequence: 0x17 (23) — constant for all expense records (type identifier).

**Important**: Expense records contain embedded `0xFF` bytes in the amount
field, which means the record-end detector must use checksum validation
rather than simply stopping at the first `0xFF`.

Field data has a 12-byte structured prefix before the text:

```
<payment> <type> <byte2> FF <amount:4 BCD> <flags> <00 00 00> <index> <text>
```

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Payment method (0-indexed, see table below) |
| 1 | 1 | Expense type (0-indexed, see table below) |
| 2 | 1 | Receipt flag (`0x00` = yes, `0x01` = no) |
| 3–6 | 4 | Amount — BCD encoding with `0xF` nibble padding (see below) |
| 7 | 1 | Flags/dirty (`0x1D` = current, `0x1F` = observed on older entry — bit 1 may be a sync flag) |
| 8–10 | 3 | Reserved (all `00`) |
| 11 | 1 | Record index within category (0, 1, 2, 3...) |
| 12+ | var | Expense description text (`0x0B` = newline within text) |

**Expense types** (byte 1, 0-indexed):

| Value | Type |
|-------|------|
| 0 | Meals |
| 1 | Hotel |
| 2 | Car |
| 3 | Phone |
| 4 | Fares |
| 5 | Entertainment |
| 6 | Tips |
| 7 | Miscellaneous |

**Payment methods** (byte 0, 0-indexed):

| Value | Method |
|-------|--------|
| 0 | Cash |
| 1 | Check |
| 2 | Credit Card |
| 3 | Other |
| 4 | Other 1 |
| 5 | Other 2 |
| 6 | Other 3 |
| 7 | Other 4 |

**Amount encoding**: 4 bytes of packed BCD with `F` nibble padding for unused
high digits, 2 implied decimal places. Examples:

| Amount | Bytes | BCD digits |
|--------|-------|------------|
| $10.00 | `FF FF 10 00` | `____10.00` |
| $25.00 | `FF FF 25 00` | `____25.00` |
| $100.00 | `FF F1 00 00` | `___100.00` |
| $1.00 | `FF FF F1 00` | `_____1.00` |

Receipt flag: byte 2, `0x00` = yes (has receipt), `0x01` = no. Confirmed
by isolated test with identical type/payment and differing receipt only.

**Examples**:
```
MEALS, Cash, $10.00:       09 01 04 7E 17 | 00 00 00 FF FF 10 00 1D 00 00 00 01 "LUNCH"
HOTEL, Credit Card, $25:   09 01 04 7E 17 | 02 01 01 FF FF 25 00 1D 00 00 00 02 "OVERNIGHT"
TIPS, Check, $100.00:      09 01 04 7E 17 | 01 06 01 FF F1 00 00 1D 00 00 00 03 "TIP"
```

### Todo (cat 0x06–0x08)

The device has 3 todo lists, each mapped to a separate category:

| Cat | Todo List |
|-----|-----------|
| `0x06` | Todo List 1 |
| `0x07` | Todo List 2 |
| `0x08` | Todo List 3 |

Date bytes: creation date.
Sequence: 0x27 (39) — constant for all todo records (type identifier?).

Field data is a single blob:

```
<priority> <done> <00> <00> <byte4> <text>
```

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Priority, 0-indexed (0x00 = priority 1/highest, 0x07 = priority 8/lowest) |
| 1 | 1 | Done flag (0x00 = pending, 0x08 = done/checked) |
| 2–3 | 2 | Reserved (`00 00`) |
| 4 | 1 | Dirty flag (`0x01` = modified since last sync, `0x00` = synced) |
| 5+ | var | Todo text |

The device supports 8 priority levels (1–8) and 3 todo lists.

**Examples**:
```
List 1, Prio 1, pending: 06 16 03 7E 27 | 00 00 00 00 00 "TODO PRIO 1"
List 1, Prio 2, pending: 06 16 03 7E 27 | 01 00 00 00 01 "TODO PRIO2 3/22/2026"
List 2, Prio 3, pending: 07 01 04 7E 27 | 02 00 00 00 00 "TODO2 WITH PRIORITY 3"
List 3, Prio 4, done:    08 01 04 7E 27 | 03 08 00 00 00 "TODO 3 PRIORITY 4 MARKED DONE"
```

### Schedule — Date Only (cat 0x0D)

Date bytes: event date.
Sequence: always `0x24` (36) — schedule category type marker.

Field data has a 5-byte prefix:

```
<schedule_type> <00> <00> <00> <index> <text>
```

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Schedule type, 0-indexed (0 = SCH TYPE 1, 7 = SCH TYPE 8) |
| 1–3 | 3 | Reserved (`00 00 00`) |
| 4 | 1 | Record index within category |
| 5+ | var | Schedule description |

The device has 8 schedule types with customizable labels and icons (initially
"SCH TYPE 1" through "SCH TYPE 8"). Type labels/icons are device-local and
not synced (like todo list titles).

**Examples**:
```
SCH TYPE 1, Apr 1:   0D 01 04 7E 24 | 00 00 00 00 01 "SCH T1 DATE"
SCH TYPE 3, Apr 1:   0D 01 04 7E 24 | 02 00 00 00 00 "SCH TYPE 3"
```

### Schedule — Timed (cat 0x0E)

Date bytes: event date.
Sequence: **start minute** (0–59). Not a record sequence number.

Field data has an 11-byte prefix with time, alarm, and type:

```
<start_hr> <end_min> <end_hr> <alarm_min> <alarm_hr> <0x24> <sched_type> <00 00 00> <index> <text>
```

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Start hour (0–23) |
| 1 | 1 | End minute (0–59) |
| 2 | 1 | End hour (0–23) |
| 3 | 1 | Alarm minute (unused/stale when no alarm) |
| 4 | 1 | Alarm hour (`0xFF` = no alarm; for prev-day, likely `0xFE` as with reminders) |
| 5 | 1 | Schedule category marker — always `0x24` |
| 6 | 1 | Schedule type, 0-indexed (0 = SCH TYPE 1, 7 = SCH TYPE 8) |
| 7–9 | 3 | Reserved (`00 00 00`) |
| 10 | 1 | Record index within category |
| 11+ | var | Schedule description |

Time byte order is interleaved: `start_hour, end_min, end_hour` (start minute
is in the seq byte of the record header, not in the prefix).

**Alarm types** (from device manual):
- **Same-day**: alarm at specified hour:minute on event date (b4=hour, b3=minute)
- **Previous-day**: alarm 24 hours before start time (b4 likely `0xFE`)
- **No alarm**: b4=`0xFF`

**Examples**:
```
TYPE 1, 14:00→14:30, alarm 02:00:   0E 1D 03 7E 00 | 0E 1E 0E 00 02 24 00 00 00 00 00 "DENTIST"
TYPE 5, 10:15→10:45, alarm 23:00:   0E 01 04 7E 0F | 0A 2D 0A 00 17 24 04 00 00 00 00 "SCH T5 TIME"
TYPE 1, 22:40→23:40, no alarm:      0E 01 04 7E 28 | 16 28 17 28 FF 24 00 00 00 00 01 "SCH T1 TIME"
                                               ^^                         ^^
                                          start_min=40              type=SCH TYPE 1
```

### Reminder (cat 0x0F)

Reminders are annual events (anniversaries, birthdays). The header year byte
is always `0xFC` (type marker, not a real year). The sequence byte encodes the
**alarm day** rather than a record sequence.

Sequence: alarm day (`0xFF` = no alarm). For same-day alarms, equals the
reminder day. For previous-day alarms, equals reminder day minus 1.

Field data has an 11-byte structured prefix:

```
<alarm_month> <alarm_year> <alarm_flag> <alarm_min> <alarm_hr> <alarm_type> <00 00 00 00> <index> <text>
```

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Alarm month (`0xFF` = no alarm) |
| 1 | 1 | Alarm year − 1900 (`0xFF` = no alarm; advances to next year if date has passed) |
| 2 | 1 | Alarm flag (`0xCF` = alarm set, `0xFF` = no alarm) |
| 3 | 1 | Alarm minute — same-day only (`0x11` when no same-day alarm) |
| 4 | 1 | Alarm hour — same-day only (`0xFE` = previous-day alarm, `0xFF` = no alarm) |
| 5 | 1 | Alarm type (`0x1D` = same-day, `0x19` = previous-day, `0x00` = none) |
| 6–9 | 4 | Reserved (all `00`) |
| 10 | 1 | Record index within category |
| 11+ | var | Reminder text |

**Alarm types** (from device manual):
- **Same-day**: alarm at user-specified time on the reminder date
- **Previous-day**: alarm at noon (12:00) the day before the reminder date
- **No alarm**: no alarm sounds

**Icon**: The device supports per-reminder icon selection, but the icon ID
does not appear in the synced record data — likely stored device-locally
only (similar to todo list titles).

**Examples**:
```
Same-day 1:45, Mar 22:    0F 16 03 FC 16 | 03 7F CF 2D 01 1D 00 00 00 00 00 "Reminder"
No alarm, Apr 15:          0F 0F 04 FC FF | FF FF FF 11 FF 00 00 00 00 00 00 "REM NO ALARM"
Previous-day, Apr 20:      0F 14 04 FC 13 | 04 7E CF 11 FE 19 00 00 00 00 01 "REM PREV DAY APR 20"
Same-day 8:30, Apr 25:     0F 19 04 FC 19 | 04 7E CF 1E 08 1D 00 00 00 00 02 "REM 830"
```

## Device Identification (cmd 01)

The 172-byte identification block contains device status and record counts.

| Offset | Size | Value | Meaning |
|--------|------|-------|---------|
| 0–1 | 2 | `EA 12` | Frame header |
| 2 | 1 | `01` | Identify command |
| 3–5 | 3 | `C5 F1 EB` | Device signature (constant) |
| 6 | 1 | varies | Increments each sync session |
| 7+ | ~162 | blocks | Category descriptors with record counts |
| 171 | 1 | checksum | Frame checksum |

The Identify frame contains non-zero values at offsets corresponding to
record counts (e.g. `0x0D` = 13, `0x21` = 33) that match the number of
records in each category. The exact mapping of offsets to categories is
not fully decoded.

## Device State and Recovery

- **Battery-backed RAM**: the device preserves sync state across power cycles.
  After a successful sync + Disconnect, the device marks all records as "synced".
  Subsequent FullSync requests only transfer records changed since the last sync.
- **Incomplete sessions**: if a sync is interrupted without a Disconnect command,
  the device may retain corrupt state. Power cycling or re-entering PCSync mode
  is usually sufficient to recover.
- **DATA ERROR**: checksum mismatches during record transfer can corrupt the
  device's sync metadata, causing persistent "DATA ERROR" messages. A device
  reset (pinhole button) clears this state.
- **Full re-download**: to force a complete re-download of all records after a
  previous successful sync, reset the device (clears sync state), then run
  FullSync again.

## Source Captures

| File | Description |
|------|-------------|
| `Portmon.log` | Differential sync, no changes |
| `Portmon-testperson.log` | PC→DEV write of TEST PERSON |
| `Portmon-testperson2.log` | Second test person write |
| `Portmon-testperson2-fromdevice.log` | DEV→PC read after write |
| `Portmon-fa128-newfullsync.log` | Full download with FullSync (05) |
| `Portmon-fa128-newtest.log` | Differential sync (SyncStart only, no FullSync) |
