// The demo's transport: the shape of UsbSerialTransport and BleTransport, with
// the simulated radio at the other end instead of a port. Loaded on demand
// (startDemo.js), so nobody who does not press "Try it" downloads it.
import commandQueue from '../class/CommandQueue.js';
import eventBus from '../class/EventBus.js';
import config from '../const/config.js';
import { t } from '../i18n/t.js';
import WireDecoder from '../services/transports/WireDecoder.js';
import { createDemoRadio } from './demoRadio.js';
import { drawDemoScreen } from './drawDemoScreen.js';

const encoder = new TextEncoder();

export default class DemoTransport {
  constructor(radioOptions = {}) {
    this.wireDecoder = new WireDecoder(config.serial.screenshotTimeout);
    this.screenshotMode = false;
    this.connected = false;
    this.baudRate = null;
    this.profile = null;
    this._rawTap = null;
    this._text = new TextDecoder();
    // A new radio per demo: nothing changed in one outlives it.
    this.radio = createDemoRadio({ drawScreen: drawDemoScreen, ...radioOptions, send: bytes => this._receive(bytes) });
    this._writer = { write: async bytes => this._write(bytes) };
  }

  get writer() { return this.connected ? this._writer : null; }

  // No key: nothing about a simulated radio is remembered.
  getDeviceKey() { return null; }

  setRawTap(fn) { this._rawTap = fn; }

  setProfile(profile) {
    this.profile = profile;
    this.wireDecoder.setProfile(profile);
  }

  setDetector(detector, options) { this.wireDecoder.setDetector(detector, options); }

  async connect() {
    this.connected = true;
    eventBus.emit('connectionChange', true);
    this.radio.start();
    return true;
  }

  async disconnect() {
    this.radio.stop();
    this.wireDecoder.reset();
    this.connected = false;
    this.screenshotMode = false;
    commandQueue.clear();
    eventBus.emit('connectionChange', false);
  }

  _receive(bytes) {
    this._rawTap?.(bytes.slice());
    if (this.screenshotMode === 'binary') this.wireDecoder.ingestBytes(bytes);
    else this.wireDecoder.ingest(this._text.decode(bytes, { stream: true }), this.screenshotMode);
  }

  // The radio answers on a later task, as a wire would: a reply inside the
  // write would reach listeners before the caller has finished sending.
  _write(bytes) {
    if (!this.connected) throw new Error(t('connection.cannotWrite'));
    const copy = bytes.slice();
    setTimeout(() => { if (this.connected) this.radio.receive(copy); }, 0);
  }

  async sendCommand(commandName) {
    const payload = this.profile.buildCommand(commandName);
    if (payload === null) {
      eventBus.emit('addLog', { message: t('connection.unknownCommand', { commandName }) });
      return undefined;
    }
    if (!this.connected) {
      eventBus.emit('addLog', { message: t('connection.cannotSendCommand') });
      return undefined;
    }
    await commandQueue.enqueue(async () => {
      if (!this.connected) return;
      this._write(encoder.encode(payload));
      eventBus.emit('addLog', { message: t('connection.commandSent', { commandName }) });
    });
    return true;
  }

  async writeRaw(char) {
    this._write(encoder.encode(char));
  }
}
