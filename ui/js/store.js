/**
 * IndexedDB storage for Casio PDA records.
 * Compatible with casio-sync.py JSON format for import/export.
 */

import * as P from './protocol.js';
import {
  EXPENSE_TYPES, EXPENSE_PAYMENTS, PREFIX_SIZES,
  getExpenseType, getExpensePayment, getExpenseReceipt, getExpenseAmount,
  getTodoPriority, getTodoDone, getScheduleType,
  encodeBcdAmount,
} from './record.js';

const DB_NAME = 'casio-pda';
const DB_VERSION = 2;

let db = null;

export async function openDB() {
  if (db) return db;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      // v2: re-key records by [category, recordIndex] instead of [category, sequence]
      // because 'sequence' is overloaded (alarm day for reminders, start minute for timed schedules)
      if (d.objectStoreNames.contains('records')) {
        d.deleteObjectStore('records');
      }
      d.createObjectStore('records', { keyPath: ['category', 'recordIndex'] });
      if (!d.objectStoreNames.contains('syncs')) {
        d.createObjectStore('syncs', { autoIncrement: true });
      }
    };
    req.onsuccess = () => { db = req.result; resolve(db); };
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecords(grouped) {
  const d = await openDB();
  const tx = d.transaction('records', 'readwrite');
  const s = tx.objectStore('records');
  s.clear();
  for (const [cat, recs] of Object.entries(grouped)) {
    const catNum = typeof cat === 'string' ? parseInt(cat) : cat;
    for (let i = 0; i < recs.length; i++) {
      s.put({
        ...recs[i],
        category: catNum,
        recordIndex: i,
        rawPrefix: recs[i].rawPrefix ? Array.from(recs[i].rawPrefix) : [],
      });
    }
  }
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadRecords() {
  const d = await openDB();
  const tx = d.transaction('records', 'readonly');
  const store = tx.objectStore('records');
  const all = await new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const grouped = {};
  for (const rec of all) {
    if (rec.rawPrefix && Array.isArray(rec.rawPrefix)) {
      rec.rawPrefix = new Uint8Array(rec.rawPrefix);
    }
    if (!grouped[rec.category]) grouped[rec.category] = [];
    grouped[rec.category].push(rec);
  }
  return grouped;
}

export async function saveRecord(rec) {
  const d = await openDB();
  // Assign recordIndex if missing: next index in category
  if (rec.recordIndex === undefined) {
    const all = await loadRecords();
    const catRecs = all[rec.category] || [];
    rec.recordIndex = catRecs.length ? Math.max(...catRecs.map(r => r.recordIndex)) + 1 : 0;
  }
  const tx = d.transaction('records', 'readwrite');
  tx.objectStore('records').put({
    ...rec,
    rawPrefix: rec.rawPrefix ? Array.from(rec.rawPrefix) : [],
  });
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteRecord(category, recordIndex) {
  const d = await openDB();
  const tx = d.transaction('records', 'readwrite');
  tx.objectStore('records').delete([category, recordIndex]);
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function logSync(direction, recordCount) {
  const d = await openDB();
  const tx = d.transaction('syncs', 'readwrite');
  tx.objectStore('syncs').add({
    date: new Date().toISOString(),
    direction,
    recordCount,
  });
}

// -- JSON import/export (compatible with casio-sync.py format) --

export function recordsToDict(grouped) {
  const data = { sync_date: new Date().toISOString(), categories: {} };
  for (const [cat, recs] of Object.entries(grouped)) {
    const catNum = typeof cat === 'string' ? parseInt(cat) : cat;
    const catKey = `0x${catNum.toString(16).padStart(2, '0').toUpperCase()}`;
    const catRecords = recs.map(rec => {
      const entry = { sequence: rec.sequence };

      if (catNum <= 0x02) {
        // Telephone
        for (let j = 0; j < P.TELEPHONE_FIELD_NAMES.length; j++) {
          entry[P.TELEPHONE_FIELD_NAMES[j]] = (rec.fields && rec.fields[j]) || '';
        }
      } else if (catNum >= 0x03 && catNum <= 0x05) {
        // Memo
        entry.Date = rec.month ? `${rec.year}-${String(rec.month).padStart(2, '0')}-${String(rec.day).padStart(2, '0')}` : null;
        const text = (rec.fields && rec.fields[0]) || '';
        const nl = text.indexOf('\n');
        entry.Title = nl >= 0 ? text.substring(0, nl) : text;
        entry.Data = nl >= 0 ? text.substring(nl + 1) : '';
      } else if (catNum >= 0x06 && catNum <= 0x08) {
        // Todo
        entry.Date = rec.month ? `${rec.year}-${String(rec.month).padStart(2, '0')}-${String(rec.day).padStart(2, '0')}` : null;
        entry.Priority = getTodoPriority(rec);
        entry.Todo = (rec.fields && rec.fields[0]) || '';
        entry['Todo Checked'] = getTodoDone(rec);
      } else {
        // Generic
        entry.date = rec.month ? `${rec.year}-${String(rec.month).padStart(2, '0')}-${String(rec.day).padStart(2, '0')}` : null;
        entry.fields = rec.fields || [];
      }

      if (rec.rawPrefix && rec.rawPrefix.length) {
        const arr = rec.rawPrefix instanceof Uint8Array ? rec.rawPrefix : new Uint8Array(rec.rawPrefix);
        entry.raw_prefix = Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
      }

      if ([0x09, 0x0A, 0x0B].includes(catNum)) {
        entry.expense_type = getExpenseType(rec);
        entry.payment = getExpensePayment(rec);
        entry.amount = getExpenseAmount(rec);
        entry.receipt = getExpenseReceipt(rec);
      } else if ([0x0D, 0x0E].includes(catNum)) {
        entry.schedule_type = getScheduleType(rec);
        if (catNum === 0x0E && rec.rawPrefix && rec.rawPrefix.length >= 5) {
          entry.start = `${String(rec.rawPrefix[0]).padStart(2, '0')}:${String(rec.sequence).padStart(2, '0')}`;
          entry.end = `${String(rec.rawPrefix[2]).padStart(2, '0')}:${String(rec.rawPrefix[1]).padStart(2, '0')}`;
          if (rec.rawPrefix[4] !== 0xFF) {
            entry.alarm = `${String(rec.rawPrefix[4]).padStart(2, '0')}:${String(rec.rawPrefix[3]).padStart(2, '0')}`;
          }
        }
      }

      return entry;
    });
    data.categories[catKey] = catRecords;
  }
  return data;
}

function parseDate(s) {
  if (!s) return [0, 0, 0];
  const parts = s.split('-');
  return [parseInt(parts[0]), parseInt(parts[1]), parseInt(parts[2])];
}

export function dictToRecords(data) {
  const grouped = {};
  for (const [catKey, catRecords] of Object.entries(data.categories || {})) {
    const cat = parseInt(catKey, 16);
    grouped[cat] = catRecords.map(entry => {
      const rec = {
        category: cat,
        sequence: entry.sequence || 0,
        day: 0, month: 0, year: 0,
        rawPrefix: new Uint8Array(0),
        fields: [],
      };

      const dateStr = entry.Date || entry.date || '';
      if (dateStr) [rec.year, rec.month, rec.day] = parseDate(dateStr);

      const rawHex = entry.raw_prefix;

      if (cat <= 0x02) {
        rec.fields = P.TELEPHONE_FIELD_NAMES.map(name => entry[name] || '');
      } else if (cat >= 0x03 && cat <= 0x05) {
        const title = entry.Title || '';
        const body = entry.Data || '';
        rec.fields = [body ? title + '\n' + body : title];
        rec.rawPrefix = rawHex ? hexToBytes(rawHex) : new Uint8Array(PREFIX_SIZES[cat] || 0);
      } else if (cat >= 0x06 && cat <= 0x08) {
        rec.fields = [entry.Todo || ''];
        if (rawHex) {
          rec.rawPrefix = hexToBytes(rawHex);
        } else {
          const priority = (entry.Priority || 1) - 1;
          const done = entry['Todo Checked'] ? 0x08 : 0x00;
          rec.rawPrefix = new Uint8Array([priority, done, 0, 0, 0]);
        }
      } else if ([0x09, 0x0A, 0x0B].includes(cat)) {
        rec.fields = entry.fields ? [entry.fields[0] || ''] : [''];
        if (rawHex) {
          rec.rawPrefix = hexToBytes(rawHex);
        } else {
          const payIdx = EXPENSE_PAYMENTS.indexOf(entry.payment || 'Cash');
          const typeIdx = EXPENSE_TYPES.indexOf(entry.expense_type || 'Miscellaneous');
          const receipt = entry.receipt ? 0x00 : 0x01;
          const bcd = encodeBcdAmount(entry.amount || '0.00');
          const prefix = new Uint8Array(12);
          prefix[0] = payIdx >= 0 ? payIdx : 0;
          prefix[1] = typeIdx >= 0 ? typeIdx : 7;
          prefix[2] = receipt;
          prefix.set(bcd, 3);
          rec.rawPrefix = prefix;
        }
      } else {
        rec.fields = entry.fields || [];
        rec.rawPrefix = rawHex ? hexToBytes(rawHex) : new Uint8Array(PREFIX_SIZES[cat] || 0);
        if (cat === 0x0E && entry.start) {
          rec.sequence = parseInt(entry.start.split(':')[1]);
        }
      }

      return rec;
    });
  }
  return grouped;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function exportJSON() {
  const grouped = await loadRecords();
  return JSON.stringify(recordsToDict(grouped), null, 2);
}

export async function importJSON(jsonStr) {
  const data = JSON.parse(jsonStr);
  const grouped = dictToRecords(data);
  await saveRecords(grouped);
  return grouped;
}
