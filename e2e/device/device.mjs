import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, test as base } from '../support/test.mjs';

// The device suite: the real app against a REAL ATS Mini on a serial port.
//
//   E2E_DEVICE=/dev/cu.usbmodem21101 yarn e2e:device
//
// Chromium's port chooser cannot be driven by a test, so the page gets a
// stand-in navigator.serial whose bytes travel through serial_bridge.py to
// the actual port. Everything above that (ConnectionService, the transports,
// WireDecoder, the UI) is the production code. The fake-radio fixture is
// replaced; the network and console guards still apply.

const BRIDGE = fileURLToPath(new URL('./serial_bridge.py', import.meta.url));

// Runs in the page (serialised with Function#toString): one port whose
// readable is fed by window.__deviceRx(hex) and whose writes go to the
// exposed window.__deviceTx(hex).
function installBridgePort(usbIds) {
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  class BridgePort extends EventTarget {
    constructor() {
      super();
      this._open = false;
      this._readable = null;
      this._writable = null;
      this._controller = null;
    }
    getInfo() { return { ...usbIds }; }
    async open(options) {
      if (this._open) throw new DOMException('The port is already open.', 'InvalidStateError');
      if (!options || !options.baudRate) throw new TypeError('baudRate is required');
      this._open = true;
    }
    get readable() {
      if (!this._open) return null;
      if (!this._readable) {
        this._readable = new ReadableStream({
          type: 'bytes',
          start: controller => { this._controller = controller; },
          cancel: () => { this._controller = null; this._readable = null; },
        });
      }
      return this._readable;
    }
    get writable() {
      if (!this._open) return null;
      if (!this._writable) {
        this._writable = new WritableStream({
          write: chunk => window.__deviceTx(hex(chunk)),
          abort: () => { this._writable = null; },
        });
      }
      return this._writable;
    }
    async close() {
      if (!this._open) throw new DOMException('The port is already closed.', 'InvalidStateError');
      this._open = false;
      this._readable = null;
      this._writable = null;
      this._controller = null;
    }
  }
  const port = new BridgePort();
  window.__deviceRx = h => {
    if (!port._controller) return;
    const bytes = new Uint8Array(h.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    port._controller.enqueue(bytes);
  };
  const serial = new EventTarget();
  serial.requestPort = async () => port;
  serial.getPorts = async () => [port];
  Object.defineProperty(navigator, 'serial', { value: serial, configurable: true });
}

export const test = base.extend({
  // One open port per worker (the suite runs one worker): opening and
  // closing it per test would toggle the line signals for nothing.
  bridge: [async ({}, provide) => {
    const device = process.env.E2E_DEVICE;
    if (!device) throw new Error('E2E_DEVICE is not set (e.g. /dev/cu.usbmodem21101)');
    const child = spawn('python3', [BRIDGE, device], { stdio: ['pipe', 'pipe', 'inherit'] });
    const listeners = new Set();
    const problems = [];
    let received = '';
    let sent = '';
    const ready = new Promise((resolve, reject) => {
      child.once('exit', code => reject(new Error(`serial bridge exited (${code}) before the port opened`)));
      createInterface({ input: child.stdout }).on('line', line => {
        if (line === 'ready') resolve();
        else if (line.startsWith('r ')) {
          const h = line.slice(2);
          received += Buffer.from(h, 'hex').toString('latin1');
          for (const listener of listeners) listener(h);
        } else if (line.startsWith('e ')) problems.push(line.slice(2));
      });
    });
    await ready;
    await provide({
      write: h => {
        sent += Buffer.from(h, 'hex').toString('latin1');
        child.stdin.write(`w ${h}\n`);
      },
      sent: () => sent,
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      received: () => received,
      problems,
    });
    child.stdin.end('q\n');
    // Never wait on the port: if the radio stopped reading, close() is the
    // bridge's problem, not the test run's.
    setTimeout(() => child.kill('SIGKILL'), 2000).unref();
  }, { scope: 'worker' }],

  radio: [async ({ page, bridge }, provide) => {
    let queue = Promise.resolve();
    const unsubscribe = bridge.subscribe(h => {
      queue = queue.then(() => page.evaluate(x => window.__deviceRx?.(x), h)).catch(() => {});
    });
    await page.exposeFunction('__deviceTx', h => { bridge.write(h); });
    await page.addInitScript(installBridgePort, { usbVendorId: 0x303a, usbProductId: 0x1001 });
    await provide({
      /** Everything the radio sent since the port opened, as text. */
      received: bridge.received,
      /** Everything the app wrote to the radio, as text. */
      sent: bridge.sent,
      problems: bridge.problems,
    });
    unsubscribe();
    await queue;
  }, { auto: true }],
});

export { expect };
