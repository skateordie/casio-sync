/**
 * PCSync session — 4-phase sync protocol.
 * Port of casio/session.py + casio/connection.py
 */

import * as P from './protocol.js';
import { parseRecord, encodeRecord } from './record.js';

const CAT_NAMES = {
  0x00: 'Telephone 1', 0x01: 'Telephone 2', 0x02: 'Telephone 3',
  0x03: 'Memo 1', 0x04: 'Memo 2', 0x05: 'Memo 3',
  0x06: 'Todo 1', 0x07: 'Todo 2', 0x08: 'Todo 3',
  0x09: 'Expense 1', 0x0A: 'Expense 2', 0x0B: 'Expense 3',
  0x0D: 'Schedule', 0x0E: 'Schedule (timed)',
  0x0F: 'Reminder',
};

function catName(cat) {
  return CAT_NAMES[cat] || `Category 0x${cat.toString(16).padStart(2, '0')}`;
}

function recordSummary(rec) {
  if (rec.category <= 0x02) {
    const name = (rec.fields && rec.fields[0]) || '(unnamed)';
    const phone = (rec.fields && rec.fields[1]) || '';
    return phone ? `${name} — ${phone}` : name;
  } else if (rec.category <= 0x05) {
    const text = (rec.fields && rec.fields[0]) || '';
    return text.split('\n')[0].substring(0, 50) || '(empty memo)';
  } else if (rec.category <= 0x08) {
    return (rec.fields && rec.fields[0]) || '(empty todo)';
  } else if (rec.category <= 0x0B) {
    return (rec.fields && rec.fields[0]) || '(expense)';
  } else {
    return (rec.fields && rec.fields[0]) || '(record)';
  }
}

export class SyncSession {
  constructor(port, onLog) {
    this.port = port;
    this.log = onLog || (() => {});
  }

  // -- Frame I/O --

  async readFrame() {
    let skipped = 0;
    while (true) {
      const b = await this.port.readByte();
      if (b === P.HEADER_EA) break;
      if (b !== P.SYNC) {
        skipped++;
        if (skipped > 256) throw new Error(`Too many garbage bytes`);
      }
    }

    const model = await this.port.readByte();
    if (model !== P.HEADER_MODEL) throw new Error(`Bad model byte 0x${model.toString(16)}`);

    const cmd = await this.port.readByte();
    const payload = await this._readPayload(cmd);

    const frame = new Uint8Array(2 + payload.length);
    frame[0] = P.HEADER_MODEL;
    frame[1] = cmd;
    frame.set(payload, 2);

    if (!P.verifyChecksum(frame)) {
      this.log(`Checksum error on ${P.cmdName(cmd)}`);
    }

    return frame;
  }

  async _readPayload(cmd) {
    if (cmd === P.CMD_RECORD_DATA) return this._readUntilRecordEnd();
    const size = P.PAYLOAD_SIZES[cmd];
    if (size === undefined) throw new Error(`Unknown command 0x${cmd.toString(16)}`);
    return this.port.readExactly(size);
  }

  async _readUntilRecordEnd() {
    let running = P.HEADER_MODEL + P.CMD_RECORD_DATA;
    const buf = [];
    while (true) {
      const b = await this.port.readByte();
      buf.push(b);
      running = (running + b) & 0xFF;
      if (b === P.RECORD_END) {
        const chk = await this.port.readByte();
        if (chk === running) {
          buf.push(chk);
          return new Uint8Array(buf);
        }
        buf.push(chk);
        running = (running + chk) & 0xFF;
      }
    }
  }

  async sendSync() {
    await this.port.write(new Uint8Array([P.SYNC]));
  }

  async sendCommand(cmd) {
    const payload = P.appendChecksum(new Uint8Array([P.HEADER_MODEL, cmd]));
    const frame = new Uint8Array(2 + payload.length);
    frame[0] = P.SYNC;
    frame[1] = P.HEADER_EA;
    frame.set(payload, 2);
    await this.port.write(frame);
  }

  async sendFrame(payload) {
    const withChecksum = P.appendChecksum(payload);
    const frame = new Uint8Array(2 + withChecksum.length);
    frame[0] = P.SYNC;
    frame[1] = P.HEADER_EA;
    frame.set(withChecksum, 2);
    await this.port.write(frame);
  }

  // -- Session flow --

  async negotiate() {
    this.log('Waiting for device...');
    const savedTimeout = this.port.timeout;
    this.port.timeout = 60000;

    await this.readFrame();
    this.log('Device connected');

    await this.sendCommand(P.CMD_FULL_SYNC);
    await this.readFrame();
    await this.sendCommand(P.CMD_SYNC_START);

    this.port.timeout = savedTimeout;
    this.log('Handshake complete');
  }

  async disconnect() {
    try {
      await this.sendCommand(P.CMD_DISCONNECT);
    } catch (e) {
      this.log(`Disconnect error: ${e.message}`);
    }
  }

  async receiveRecords(onRecord) {
    this.port.timeout = 5000;
    this.log('Querying categories...');
    await this._phase2QueryCategories();

    this.log('Selecting categories...');
    await this._phase3SelectCategories();

    this.port.timeout = 10000;
    this.log('Receiving records...');
    return this._phase4ReceiveRecords(onRecord);
  }

  async pushRecords(records, onRecord) {
    this.port.timeout = 5000;
    this.log('Querying categories...');
    await this._phase2QueryCategories();

    this.log('Selecting categories...');
    await this._phase3SelectCategories();

    this.port.timeout = 10000;
    this.log('Sending records...');
    return this._phase4SendRecords(records, onRecord);
  }

  // -- Phase implementations --

  async _phase2QueryCategories() {
    let queryCount = 0;
    while (queryCount < P.MAX_CATEGORIES) {
      let frame;
      try { frame = await this.readFrame(); }
      catch (e) { break; }

      const cmd = frame[1];
      if (cmd === P.CMD_CATEGORY_STATUS) {
        await this.sendSync();
      } else if (cmd === P.CMD_READY) {
        await this.sendSync();
        await this.sendCommand(P.CMD_QUERY_CATEGORY);
        queryCount++;
      } else {
        break;
      }
    }
  }

  async _phase3SelectCategories() {
    for (let cat = 0; cat < P.MAX_CATEGORIES; cat++) {
      const payload = new Uint8Array([P.HEADER_MODEL, P.CMD_SELECT_CATEGORY, cat, 0, 0]);
      await this.sendFrame(payload);

      const b = await this.port.readByte();
      if (b !== P.SYNC) this.log(`Warning: unexpected ACK 0x${b.toString(16)}`);

      await this.sendCommand(P.CMD_READY_FOR_NEXT);

      if (cat < P.MAX_CATEGORIES - 1) {
        const b2 = await this.port.readByte();
      }
    }
  }

  async _phase4ReceiveRecords(onRecord) {
    const grouped = {};
    let total = 0;
    let currentCat = null;
    let catRecordCount = 0;

    while (true) {
      let frame;
      try { frame = await this.readFrame(); }
      catch (e) { break; }

      const cmd = frame[1];
      if (cmd === P.CMD_RECORD_DATA) {
        const recData = frame.subarray(2, frame.length - 1);
        const rec = parseRecord(recData);

        if (rec.category !== currentCat) {
          if (currentCat !== null && catRecordCount > 0) {
            this.log(`  ${catName(currentCat)}: ${catRecordCount} records`);
          }
          currentCat = rec.category;
          catRecordCount = 0;
        }
        catRecordCount++;
        total++;

        if (!grouped[rec.category]) grouped[rec.category] = [];
        grouped[rec.category].push(rec);
        this.log(`  ${recordSummary(rec)}`);
        if (onRecord) onRecord(rec);
        await this.sendSync();

      } else if (cmd === P.CMD_READY_TO_RECV) {
        if (currentCat !== null && catRecordCount > 0) {
          this.log(`  ${catName(currentCat)}: ${catRecordCount} records`);
          currentCat = null;
          catRecordCount = 0;
        }
        await this.sendCommand(P.CMD_NEXT_RECORD);

      } else if (cmd === P.CMD_IDENTIFY) {
        if (currentCat !== null && catRecordCount > 0) {
          this.log(`  ${catName(currentCat)}: ${catRecordCount} records`);
        }
        break;

      } else {
        this.log(`Unexpected response: ${P.cmdName(cmd)}`);
        break;
      }
    }

    this.log(`Pull complete: ${total} records`);
    return grouped;
  }

  async _phase4SendRecords(toSend, onRecord) {
    const catOrder = Array.from({ length: P.MAX_CATEGORIES }, (_, i) => i);
    let catIndex = 0;
    let sentTotal = 0;
    let deviceRecords = 0;

    while (true) {
      let frame;
      try { frame = await this.readFrame(); }
      catch (e) { break; }

      const cmd = frame[1];
      if (cmd === P.CMD_RECORD_DATA) {
        const recData = frame.subarray(2, frame.length - 1);
        const rec = parseRecord(recData);
        deviceRecords++;
        await this.sendSync();

      } else if (cmd === P.CMD_READY_TO_RECV) {
        const cat = catIndex < catOrder.length ? catOrder[catIndex] : null;
        catIndex++;
        const recs = cat !== null && toSend[cat] ? toSend[cat] : [];

        if (recs.length > 0) {
          this.log(`Sending ${recs.length} ${catName(cat)} records...`);
        }

        for (const rec of recs) {
          await this.sendSync();
          const payload = encodeRecord(rec);
          await this.sendFrame(payload);
          this.log(`  ${recordSummary(rec)}`);
          const ack = await this.port.readByte();
          if (ack !== P.SYNC) this.log(`Warning: unexpected ACK 0x${ack.toString(16)}`);
          sentTotal++;
          if (onRecord) onRecord(rec);
        }

        await this.sendCommand(P.CMD_NEXT_RECORD);

      } else if (cmd === P.CMD_IDENTIFY) {
        break;

      } else {
        this.log(`Unexpected response: ${P.cmdName(cmd)}`);
        break;
      }
    }

    this.log(`Push complete: ${sentTotal} sent, ${deviceRecords} on device`);
  }
}
