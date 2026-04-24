"""High-level PCSync sync session."""

import logging
from collections import defaultdict
from . import protocol as P
from .connection import Connection, ConnState
from .record import Record, parse_record, encode_record
from .serial import FtdiPort

log = logging.getLogger(__name__)


class SyncSession:
    """Manages a PCSync protocol session."""

    def __init__(self, port: FtdiPort):
        self.conn = Connection(port)

    def negotiate(self):
        """Establish a sync session (FullSync → SyncStart)."""
        self.conn.connect()
        self.conn.state = ConnState.SYNCING

    def receive_records(self) -> dict[int, list[Record]]:
        """Read all records from the device.

        Protocol flow (from FA-128 Portmon captures):

        Phase 2: Category Query (16 rounds)
          [CategoryStatus → ACK → Ready → QueryCategory] × 16
          Device sends BD after 16th → end of phase

        Phase 3: Select All Categories
          [SelectCategory(N) → ACK → ReadyForNext → ACK] × 16

        Phase 4: Record Data Transfer
          For each category with data:
            Device sends records (0x0F) → PC ACKs each
            Device sends ReadyToReceive (0x10) → PC sends NextRecord (0x11)
          After all categories: device sends Identify → done
        """
        if self.conn.state != ConnState.SYNCING:
            raise RuntimeError(f"not in sync state ({self.conn.state.name})")

        saved_timeout = self.conn.port.timeout
        self.conn.port.timeout = 5

        # Phase 2: Category Query
        self._phase2_query_categories()

        # Phase 3: Select All Categories
        self._phase3_select_categories()

        # Phase 4: Receive Records
        self.conn.port.timeout = 10
        grouped = self._phase4_receive_records()

        self.conn.port.timeout = saved_timeout
        return grouped

    def _phase2_query_categories(self):
        """Phase 2: Query all 16 categories."""
        query_count = 0

        while query_count < P.MAX_CATEGORIES:
            try:
                frame = self.conn.read_frame()
            except TimeoutError:
                log.info(f"Phase 2 ended after {query_count} queries")
                break

            cmd = frame[1]

            if cmd == P.CMD_CATEGORY_STATUS:
                status = frame[2:-1] if len(frame) > 3 else b''
                log.debug(f"CategoryStatus: {status.hex()}")
                self.conn.send_sync()

            elif cmd == P.CMD_READY:
                self.conn.send_sync()
                self.conn.send_command(P.CMD_QUERY_CATEGORY)
                query_count += 1
                log.debug(f"QueryCategory #{query_count}")

            else:
                log.info(f"Phase 2: unexpected {P.cmd_name(cmd)}")
                break

        log.info(f"Phase 2 complete ({query_count} categories queried)")

    def _phase3_select_categories(self):
        """Phase 3: Select all 16 categories for data transfer."""
        for cat in range(P.MAX_CATEGORIES):
            # SelectCategory: 12 12 <cat> 00 00 <checksum>
            payload = bytes([P.HEADER_MODEL, P.CMD_SELECT_CATEGORY, cat, 0, 0])
            self.conn.send_frame(payload)
            log.debug(f"SelectCategory {cat}")

            # Read ACK (BD)
            b = self.conn.port.read_byte()
            if b != P.SYNC:
                log.warning(f"Expected ACK after SelectCategory, got 0x{b:02X}")

            # ReadyForNext
            self.conn.send_command(P.CMD_READY_FOR_NEXT)
            log.debug(f"ReadyForNext {cat}")

            # Read ACK (BD) — except possibly the last one
            if cat < P.MAX_CATEGORIES - 1:
                b = self.conn.port.read_byte()
                if b != P.SYNC:
                    log.warning(f"Expected ACK after ReadyForNext, got 0x{b:02X}")

        log.info("Phase 3 complete (all categories selected)")

    def _phase4_receive_records(self) -> dict[int, list[Record]]:
        """Phase 4: Receive record data from all categories."""
        grouped: dict[int, list[Record]] = defaultdict(list)
        cat_count = 0

        while True:
            try:
                frame = self.conn.read_frame()
            except TimeoutError:
                log.info(f"Phase 4 ended (timeout), {cat_count} categories processed")
                break

            cmd = frame[1]

            if cmd == P.CMD_RECORD_DATA:
                # Record: 12 0F <cat> 00 00 00 <seq> <data...> FF <checksum>
                rec_data = frame[2:-1]  # skip model+cmd prefix and checksum
                rec = parse_record(rec_data)
                grouped[rec.category].append(rec)
                log.info(f"Record: cat=0x{rec.category:02X} seq={rec.sequence} "
                         f"name={rec.name!r}")
                self.conn.send_sync()

            elif cmd == P.CMD_READY_TO_RECV:
                # End of category — send NextRecord to advance
                cat_count += 1
                log.debug(f"EndOfCategory #{cat_count}")
                self.conn.send_command(P.CMD_NEXT_RECORD)

            elif cmd == P.CMD_IDENTIFY:
                # Device sends new Identify after all data — session complete
                log.info("Device sent final Identify — sync complete")
                break

            else:
                log.info(f"Phase 4: unexpected {P.cmd_name(cmd)}")
                break

        total = sum(len(recs) for recs in grouped.values())
        log.info(f"Phase 4 complete: {total} records in {len(grouped)} categories")
        return dict(grouped)

    def push_records(self, records: dict[int, list[Record]]):
        """Write records to the device.

        Protocol: Phase 2 + 3 same as pull. Phase 4: device sends its
        records first (we ACK each), then sends ReadyToReceive — we send
        our records for that category, then NextRecord to advance.
        """
        if self.conn.state != ConnState.SYNCING:
            raise RuntimeError(f"not in sync state ({self.conn.state.name})")

        saved_timeout = self.conn.port.timeout
        self.conn.port.timeout = 5

        self._phase2_query_categories()
        self._phase3_select_categories()

        self.conn.port.timeout = 10
        self._phase4_send_records(records)

        self.conn.port.timeout = saved_timeout

    def _phase4_send_records(self, to_send: dict[int, list[Record]]):
        """Phase 4: receive device records, then send ours per category."""
        cat_index = 0
        # Categories are visited in order 0x00..0x0F
        cat_order = list(range(P.MAX_CATEGORIES))
        sent_total = 0

        while True:
            try:
                frame = self.conn.read_frame()
            except TimeoutError:
                log.info(f"Phase 4 ended (timeout), sent {sent_total} records")
                break

            cmd = frame[1]

            if cmd == P.CMD_RECORD_DATA:
                # Device sending its existing records — ACK each
                rec_data = frame[2:-1]
                rec = parse_record(rec_data)
                log.info(f"Device record: cat=0x{rec.category:02X} seq={rec.sequence} "
                         f"name={rec.name!r}")
                self.conn.send_sync()

            elif cmd == P.CMD_READY_TO_RECV:
                # Device ready for our records in current category
                cat = cat_order[cat_index] if cat_index < len(cat_order) else None
                cat_index += 1
                recs = to_send.get(cat, []) if cat is not None else []

                for rec in recs:
                    self.conn.send_sync()
                    payload = encode_record(rec)
                    self.conn.send_frame(payload)
                    log.info(f"Sent record: cat=0x{rec.category:02X} seq={rec.sequence}")
                    # Wait for ACK
                    b = self.conn.port.read_byte()
                    if b != P.SYNC:
                        log.warning(f"Expected ACK after record, got 0x{b:02X}")
                    sent_total += 1

                # Done with this category
                self.conn.send_command(P.CMD_NEXT_RECORD)
                log.debug(f"NextRecord for category {cat:#04x}" if cat is not None else "NextRecord")

            elif cmd == P.CMD_IDENTIFY:
                log.info(f"Device sent final Identify — push complete, sent {sent_total} records")
                break

            else:
                log.info(f"Phase 4: unexpected {P.cmd_name(cmd)}")
                break

    def close(self):
        """Terminate the sync session."""
        self.conn.close()
