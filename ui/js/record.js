/**
 * Record parsing and encoding for PCSync protocol.
 * Port of casio/record.py
 */

import * as P from './protocol.js';

// CP850 decode table for bytes 0x80-0xFF
const CP850_HIGH = '\u00C7\u00FC\u00E9\u00E2\u00E4\u00E0\u00E5\u00E7\u00EA\u00EB\u00E8\u00EF\u00EE\u00EC\u00C4\u00C5\u00C9\u00E6\u00C6\u00F4\u00F6\u00F2\u00FB\u00F9\u00FF\u00D6\u00DC\u00F8\u00A3\u00D8\u00D7\u00192\u00E1\u00ED\u00F3\u00FA\u00F1\u00D1\u00AA\u00BA\u00BF\u00AE\u00AC\u00BD\u00BC\u00A1\u00AB\u00BB\u2591\u2592\u2593\u2502\u2524\u00C1\u00C2\u00C0\u00A9\u2563\u2551\u2557\u255D\u00A2\u00A5\u2510\u2514\u2534\u252C\u251C\u2500\u253C\u00E3\u00C3\u255A\u2554\u2569\u2566\u2560\u2550\u256C\u00A4\u00F0\u00D0\u00CA\u00CB\u00C8\u0131\u00CD\u00CE\u00CF\u2518\u250C\u2588\u2584\u00A6\u00CC\u2580\u00D3\u00DF\u00D4\u00D2\u00F5\u00D5\u00B5\u00FE\u00DE\u00DA\u00DB\u00D9\u00FD\u00DD\u00AF\u00B4\u00AD\u00B1\u2017\u00BE\u00B6\u00A7\u00F7\u00B8\u00B0\u00A8\u00B7\u00B9\u00B3\u00B2\u25A0\u00A0';

// Build reverse CP850 encode map
const CP850_ENCODE = new Map();
for (let i = 0; i < 128; i++) {
  CP850_ENCODE.set(CP850_HIGH[i], 0x80 + i);
}

export function decodeCP850(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) s += String.fromCharCode(b);
    else s += CP850_HIGH[b - 0x80] || '\uFFFD';
  }
  return s;
}

export function encodeCP850(str) {
  const result = [];
  for (const ch of str) {
    const code = ch.charCodeAt(0);
    if (code < 0x80) {
      result.push(code);
    } else {
      const mapped = CP850_ENCODE.get(ch);
      result.push(mapped !== undefined ? mapped : 0x3F); // '?' for unmapped
    }
  }
  return new Uint8Array(result);
}

// Expense type/payment names
export const EXPENSE_TYPES = [
  'Meals', 'Hotel', 'Car', 'Phone',
  'Fares', 'Entertainment', 'Tips', 'Miscellaneous',
];

export const EXPENSE_PAYMENTS = [
  'Cash', 'Check', 'Credit Card', 'Other',
  'Other 1', 'Other 2', 'Other 3', 'Other 4',
];

// Prefix sizes by category
export const PREFIX_SIZES = {
  0x03: 3, 0x04: 3, 0x05: 3,       // Memo 1-3
  0x06: 5, 0x07: 5, 0x08: 5,       // Todo 1-3
  0x09: 12, 0x0A: 12, 0x0B: 12,    // Expense 1-3
  0x0D: 5,                           // Schedule date-only
  0x0E: 11,                          // Schedule timed
  0x0F: 11,                          // Reminder
};

// BCD amount decode/encode
export function decodeBcdAmount(bytes) {
  const digits = [];
  for (let i = 0; i < bytes.length; i++) {
    digits.push((bytes[i] >> 4) & 0x0F);
    digits.push(bytes[i] & 0x0F);
  }
  while (digits.length && digits[0] === 0xF) digits.shift();
  if (!digits.length) return '0.00';
  while (digits.length < 3) digits.unshift(0);
  const integer = digits.slice(0, -2);
  const cents = digits.slice(-2);
  return (integer.length ? integer.join('') : '0') + '.' + cents.join('');
}

export function encodeBcdAmount(s) {
  s = s.replace('.', '');
  while (s.length < 8) s = 'F' + s;
  s = s.slice(-8);
  const result = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const hi = parseInt(s[i * 2], 16);
    const lo = parseInt(s[i * 2 + 1], 16);
    result[i] = (hi << 4) | lo;
  }
  return result;
}

/**
 * Parse a record from cmd 0F frame payload.
 * Input: bytes after '12 0F' — cat, day, month, [year], seq, [prefix], fields, FF.
 */
export function parseRecord(data) {
  if (data.length < 5) throw new Error(`Record data too short: ${data.length} bytes`);

  // Device always sends 5-byte header: cat, day, month, year, seq
  // (4-byte header without year is only used when WRITING telephone records)
  const category = data[0];
  const day = data[1];
  const month = data[2];
  const year = data[3] + 1900;
  const sequence = data[4];
  const fieldStart = 5;

  let fieldData = data.slice(fieldStart);
  if (fieldData.length && fieldData[fieldData.length - 1] === P.RECORD_END) {
    fieldData = fieldData.slice(0, -1);
  }

  // Split off type-specific metadata prefix
  const prefixSize = PREFIX_SIZES[category] || 0;
  let rawPrefix = new Uint8Array(0);
  if (prefixSize && fieldData.length >= prefixSize) {
    rawPrefix = fieldData.slice(0, prefixSize);
    fieldData = fieldData.slice(prefixSize);
  }

  // Decode fields
  let fields;
  if (category <= 0x02) {
    // Telephone: split by 0x0A
    fields = [];
    let start = 0;
    for (let i = 0; i <= fieldData.length; i++) {
      if (i === fieldData.length || fieldData[i] === P.FIELD_SEPARATOR) {
        fields.push(decodeCP850(fieldData.slice(start, i)).replace(/\x0b/g, '\n'));
        start = i + 1;
      }
    }
  } else {
    const text = decodeCP850(fieldData).replace(/\x0b/g, '\n');
    fields = text ? [text] : [];
  }

  return { category, day, month, year, sequence, rawPrefix, fields };
}

/**
 * Encode a record to cmd 0F frame payload (12 0F ... FF, no checksum).
 */
export function encodeRecord(rec) {
  const parts = [P.HEADER_MODEL, P.CMD_RECORD_DATA];

  // All categories use 5-byte header: cat, day, month, year, seq
  // (Device sends and expects 5 bytes for all types including telephone)
  parts.push(
    rec.category, rec.day || 0, rec.month || 0,
    rec.year >= 1900 ? rec.year - 1900 : (rec.year || 0),
    rec.sequence || 0
  );

  // Raw prefix
  if (rec.rawPrefix && rec.rawPrefix.length) {
    for (let i = 0; i < rec.rawPrefix.length; i++) parts.push(rec.rawPrefix[i]);
  }

  // Fields
  for (let i = 0; i < (rec.fields || []).length; i++) {
    const f = rec.fields[i];
    if (rec.category <= 0x02) {
      // Telephone: replace newlines with 0x0B (device uses 0x0A as field separator)
      const encoded = encodeCP850(f.replace(/\n/g, '\x0b'));
      for (let j = 0; j < encoded.length; j++) parts.push(encoded[j]);
      if (i < rec.fields.length - 1) parts.push(P.FIELD_SEPARATOR);
    } else {
      const encoded = encodeCP850(f.replace(/\n/g, '\x0b'));
      for (let j = 0; j < encoded.length; j++) parts.push(encoded[j]);
    }
  }

  parts.push(P.RECORD_END);
  return new Uint8Array(parts);
}

// Record accessor helpers
export function getExpensePayment(rec) {
  if (![0x09, 0x0A, 0x0B].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 1) return '';
  const idx = rec.rawPrefix[0];
  return idx < EXPENSE_PAYMENTS.length ? EXPENSE_PAYMENTS[idx] : `Unknown(${idx})`;
}

export function getExpenseType(rec) {
  if (![0x09, 0x0A, 0x0B].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 2) return '';
  const idx = rec.rawPrefix[1];
  return idx < EXPENSE_TYPES.length ? EXPENSE_TYPES[idx] : `Unknown(${idx})`;
}

export function getExpenseReceipt(rec) {
  if (![0x09, 0x0A, 0x0B].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 3) return false;
  return rec.rawPrefix[2] === 0x00;
}

export function getExpenseAmount(rec) {
  if (![0x09, 0x0A, 0x0B].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 7) return '';
  return decodeBcdAmount(rec.rawPrefix.slice(3, 7));
}

export function getTodoPriority(rec) {
  if (![0x06, 0x07, 0x08].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 1) return 0;
  return rec.rawPrefix[0] + 1;
}

export function getTodoDone(rec) {
  if (![0x06, 0x07, 0x08].includes(rec.category) || !rec.rawPrefix || rec.rawPrefix.length < 2) return false;
  return rec.rawPrefix[1] === 0x08;
}

export function getScheduleType(rec) {
  if (rec.category === 0x0D && rec.rawPrefix && rec.rawPrefix.length >= 1) return rec.rawPrefix[0] + 1;
  if (rec.category === 0x0E && rec.rawPrefix && rec.rawPrefix.length >= 7) return rec.rawPrefix[6] + 1;
  return 1;
}
