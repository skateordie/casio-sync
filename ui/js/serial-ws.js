/**
 * WebSocket serial bridge — replaces Web Serial API.
 *
 * Connects to serve.py which uses pyftdi for actual serial I/O.
 * Same interface as serial.js so session.js works unchanged.
 */

const TX_DELAY_MS = 50;

export class SerialPort {
  constructor() {
    this.ws = null;
    this.timeout = 10000; // ms
    this._connected = false;
    this._pending = null; // resolve/reject for current request
    this._readQueue = []; // buffered bytes from read responses
    this._readWaiters = []; // pending readByte resolvers
  }

  get connected() {
    return this._connected;
  }

  get buffered() {
    return this._readQueue.length;
  }

  async requestPort() {
    // Connect WebSocket to serve.py
    // WebSocket runs on HTTP port + 1
    const httpPort = parseInt(location.port) || 8000;
    const wsUrl = `ws://${location.hostname}:${httpPort + 1}`;
    this.ws = new WebSocket(wsUrl);

    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error('WebSocket connection failed'));
    });

    this.ws.onmessage = (e) => this._onMessage(e);
    this.ws.onclose = () => {
      this._connected = false;
      console.log('[ws-serial] WebSocket closed');
    };

    console.log('[ws-serial] WebSocket connected');
  }

  async open(options = {}) {
    const resp = await this._send({
      cmd: 'open',
      serial: options.serial || null,
      baud: options.baudRate || 9600,
      timeout: 30,
    });
    if (!resp.ok) throw new Error(resp.error || 'Failed to open port');
    this._connected = true;
    console.log('[ws-serial] Port opened via pyftdi');
  }

  async readByte() {
    // If we have buffered bytes, return immediately
    if (this._readQueue.length > 0) {
      return this._readQueue.shift();
    }

    // Request one byte from the bridge
    const resp = await this._send({
      cmd: 'read',
      size: 1,
      timeout: this.timeout / 1000,
    });

    if (!resp.ok) throw new Error(resp.error || 'Read failed');
    return resp.data[0];
  }

  async readExactly(n) {
    const result = new Uint8Array(n);
    // Request all bytes at once from the bridge
    const resp = await this._send({
      cmd: 'read',
      size: n,
      timeout: this.timeout / 1000,
    });

    if (!resp.ok) throw new Error(resp.error || 'Read failed');
    for (let i = 0; i < n; i++) {
      result[i] = resp.data[i];
    }
    return result;
  }

  async writeImmediate(data) {
    if (!this._connected) throw new Error('Port not open');
    const buf = data instanceof Uint8Array ? Array.from(data) : Array.from(data);
    if (buf.length === 0) return;
    const resp = await this._send({ cmd: 'write', data: buf });
    if (!resp.ok) throw new Error(resp.error || 'Write failed');
  }

  async write(data) {
    if (!this._connected) throw new Error('Port not open');
    // The pyftdi write() already includes the 50ms delay,
    // so we don't need to add it here.
    const buf = data instanceof Uint8Array ? Array.from(data) : Array.from(data);
    if (buf.length === 0) return;
    const resp = await this._send({ cmd: 'write', data: buf });
    if (!resp.ok) throw new Error(resp.error || 'Write failed');
  }

  async close() {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        await this._send({ cmd: 'close' });
        this.ws.close();
      }
    } catch (e) {
      console.error('[ws-serial] Close error:', e);
    }
    this._connected = false;
    this.ws = null;
  }

  // -- Internal --

  _send(msg) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('WebSocket not connected'));
        return;
      }
      this._pending = { resolve, reject };
      this.ws.send(JSON.stringify(msg));
    });
  }

  _onMessage(e) {
    try {
      const resp = JSON.parse(e.data);
      if (this._pending) {
        const { resolve } = this._pending;
        this._pending = null;
        resolve(resp);
      }
    } catch (err) {
      console.error('[ws-serial] Parse error:', err);
    }
  }
}
