// What a real RTL2832U taught the USB layer (2026-10-14, 0bda:2838 with an
// R820T): bulk IN reads must be whole 512-byte packets (48,000 bytes halted
// the endpoint, and every read after it failed with LIBUSB_ERROR_PIPE until
// the halt was cleared and the FIFO reset), the I2C master returns at most
// 16 bytes a read, and node-usb will not close a device with a transfer
// still pending. A fake device holds the stick to those rules.
import { describe, expect, it } from 'vitest';
import { RadioErrorType } from '@/sdr/errors.js';
import { RtlCom, STALL_LIMIT, alignedBulkLength } from '@/sdr/usb/rtl-com.js';

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

// Bytes are a running counter, so continuity across reads is checkable.
function fakeStick({ failFirst = 0, delayMs = 0 } = {}) {
  const log = [];
  let counter = 0;
  let halted = false;
  let failures = failFirst;
  const pending = new Set();
  const device = {
    log,
    opened: true,
    async transferIn(endpoint, length) {
      log.push(['in', length]);
      const p = (async () => {
        if (delayMs) await tick(delayMs);
        if (length % 512 !== 0) {
          halted = true;
          throw new Error('LIBUSB_ERROR_PIPE');
        }
        if (halted) throw new Error('LIBUSB_ERROR_PIPE');
        if (failures > 0) {
          failures -= 1;
          halted = true;
          throw new Error('LIBUSB_ERROR_PIPE');
        }
        const data = new Uint8Array(length);
        for (let i = 0; i < length; i++) data[i] = (counter++) & 0xff;
        return { status: 'ok', data: new DataView(data.buffer) };
      })();
      pending.add(p);
      p.then(() => pending.delete(p), () => pending.delete(p));
      return p;
    },
    async clearHalt() { log.push(['clearHalt']); halted = halted && true; },
    async controlTransferOut(setup) {
      // A FIFO reset (USB block 0x2148) clears the halted state with the halt.
      if (setup.value === 0x2148) {
        log.push(['fifo']);
        halted = false;
      }
      return { status: 'ok' };
    },
    async releaseInterface() { log.push(['release']); },
    async close() {
      if (pending.size > 0) throw new Error("Can't close device with a pending request");
      log.push(['close']);
      device.opened = false;
    },
    pending,
  };
  return device;
}

describe('RtlCom bulk reads in whole packets', () => {
  it('rounds lengths up to 512 bytes', () => {
    expect(alignedBulkLength(48_000)).toBe(48_128);
    expect(alignedBulkLength(49_152)).toBe(49_152);
    expect(alignedBulkLength(1000)).toBe(1024);
    expect(alignedBulkLength(1)).toBe(512);
  });

  it('asks for whole packets, returns exactly what was asked and keeps the rest for the next read', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    const a = await com.getSamples(48_000);
    expect(a).toHaveLength(48_000);
    const b = await com.getSamples(1000);
    expect(b).toHaveLength(1000);
    // Continuous: the 128 kept bytes come first.
    expect(b[0]).toBe((a[47_999] + 1) & 0xff);
    for (let i = 1; i < b.length; i++) expect(b[i]).toBe((b[i - 1] + 1) & 0xff);
    expect(device.log.filter(([k]) => k === 'in').every(([, len]) => len % 512 === 0)).toBe(true);
  });

  it('drops the kept bytes once a control sequence or a drain touched the stream', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    const a = await com.getSamples(1000);
    await com.beginControlTransfer();
    com.endControlTransfer();
    const b = await com.getSamples(24);
    // 24 bytes left over from the 1024-byte read were not used.
    expect(b[0]).toBe((a[999] + 25) & 0xff);
    await com.getSamples(1000);
    com.drainTransferQueue();
    expect(com.sampleRemainder).toBe(null);
  });

  it('trims a queued read of an odd length to that length', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    com.maxQueuedTransfers = 2;
    const bytes = await com.getSamplesQueued(1000);
    expect(bytes).toHaveLength(1000);
    expect(device.log.filter(([k]) => k === 'in').every(([, len]) => len === 1024)).toBe(true);
    com.drainTransferQueue();
  });
});

describe('RtlCom on a halted pipe', () => {
  it('clears the halt, resets the FIFO and reads again once', async () => {
    const device = fakeStick({ failFirst: 1 });
    const com = new RtlCom(device);
    const bytes = await com.getSamples(16_384);
    expect(bytes).toHaveLength(16_384);
    const kinds = device.log.map(([k]) => k);
    expect(kinds.slice(0, 5)).toEqual(['in', 'clearHalt', 'fifo', 'fifo', 'in']);
  });

  it('fails after the retry fails too', async () => {
    const device = fakeStick({ failFirst: 2 });
    const com = new RtlCom(device);
    await expect(com.getSamples(16_384)).rejects.toMatchObject({ type: RadioErrorType.UsbTransferError });
    // The next read starts on a cleared pipe.
    await expect(com.getSamples(16_384)).resolves.toHaveLength(16_384);
  });

  it('clears a halt behind a rejected queued transfer before reporting it', async () => {
    const device = fakeStick({ failFirst: 1 });
    const com = new RtlCom(device);
    com.maxQueuedTransfers = 1;
    await expect(com.getSamplesQueued(16_384)).rejects.toMatchObject({ type: RadioErrorType.UsbTransferError });
    expect(device.log.map(([k]) => k)).toContain('clearHalt');
    await expect(com.getSamplesQueued(16_384)).resolves.toHaveLength(16_384);
    com.drainTransferQueue();
  });
});

describe('RtlCom I2C reads', () => {
  it('refuses a read longer than 16 bytes before any transfer', async () => {
    const calls = [];
    const com = new RtlCom({
      controlTransferOut: async () => { calls.push('out'); return { status: 'ok' }; },
      controlTransferIn: async () => { calls.push('in'); return { status: 'ok', data: new DataView(new ArrayBuffer(32)) }; },
    });
    await expect(com.getI2CRegBuffer(0xa0, 0, 32)).rejects.toMatchObject({ type: RadioErrorType.InvalidParameter });
    expect(calls).toEqual([]);
    await expect(com.getI2CRegBuffer(0xa0, 0, 16)).resolves.toHaveLength(16);
  });
});

describe('RtlCom.close with transfers in flight', () => {
  it('waits for them, then releases and closes', async () => {
    const device = fakeStick({ delayMs: 30 });
    const com = new RtlCom(device);
    com.interfaceClaimed = true;
    com.maxQueuedTransfers = 4;
    com.primeTransferQueue(16_384);
    expect(device.pending.size).toBe(4);
    // As the harness does: forget the queue, then close at once.
    com.drainTransferQueue();
    await com.close();
    expect(device.log.map(([k]) => k).slice(-2)).toEqual(['release', 'close']);
    expect(com.interfaceClaimed).toBe(false);
    // No new transfer starts once closing.
    await expect(com.getSamplesQueued(16_384)).rejects.toMatchObject({ type: RadioErrorType.DeviceClosed });
  });

  it('reports a device that will not close, with the interface released', async () => {
    const device = fakeStick();
    device.transferIn = () => {
      const p = new Promise(() => {});
      device.pending.add(p);
      return p;
    };
    const com = new RtlCom(device);
    com.interfaceClaimed = true;
    com.primeTransferQueue(16_384);
    await expect(com.close()).rejects.toMatchObject({ type: RadioErrorType.UsbTransferError });
    expect(com.interfaceClaimed).toBe(false);
  }, 5000);
});

describe('RtlCom: queued blocks and transfer lengths', () => {
  it('returns a queued block whole at the length it was queued for, after a live rate decrease', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    com.maxQueuedTransfers = 4;
    // Streaming at the old rate's size…
    com.primeTransferQueue(65_536);
    // …then the first read at the new, smaller size gets an old block.
    const block = await com.getSamplesQueued(32_768);
    expect(block).toHaveLength(65_536);
    for (let i = 1; i < block.length; i++) expect(block[i]).toBe((block[i - 1] + 1) & 0xff);
    com.drainTransferQueue();
  });

  it('drops the kept bytes and the surplus when the stream was touched during the read', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    await com.getSamples(1000); // 24 bytes kept
    expect(com.sampleRemainder?.bytes.length).toBe(24);
    // A control sequence starts while the next transfer is in flight.
    const original = device.transferIn.bind(device);
    device.transferIn = async (endpoint, length) => {
      const p = original(endpoint, length);
      await com.beginControlTransfer();
      com.endControlTransfer();
      return p;
    };
    const next = await com.getSamples(1000);
    // Only fresh bytes: 1000 of the new 1024-byte read, nothing kept from
    // before (those 24 stale bytes would have come first).
    expect(next).toHaveLength(1000);
    expect(next[0]).toBe(1024 & 0xff);
    expect(com.sampleRemainder).toBe(null);
  });

  it('never returns short when the stream was touched during a read that topped up kept bytes', async () => {
    const device = fakeStick();
    const com = new RtlCom(device);
    await com.getSamples(10); // one 512-byte read, 502 bytes kept
    expect(com.sampleRemainder?.bytes.length).toBe(502);
    const original = device.transferIn.bind(device);
    let touched = false;
    device.transferIn = async (endpoint, length) => {
      const p = original(endpoint, length);
      if (!touched) {
        touched = true;
        await com.beginControlTransfer();
        com.endControlTransfer();
      }
      return p;
    };
    // 502 kept + a 98-byte top-up (one 512-byte read) during which a control
    // sequence ran: the kept bytes go, and so must not the request's length.
    const next = await com.getSamples(600);
    expect(next).toHaveLength(600);
    // All fresh and continuous: the read after the touched one (the
    // counter is at 1024 by then).
    expect(next[0]).toBe(1024 & 0xff);
    for (let i = 1; i < next.length; i++) expect(next[i]).toBe((next[i - 1] + 1) & 0xff);
  });

  it('keeps no surplus from a read that needed the halt recovery', async () => {
    const device = fakeStick({ failFirst: 1 });
    const com = new RtlCom(device);
    const bytes = await com.getSamples(1000);
    expect(bytes).toHaveLength(1000);
    expect(com.sampleRemainder).toBe(null);
  });
});

// Seen on the real stick: getSamplesQueued answered every stall with a silence
// buffer, so a pipe that stalled on every transfer became a silent stream
// that never failed (117 of 121 blocks silent in 3 s, no radio error). A few
// stalls in a row are a glitch the halt recovery fixes; STALL_LIMIT in a
// row are a dead pipe, and from then on every stall is a UsbTransferError
// until a transfer comes back whole.
describe('RtlCom: a pipe that keeps stalling fails', () => {
  function stallingStick() {
    let counter = 0;
    const device = {
      opened: true,
      stalling: true,
      async transferIn(endpoint, length) {
        await tick();
        if (device.stalling) return { status: 'stall' };
        const data = new Uint8Array(length);
        for (let i = 0; i < length; i++) data[i] = (counter++) & 0xff;
        return { status: 'ok', data: new DataView(data.buffer) };
      },
      async clearHalt() {},
      async controlTransferOut() { return { status: 'ok' }; },
      async releaseInterface() {},
      async close() { device.opened = false; },
    };
    return device;
  }
  const isSilence = block => block.every(b => b === 0x80);

  it('should answer fewer than STALL_LIMIT stalls in a row with silence, then throw on every stall', async () => {
    expect(STALL_LIMIT).toBe(8);
    const com = new RtlCom(stallingStick());
    com.maxQueuedTransfers = 2;
    for (let k = 1; k < STALL_LIMIT; k++) expect(isSilence(await com.getSamplesQueued(4096)), String(k)).toBe(true);
    for (let k = 0; k < 3; k++) {
      const error = await com.getSamplesQueued(4096).then(() => null, e => e);
      expect(error?.type, String(k)).toBe(RadioErrorType.UsbTransferError);
    }
    com.drainTransferQueue();
  });

  it('should start counting again after a transfer comes back whole', async () => {
    const device = stallingStick();
    const com = new RtlCom(device);
    com.maxQueuedTransfers = 1;
    for (let k = 1; k < STALL_LIMIT; k++) expect(isSilence(await com.getSamplesQueued(4096))).toBe(true);
    device.stalling = false;
    expect(isSilence(await com.getSamplesQueued(4096))).toBe(false);
    // Without the reset the first of these would be the STALL_LIMIT-th and throw.
    device.stalling = true;
    for (let k = 1; k < STALL_LIMIT; k++) expect(isSilence(await com.getSamplesQueued(4096)), String(k)).toBe(true);
    com.drainTransferQueue();
  });

  // A new stream (the first prime) or the USB test's next
  // rate (resetTransferStats) starts the count at 0.
  it('should start counting again on resetTransferStats() and on a stream\'s first prime', async () => {
    const com = new RtlCom(stallingStick());
    com.maxQueuedTransfers = 1;
    for (let k = 1; k < STALL_LIMIT; k++) await com.getSamplesQueued(4096);
    com.drainTransferQueue();
    com.resetTransferStats();
    for (let k = 1; k < STALL_LIMIT; k++) expect(isSilence(await com.getSamplesQueued(4096)), `after reset ${k}`).toBe(true);
    com.drainTransferQueue();
    // A stream that starts again (the stats' clock back at 0, as a fresh com has it).
    com.transferStats.startTime = 0;
    for (let k = 1; k < STALL_LIMIT; k++) expect(isSilence(await com.getSamplesQueued(4096)), `new stream ${k}`).toBe(true);
    com.drainTransferQueue();
  });
});
