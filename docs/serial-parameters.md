# Serial Parameters — Probe Results

Probe date: 2026-03-14 23:55:33

## Responses

| Baud | Data | Parity | Stop | Sent | Response |
|------|------|--------|------|------|----------|
| 38400 | 7 | None | 1 | 0x16 | [0x00 0x00] |
| 38400 | 7 | None | 2 | 0x16 | [0x00 0x00] |
| 38400 | 7 | Even | 1 | 0x16 | [0x00 0x00] |
| 38400 | 7 | Even | 2 | 0x16 | [0x00 0x00] |
| 38400 | 7 | Odd | 1 | 0x16 | [0x00 0x00] |
| 38400 | 7 | Odd | 2 | 0x16 | [0x00 0x00] |
| 38400 | 8 | None | 1 | 0x16 | [0x00 0x00] |
| 38400 | 8 | None | 2 | 0x16 | [0x00 0x00] |
| 38400 | 8 | Even | 1 | 0x16 | [0x00 0x00] |
| 38400 | 8 | Even | 2 | 0x16 | [0x00 0x00] |
| 38400 | 8 | Odd | 1 | 0x16 | [0x00 0x00] |
| 38400 | 8 | Odd | 2 | 0x16 | [0x00 0x00] |

## Confirmed Parameters

Confirmed via Portmon v3.03 capture on Win98 with FA-128 (SFIWIN) on 2026-03-15.

| Parameter | Value |
|-----------|-------|
| Baud rate | 9600 |
| Data bits | 8 |
| Parity | None |
| Stop bits | 2 |

FA-128 briefly sets 7E1 (7 data bits, Even parity, 1 stop bit) during port init, then immediately switches to 8N2 before any data transfer. The 7E1 phase appears to be a hardware reset/detection step — all protocol traffic uses 8N2.

Source: `VCOMM_SetCommState` entries in `captures/portmon/Portmon.log`

### Why direct probing at 38400 failed

The earlier probe (2026-03-14) tried 38400 baud and got only `0x00` responses. The device runs at 9600 baud — the `0x00` bytes were likely framing errors from the baud mismatch. The probe also sent `0x16` (SYN), but the actual protocol uses `EA 12` as the header magic, not standard ASCII control characters.
