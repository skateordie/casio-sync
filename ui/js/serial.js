/**
 * Web Serial API wrapper for Casio PCSync communication.
 *
 * Provides buffered byte-level read/write with timeout support
 * and the required 50ms TX settling delay.
 */

const TX_DELAY_MS = 50;

export class SerialPort {
  constructor() {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.buffer = new Uint8Array(8192);
    this.bufHead = 0; // next write position
    this.bufTail = 0; // next read position
    this.timeout = 10000; // ms
    this._reading = false;
    this._dataAvailable = null; // resolve function for waiters
  }

  get connected() {
    return this.port !== null && this.reader !== null;
  }

  get buffered() {
    return this.bufHead - this.bufTail;
  }

  async requestPort() {
    this.port = await navigator.serial.requestPort();
  }

  async open(options = {}) {
    if (!this.port) throw new Error('No port selected');
    await this.port.open({
      baudRate: options.baudRate || 9600,
      dataBits: options.dataBits || 8,
      stopBits: options.stopBits || 2,
      parity: options.parity || 'none',
      flowControl: 'none',
      bufferSize: 4096,
    });
    this.writer = this.port.writable.getWriter();
    this.bufHead = 0;
    this.bufTail = 0;
    this._startReading();
  }

  _startReading() {
    this.reader = this.port.readable.getReader();
    this._reading = true;
    this._readLoop();
  }

  async _readLoop() {
    try {
      while (this._reading) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length > 0) {
          for (let i = 0; i < value.length; i++) {
            this.buffer[this.bufHead & 0x1FFF] = value[i];
            this.bufHead++;
          }
          if (this._dataAvailable) {
            const resolve = this._dataAvailable;
            this._dataAvailable = null;
            resolve();
          }
        }
        this.reader.releaseLock();
        this.reader = this.port.readable.getReader();
      }
    } catch (e) {
      if (this._reading) console.error('[serial] Read error:', e);
    }
    console.log('[serial] Read loop exited');
  }

  async _waitForData() {
    if (this.buffered > 0) return;
    return new Promise(resolve => {
      this._dataAvailable = resolve;
    });
  }

  async readByte() {
    const deadline = Date.now() + this.timeout;
    while (this.buffered === 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this._dataAvailable = null;
        throw new Error('Timeout reading byte');
      }
      // Wait for data with timeout
      let timer;
      try {
        await Promise.race([
          this._waitForData(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Timeout reading byte')), remaining);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    const b = this.buffer[this.bufTail & 0x1FFF];
    this.bufTail++;
    return b;
  }

  async readExactly(n) {
    const result = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      result[i] = await this.readByte();
    }
    return result;
  }

  async writeImmediate(data) {
    if (!this.writer) throw new Error('Port not open');
    const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    await this.writer.write(buf);
  }

  async write(data) {
    if (!this.writer) throw new Error('Port not open');
    await new Promise(r => setTimeout(r, TX_DELAY_MS));
    const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    await this.writer.write(buf);
  }

  async close() {
    this._reading = false;
    if (this._dataAvailable) {
      this._dataAvailable();
      this._dataAvailable = null;
    }
    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
        this.reader = null;
      }
      if (this.writer) {
        await this.writer.close();
        this.writer = null;
      }
      if (this.port) {
        await this.port.close();
        this.port = null;
      }
    } catch (e) {
      console.error('Close error:', e);
    }
    this.bufHead = 0;
    this.bufTail = 0;
  }
}
