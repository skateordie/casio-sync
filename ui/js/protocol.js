/**
 * Casio SF-7100SY PCSync protocol constants, framing, and checksum.
 *
 * Frame structure: [BD] EA 12 <cmd> [payload...] <checksum>
 * Checksum = sum of all bytes after EA (from 0x12 onwards) mod 256
 */

// Frame markers
export const SYNC = 0xBD;
export const HEADER_EA = 0xEA;
export const HEADER_MODEL = 0x12;

// Command bytes (after EA 12)
export const CMD_IDENTIFY = 0x01;
export const CMD_SYNC_START = 0x02;
export const CMD_DISCONNECT = 0x03;
export const CMD_FULL_SYNC = 0x05;
export const CMD_READY = 0x08;
export const CMD_QUERY_CATEGORY = 0x0A;
export const CMD_CATEGORY_STATUS = 0x0C;
export const CMD_READY_FOR_NEXT = 0x0E;
export const CMD_RECORD_DATA = 0x0F;
export const CMD_READY_TO_RECV = 0x10;
export const CMD_NEXT_RECORD = 0x11;
export const CMD_SELECT_CATEGORY = 0x12;

// Record format
export const FIELD_SEPARATOR = 0x0A;
export const RECORD_END = 0xFF;

// Telephone field indices
export const FIELD_NAME = 0;
export const FIELD_PHONE1 = 1;
export const FIELD_PHONE2 = 2;
export const FIELD_PHONE3 = 3;
export const FIELD_COMPANY = 4;
export const FIELD_ADDRESS = 5;
export const FIELD_EMAIL = 6;
export const FIELD_NOTE = 7;
export const TELEPHONE_FIELD_COUNT = 8;
export const TELEPHONE_FIELD_NAMES = [
  'Name', 'Phone1', 'Phone2', 'Phone3',
  'Company', 'Address', 'E-Mail', 'Note/Title',
];

// Identification
export const IDENT_LEN = 172;
export const MAX_CATEGORIES = 16;

// Payload sizes by command (bytes after cmd, including checksum)
export const PAYLOAD_SIZES = {
  [CMD_IDENTIFY]: 169,
  [CMD_READY]: 1,
  [CMD_SYNC_START]: 1,
  [CMD_DISCONNECT]: 1,
  [CMD_FULL_SYNC]: 1,
  [CMD_QUERY_CATEGORY]: 1,
  [CMD_READY_FOR_NEXT]: 1,
  [CMD_READY_TO_RECV]: 1,
  [CMD_NEXT_RECORD]: 1,
  [CMD_CATEGORY_STATUS]: 3,
  [CMD_SELECT_CATEGORY]: 4,
  // CMD_RECORD_DATA: variable (read until FF + checksum)
};

export const CMD_NAMES = {
  [CMD_IDENTIFY]: 'Identify',
  [CMD_SYNC_START]: 'SyncStart',
  [CMD_DISCONNECT]: 'Disconnect',
  [CMD_FULL_SYNC]: 'FullSync',
  [CMD_READY]: 'Ready',
  [CMD_QUERY_CATEGORY]: 'QueryCategory',
  [CMD_CATEGORY_STATUS]: 'CategoryStatus',
  [CMD_READY_FOR_NEXT]: 'ReadyForNext',
  [CMD_RECORD_DATA]: 'RecordData',
  [CMD_READY_TO_RECV]: 'ReadyToReceive',
  [CMD_NEXT_RECORD]: 'NextRecord',
  [CMD_SELECT_CATEGORY]: 'SelectCategory',
};

export function cmdName(cmd) {
  return CMD_NAMES[cmd] || `Unknown(0x${cmd.toString(16).padStart(2, '0').toUpperCase()})`;
}

export function checksum(data) {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  return sum & 0xFF;
}

export function verifyChecksum(data) {
  if (data.length < 2) return false;
  return checksum(data.subarray(0, data.length - 1)) === data[data.length - 1];
}

export function appendChecksum(data) {
  const result = new Uint8Array(data.length + 1);
  result.set(data);
  result[data.length] = checksum(data);
  return result;
}
