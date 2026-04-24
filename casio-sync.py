#!/usr/bin/env python3
"""casio-sync — Casio SF-7100SY sync tool (Python/pyftdi)."""

import argparse
import csv
import json
import logging
import os
import sys
from datetime import datetime

from casio import protocol as P
from casio.record import (
    Record, EXPENSE_TYPES, EXPENSE_PAYMENTS, _encode_bcd_amount, _PREFIX_SIZES,
)
from casio.serial import FtdiPort
from casio.session import SyncSession

log = logging.getLogger("casio")


def open_device(args) -> SyncSession:
    """Open FTDI port and negotiate a sync session."""
    port = FtdiPort(
        serial_number=args.serial or None,
        baudrate=args.baud,
        timeout=30,
        verbose=args.verbose,
    )

    print("Waiting for device... put the SF-7100SY into PCSync mode now.")

    session = SyncSession(port)
    try:
        session.negotiate()
    except Exception:
        session.close()
        raise

    log.info("Connected to device")
    return session


def records_to_dict(records: dict) -> dict:
    """Convert grouped records to a serializable dict."""
    data = {"sync_date": datetime.now().isoformat(), "categories": {}}
    for cat, recs in sorted(records.items()):
        cat_records = []
        for rec in recs:
            entry = {"sequence": rec.sequence}
            if rec.category in (0x00, 0x01, 0x02):
                for j, name in enumerate(P.TELEPHONE_FIELD_NAMES):
                    entry[name] = rec.fields[j] if j < len(rec.fields) else ""
            elif rec.category in (0x03, 0x04, 0x05):
                entry["Date"] = f"{rec.year:04d}-{rec.month:02d}-{rec.day:02d}" if rec.month else None
                text = rec.fields[0] if rec.fields else ""
                parts = text.split("\n", 1)
                entry["Title"] = parts[0]
                entry["Data"] = parts[1] if len(parts) > 1 else ""
            elif rec.category in (0x06, 0x07, 0x08):
                entry["Date"] = f"{rec.year:04d}-{rec.month:02d}-{rec.day:02d}" if rec.month else None
                entry["Priority"] = rec.todo_priority
                entry["Todo"] = rec.fields[0] if rec.fields else ""
                entry["Todo Checked"] = rec.todo_done
            else:
                entry["date"] = f"{rec.year:04d}-{rec.month:02d}-{rec.day:02d}" if rec.month else None
                entry["fields"] = rec.fields
            if rec.raw_prefix:
                entry["raw_prefix"] = rec.raw_prefix.hex()
            if rec.category in (0x09, 0x0A, 0x0B):
                entry["expense_type"] = rec.expense_type
                entry["payment"] = rec.expense_payment
                entry["amount"] = rec.expense_amount
                entry["receipt"] = rec.expense_receipt
            elif rec.category in (0x0D, 0x0E):
                entry["schedule_type"] = rec.schedule_type
                if rec.category == 0x0E:
                    entry["start"] = f"{rec.schedule_start_hour:02d}:{rec.schedule_start_min:02d}"
                    entry["end"] = f"{rec.schedule_end_hour:02d}:{rec.schedule_end_min:02d}"
                    if rec.schedule_alarm_hour != 0xFF:
                        entry["alarm"] = f"{rec.schedule_alarm_hour:02d}:{rec.schedule_alarm_min:02d}"
            cat_records.append(entry)
        data["categories"][f"0x{cat:02X}"] = cat_records
    return data


def _parse_date(s: str) -> tuple[int, int, int]:
    """Parse 'YYYY-MM-DD' to (year, month, day)."""
    if not s:
        return (0, 0, 0)
    parts = s.split("-")
    return (int(parts[0]), int(parts[1]), int(parts[2]))


def dict_to_records(data: dict) -> dict[int, list[Record]]:
    """Convert JSON dict (from records_to_dict) back to Record objects."""
    grouped = {}
    for cat_key, cat_records in data.get("categories", {}).items():
        cat = int(cat_key, 16)
        recs = []
        for entry in cat_records:
            rec = Record(category=cat, sequence=entry.get("sequence", 0))

            # Restore date
            date_str = entry.get("Date") or entry.get("date") or ""
            if date_str:
                rec.year, rec.month, rec.day = _parse_date(date_str)

            # Restore raw_prefix from hex if present (fallback for all types)
            raw_prefix_hex = entry.get("raw_prefix")

            if cat in (0x00, 0x01, 0x02):
                # Telephone: rebuild fields list from named keys
                rec.fields = [entry.get(name, "") for name in P.TELEPHONE_FIELD_NAMES]
            elif cat in (0x03, 0x04, 0x05):
                # Memo: Title + Data joined by newline
                title = entry.get("Title", "")
                body = entry.get("Data", "")
                text = title + "\n" + body if body else title
                rec.fields = [text] if text else []
                if raw_prefix_hex:
                    rec.raw_prefix = bytes.fromhex(raw_prefix_hex)
                else:
                    rec.raw_prefix = bytes(_PREFIX_SIZES.get(cat, 0))
            elif cat in (0x06, 0x07, 0x08):
                # Todo
                rec.fields = [entry.get("Todo", "")]
                if raw_prefix_hex:
                    rec.raw_prefix = bytes.fromhex(raw_prefix_hex)
                else:
                    priority = entry.get("Priority", 1)
                    done = 0x08 if entry.get("Todo Checked") else 0x00
                    rec.raw_prefix = bytes([priority - 1, done, 0x00, 0x00, 0x00])
            elif cat in (0x09, 0x0A, 0x0B):
                # Expense (lists 1-3)
                rec.fields = [entry.get("fields", [""])[0]] if "fields" in entry else [""]
                if raw_prefix_hex:
                    rec.raw_prefix = bytes.fromhex(raw_prefix_hex)
                else:
                    payment_idx = EXPENSE_PAYMENTS.index(entry.get("payment", "Cash")) if entry.get("payment") in EXPENSE_PAYMENTS else 0
                    type_idx = EXPENSE_TYPES.index(entry.get("expense_type", "Miscellaneous")) if entry.get("expense_type") in EXPENSE_TYPES else 7
                    receipt = 0x00 if entry.get("receipt") else 0x01
                    amount_bcd = _encode_bcd_amount(entry.get("amount", "0.00"))
                    prefix = bytearray([payment_idx, type_idx, receipt])
                    prefix.extend(amount_bcd)
                    prefix.extend(bytes(12 - len(prefix)))  # pad to 12
                    rec.raw_prefix = bytes(prefix)
            elif cat in (0x0D, 0x0E, 0x0F):
                # Schedule / Reminder
                rec.fields = [entry.get("fields", [""])[0]] if "fields" in entry else [""]
                if raw_prefix_hex:
                    rec.raw_prefix = bytes.fromhex(raw_prefix_hex)
                else:
                    rec.raw_prefix = bytes(_PREFIX_SIZES.get(cat, 0))
                # Timed schedule: restore start time into sequence
                if cat == 0x0E and "start" in entry:
                    parts = entry["start"].split(":")
                    rec.sequence = int(parts[1])  # start minute
            else:
                rec.fields = entry.get("fields", [])
                if raw_prefix_hex:
                    rec.raw_prefix = bytes.fromhex(raw_prefix_hex)

            recs.append(rec)
        grouped[cat] = recs
    return grouped


def cmd_pull(args):
    session = open_device(args)
    try:
        records = session.receive_records()
    finally:
        session.close()

    sync_date = datetime.now().strftime("%Y%m%d-%H%M%S")
    data = records_to_dict(records)

    total = sum(len(recs) for recs in records.values())

    if not args.dry_run:
        data_dir = args.data_dir
        os.makedirs(data_dir, exist_ok=True)
        filename = f"casio-sync-{sync_date}.json"
        path = os.path.join(data_dir, filename)
        with open(path, "w") as f:
            json.dump(data, f, indent=2)
        print(f"Saved {total} records to {path}")
    else:
        print(f"Dry run: would save {total} records")

    print(f"Pull complete: {len(records)} categories, {total} records")


def cmd_dump(args):
    session = open_device(args)
    try:
        records = session.receive_records()
    finally:
        session.close()

    cat_names = {
        0x00: "Telephone 1", 0x01: "Telephone 2", 0x02: "Telephone 3",
        0x03: "Memo 1", 0x04: "Memo 2", 0x05: "Memo 3",
        0x06: "Todo List 1", 0x07: "Todo List 2",
        0x08: "Todo List 3", 0x09: "Expense 1",
        0x0A: "Expense 2", 0x0B: "Expense 3",
        0x0D: "Schedule", 0x0E: "Schedule (timed)", 0x0F: "Reminder",
    }
    for cat, recs in sorted(records.items()):
        label = cat_names.get(cat, f"Unknown")
        print(f"\n=== {label} (0x{cat:02X}) — {len(recs)} records ===")
        for i, rec in enumerate(recs):
            date_str = f"{rec.year:04d}-{rec.month:02d}-{rec.day:02d}" if rec.month else ""
            if rec.category in (0x00, 0x01, 0x02):
                print(f"  [{i}] {rec.name}")
                for j, val in enumerate(rec.fields):
                    if val and j > 0:
                        label = P.TELEPHONE_FIELD_NAMES[j] if j < len(P.TELEPHONE_FIELD_NAMES) else f"field[{j}]"
                        print(f"       {label}: {val}")
            elif rec.category in (0x03, 0x04, 0x05):
                text = rec.fields[0] if rec.fields else ""
                title = text.split("\n", 1)[0]
                print(f"  [{i}] {date_str}  {title}")
            elif rec.category in (0x09, 0x0A, 0x0B):
                rcpt = "Y" if rec.expense_receipt else "N"
                print(f"  [{i}] {date_str}  ${rec.expense_amount}  {rec.expense_type}/{rec.expense_payment}  rcpt={rcpt}  {rec.fields[0] if rec.fields else ''}")
            elif rec.category in (0x06, 0x07, 0x08):
                done = "DONE" if rec.todo_done else "    "
                print(f"  [{i}] P{rec.todo_priority} {done}  {rec.fields[0] if rec.fields else ''}")
            elif rec.category == 0x0D:
                print(f"  [{i}] {date_str}  type={rec.schedule_type}  {rec.fields[0] if rec.fields else ''}")
            elif rec.category == 0x0E:
                alarm_str = f"alarm={rec.schedule_alarm_hour:02d}:{rec.schedule_alarm_min:02d}" if rec.schedule_alarm_hour != 0xFF else "no alarm"
                print(f"  [{i}] {date_str}  {rec.schedule_start_hour:02d}:{rec.schedule_start_min:02d}-{rec.schedule_end_hour:02d}:{rec.schedule_end_min:02d}  type={rec.schedule_type}  {alarm_str}  {rec.fields[0] if rec.fields else ''}")
            else:
                print(f"  [{i}] {date_str}  {rec.fields[0] if rec.fields else ''}")


def cmd_push(args):
    data_dir = args.data_dir
    if args.file:
        path = args.file
    else:
        path = find_latest_sync(data_dir)
        if not path:
            print(f"No sync files in {data_dir}/. Specify --file or run 'pull' first.", file=sys.stderr)
            sys.exit(1)

    print(f"Using {path}")
    with open(path) as f:
        data = json.load(f)

    records = dict_to_records(data)
    total = sum(len(recs) for recs in records.values())
    print(f"Loaded {total} records in {len(records)} categories")

    if args.dry_run:
        for cat, recs in sorted(records.items()):
            print(f"  0x{cat:02X}: {len(recs)} records")
        print("Dry run: not connecting to device")
        return

    session = open_device(args)
    try:
        session.push_records(records)
    finally:
        session.close()

    print(f"Push complete: {total} records sent")


def find_latest_sync(data_dir: str) -> str:
    """Find the most recent casio-sync-*.json file."""
    import glob
    files = sorted(glob.glob(os.path.join(data_dir, "casio-sync-*.json")))
    if not files:
        return None
    return files[-1]


def cmd_export(args):
    data_dir = args.data_dir
    path = find_latest_sync(data_dir)
    if not path:
        print(f"No sync files in {data_dir}/. Run 'pull' first.", file=sys.stderr)
        sys.exit(1)

    print(f"Using {path}")
    with open(path) as f:
        data = json.load(f)

    # Flatten all categories into a single record list
    records = []
    for cat_id, cat_records in data.get("categories", {}).items():
        for r in cat_records:
            r["category"] = cat_id
            records.append(r)

    out = args.file
    fmt = args.format

    if fmt == "json":
        with open(out, "w") as f:
            json.dump(data, f, indent=2)
    elif fmt == "csv":
        with open(out, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["Category", "Sequence", "Fields"])
            for r in records:
                w.writerow([r.get("category", ""), r.get("sequence", ""),
                            "|".join(r.get("fields", []))])
    elif fmt == "vcf":
        with open(out, "w") as f:
            for r in records:
                f.write("BEGIN:VCARD\nVERSION:3.0\n")
                f.write(f"FN:{r.get('name', '')}\n")
                for key in ("phone1", "phone2", "phone3"):
                    if r.get(key):
                        f.write(f"TEL;TYPE=VOICE:{r[key]}\n")
                if r.get("address"):
                    f.write(f"ADR:;;{r['address']};;;;\n")
                if r.get("email"):
                    f.write(f"EMAIL:{r['email']}\n")
                if r.get("note"):
                    f.write(f"NOTE:{r['note']}\n")
                f.write("END:VCARD\n")
    else:
        print(f"Unknown format: {fmt}", file=sys.stderr)
        sys.exit(1)

    print(f"Exported {len(records)} records to {out}")


def cmd_import(args):
    data_dir = args.data_dir
    os.makedirs(data_dir, exist_ok=True)

    inp = args.file
    fmt = args.format

    if fmt == "json":
        with open(inp) as f:
            data = json.load(f)
        records = data.get("telephone", data if isinstance(data, list) else [])
    elif fmt == "csv":
        with open(inp, newline="") as f:
            reader = csv.DictReader(f)
            records = []
            for row in reader:
                records.append({
                    "name": row.get("Name", ""),
                    "phone1": row.get("Phone1", ""),
                    "phone2": row.get("Phone2", ""),
                    "phone3": row.get("Phone3", ""),
                    "company": row.get("Company", ""),
                    "address": row.get("Address", ""),
                    "email": row.get("Email", ""),
                    "note": row.get("Note", ""),
                })
    else:
        print(f"Unknown format: {fmt}", file=sys.stderr)
        sys.exit(1)

    sync_date = datetime.now().strftime("%Y%m%d-%H%M%S")
    data = {
        "sync_date": datetime.now().isoformat(),
        "categories": {"0x00": records},
    }
    filename = f"casio-sync-{sync_date}.json"
    path = os.path.join(data_dir, filename)
    with open(path, "w") as f:
        json.dump(data, f, indent=2)

    print(f"Imported {len(records)} records to {path}")


def main():
    parser = argparse.ArgumentParser(
        prog="casio-sync",
        description="Casio SF-7100SY sync tool",
    )
    parser.add_argument("--serial", "-s", default="", help="FTDI serial number, not device path (e.g. BG034NXF)")
    parser.add_argument("--baud", type=int, default=9600, help="baud rate")
    parser.add_argument("--data-dir", default="data", help="local data directory")
    parser.add_argument("--verbose", "-v", action="store_true", help="verbose output")
    parser.add_argument("--dry-run", "-n", action="store_true", help="show what would be done")

    sub = parser.add_subparsers(dest="command")

    sub.add_parser("pull", help="download all data from device")
    sub.add_parser("dump", help="display device contents without saving")

    p_push = sub.add_parser("push", help="write records to device from JSON")
    p_push.add_argument("--file", help="JSON file to push (default: latest sync file)")

    p_export = sub.add_parser("export", help="export data to file")
    p_export.add_argument("file", help="output file path")
    p_export.add_argument("--format", "-f", default="json", choices=["json", "csv", "vcf"])

    p_import = sub.add_parser("import", help="import data from file")
    p_import.add_argument("file", help="input file path")
    p_import.add_argument("--format", "-f", default="json", choices=["json", "csv"])

    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(message)s",
        datefmt="%H:%M:%S",
    )

    if not args.command:
        parser.print_help()
        sys.exit(1)

    cmds = {
        "pull": cmd_pull,
        "push": cmd_push,
        "dump": cmd_dump,
        "export": cmd_export,
        "import": cmd_import,
    }

    cmds[args.command](args)


if __name__ == "__main__":
    main()
