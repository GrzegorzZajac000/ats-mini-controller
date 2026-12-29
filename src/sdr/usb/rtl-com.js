// Copyright 2013 Google Inc., 2018 Sandeep Mistry, 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which added
// queued bulk transfers, a prioritised control lock and transfer statistics.
// One deliberate deviation from the prototype: adjustForSampleRate no longer
// console.group/logs (this app's e2e consoleGuard fails on unexpected console
// output; engine modules stay silent and report through return values and
// RadioError). App extensions found on a real stick (2026-10-14): bulk reads
// in whole 512-byte packets, a halted pipe cleared and retried once, I2C
// reads of at most 16 bytes, and a close() that waits for its transfers.
// From the second real-stick campaign (2026-10-16): a queued stream that
// stalls STALL_LIMIT times in a row fails instead of returning silence.

import { RadioError } from '../errors.js';
import { Block, WRITE_FLAG, BULK_ENDPOINT, INTERFACE_NUMBER, USB_PACKET_SIZE, getOptimalBufferSize, getOptimalQueueDepth } from './constants.js';

// The RTL2832U's I2C master returns at most 16 bytes per read: 32 failed
// on a real stick (1, 8 and 16 worked, and agreed byte for byte).
export const I2C_MAX_READ = 16;

// How long close() waits for bulk transfers still in flight before it
// releases the interface (node-usb refuses to close a device with a
// pending request; Chrome aborts them itself).
const CLOSE_DRAIN_MS = 500;

// Stalls in a row (each one answered by a halt clear and a FIFO reset)
// that the queued path still answers with silence; from the STALL_LIMIT-th
// on, each stall is a UsbTransferError until a transfer comes back whole,
// so the Radio's loop (five errors in a row) ends the stream as lost.
// Measured on the real stick (R820T), 2026-10-16:
// a pipe that stalled on every transfer gave 117 silent blocks of
// 121 in 3 s, no error, a flat spectrum; one stall-and-recover took about
// 25 ms there, so 8 is about 0.2 s of silence before the first error, a
// glitch the recovery fixes ends long before, and the loop's five more
// make the loss show within about 0.35 s.
export const STALL_LIMIT = 8;

// A bulk IN read in whole packets: a length that is not a multiple of the
// 512-byte packet size halts the RTL2832U's endpoint (48000 bytes failed on
// a real stick, and every later read with it until the halt was cleared).
export function alignedBulkLength(length) {
  return Math.max(USB_PACKET_SIZE, Math.ceil(length / USB_PACKET_SIZE) * USB_PACKET_SIZE);
}

export const ControlPriority = Object.freeze({
  IMMEDIATE: 0,
  NORMAL: 1,
  LOW: 2,
});

export class RtlCom {
  constructor(device) {
    this.device = device;
    this.interfaceClaimed = false;

    this.transferQueue = [];
    this.maxQueuedTransfers = 8;
    this.currentBufferSize = 16384;
    this.droppedTransfers = 0;
    // Queued transfers that came back 'stall' since the last whole one (STALL_LIMIT).
    this.stallsInARow = 0;
    this.transferStats = {
      totalTransfers: 0,
      totalBytes: 0,
      startTime: 0,
      transferTimes: [],
    };
    // Async mutex implemented as a chain of promises. Each acquirer appends a
    // fresh link BEFORE awaiting the previous one, so acquisition order is FIFO
    // and every waiter is released exactly once (no clobbered resolver, no
    // permanently-orphaned lock).
    this.controlLock = Promise.resolve();
    this.currentRelease = null;
    // Number of control sequences requested and not yet ended. A counter (not
    // a flag): acquirers FIFO-chain on the lock, so a second acquirer's flag
    // would be wrongly cleared by the first holder's endControlTransfer.
    this.controlDepth = 0;
    // App extension: bumped at the start and the end of every control
    // sequence. Each one abandons, drains or drops bulk transfers (and a
    // retune or rate change flushes the FIFO inside it), so the bytes
    // around it are a gap the app made, not loss; the service's throughput
    // check restarts its window when this moved.
    this.controlEpoch = 0;
    // Bytes a packet-aligned plain read got beyond what its caller asked
    // for, kept for the next read while nothing has touched the stream
    // since (same controlEpoch; a drain or a halt clear drops them).
    this.sampleRemainder = null;
    // Every bulk transfer not yet settled (queued and plain): close()
    // waits for them.
    this.inFlight = new Set();
    this.closing = false;
  }

  // USB descriptor strings, used e.g. to distinguish the RTL-SDR Blog V4
  // (28.8 MHz-clocked R828D) from classic 16 MHz R828D dongles.
  getDeviceStrings() {
    return {
      manufacturerName: this.device.manufacturerName ?? undefined,
      productName: this.device.productName ?? undefined,
    };
  }

  adjustForSampleRate(sampleRate) {
    this.currentBufferSize = getOptimalBufferSize(sampleRate);
    this.maxQueuedTransfers = getOptimalQueueDepth(sampleRate, this.currentBufferSize);

    return {
      bufferSize: this.currentBufferSize,
      queueDepth: this.maxQueuedTransfers,
    };
  }

  getOptimalBufferSize() {
    return this.currentBufferSize;
  }

  async open() {
    try {
      await this.device.open();

      // Full reset-on-connect. A WebUSB close()/reopen does NOT power-cycle
      // the RTL2832U, so a previous session can leave the USB state machine
      // or endpoints wedged. A USB-level reset here aborts any stale
      // in-flight transfers and re-arms the device before we reconfigure,
      // giving init() the cleanest start software can provide. reset() is
      // not supported on every platform (Linux can reject it) and can leave
      // the device briefly re-enumerating, so it is best-effort: on failure
      // we proceed and let init() rewrite the full register set anyway.
      try {
        await this.device.reset();

        // Some platforms drop the open state during reset; re-open so the
        // configuration + claim below operate on a live handle.
        if (!this.device.opened) {
          await this.device.open();
        }
      } catch {
        // Non-fatal — configuration + init() below still run.
      }

      if (this.device.configuration === null) {
        await this.device.selectConfiguration(1);
      }

      await this.device.claimInterface(INTERFACE_NUMBER);
      this.interfaceClaimed = true;
    } catch (e) {
      throw RadioError.usbTransferError('open device', e);
    }
  }

  // Stop the queue, let the transfers still in flight settle (bounded),
  // then release and close. A release or close that fails because a
  // request is still pending is tried once more after another wait; the
  // interface is never left claimed by a close that reports success.
  async close() {
    this.closing = true;
    this.drainTransferQueue();
    let failure = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      await this.settleInFlight(CLOSE_DRAIN_MS);
      failure = null;

      try {
        if (this.interfaceClaimed) {
          await this.device.releaseInterface(INTERFACE_NUMBER);
          this.interfaceClaimed = false;
        }
      } catch (e) {
        failure = e;
      }

      try {
        if (this.device.opened !== false) await this.device.close();
        // Closing the device releases its interfaces too.
        this.interfaceClaimed = false;
        return;
      } catch (e) {
        failure = e;
      }
    }

    throw RadioError.usbTransferError('close device', failure);
  }

  // Wait for the bulk transfers still in flight, at most timeoutMs.
  async settleInFlight(timeoutMs) {
    if (this.inFlight.size === 0) return;
    let timer = null;
    await Promise.race([
      Promise.all([...this.inFlight].map(p => p.catch(() => {}))),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
    clearTimeout(timer);
  }

  // One bulk IN transfer, tracked for close().
  bulkIn(length) {
    const promise = this.device.transferIn(BULK_ENDPOINT, length);
    this.inFlight.add(promise);
    const forget = () => { this.inFlight.delete(promise); };
    promise.then(forget, forget);
    return promise;
  }

  async readCtrlMsg(value, index, length) {
    const result = await this.device.controlTransferIn(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value,
        index,
      },
      Math.max(8, length),
    );

    if (result.status !== 'ok' || !result.data) {
      throw RadioError.usbTransferError(
        `control transfer in value=0x${value.toString(16)} index=0x${index.toString(16)}`,
      );
    }

    return result.data.buffer.slice(0, length);
  }

  async writeCtrlMsg(value, index, buffer) {
    const result = await this.device.controlTransferOut(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value,
        index,
      },
      buffer,
    );

    if (result.status !== 'ok') {
      throw RadioError.usbTransferError(
        `control transfer out value=0x${value.toString(16)} index=0x${index.toString(16)}`,
      );
    }
  }

  async setReg(block, reg, value, length) {
    try {
      await this.writeCtrlMsg(
        reg,
        block | WRITE_FLAG,
        this.numberToBuffer(value, length),
      );
    } catch (e) {
      throw RadioError.usbTransferError(
        `setReg block=0x${block.toString(16)} reg=0x${reg.toString(16)} value=0x${value.toString(16)} length=${length}`,
        e,
      );
    }
  }

  async getReg(block, reg, length) {
    try {
      const buffer = await this.readCtrlMsg(reg, block, length);
      return this.bufferToNumber(buffer);
    } catch (e) {
      throw RadioError.usbTransferError(
        `getReg block=0x${block.toString(16)} reg=0x${reg.toString(16)} length=${length}`,
        e,
      );
    }
  }

  async setRegBuffer(block, reg, buffer) {
    try {
      await this.writeCtrlMsg(reg, block | WRITE_FLAG, buffer);
    } catch (e) {
      throw RadioError.usbTransferError(
        `setRegBuffer block=0x${block.toString(16)} reg=0x${reg.toString(16)}`,
        e,
      );
    }
  }

  async getRegBuffer(block, reg, length) {
    try {
      // await so rejections enter the catch and get wrapped; a returned
      // promise would bypass it entirely.
      return await this.readCtrlMsg(reg, block, length);
    } catch (e) {
      throw RadioError.usbTransferError(
        `getRegBuffer block=0x${block.toString(16)} reg=0x${reg.toString(16)} length=${length}`,
        e,
      );
    }
  }

  async setUsbReg(address, value, length) {
    await this.setReg(Block.USB, address, value, length);
  }

  async getUsbReg(address, length) {
    return this.getReg(Block.USB, address, length);
  }

  async setSysReg(address, value) {
    await this.setReg(Block.SYS, address, value, 1);
  }

  async getSysReg(address) {
    return this.getReg(Block.SYS, address, 1);
  }

  async setDemodReg(page, addr, value, length) {
    await this.setRegBuffer(
      page,
      (addr << 8) | 0x20,
      this.numberToBuffer(value, length, true),
    );
    return this.getReg(0x0a, 0x0120, 1);
  }

  async getDemodReg(page, address, length) {
    return this.getReg(page, (address << 8) | 0x20, length);
  }

  async openI2C() {
    await this.setDemodReg(1, 0x01, 0x18, 1);
  }

  async closeI2C() {
    await this.setDemodReg(1, 0x01, 0x10, 1);
  }

  async getI2CReg(addr, reg) {
    await this.setRegBuffer(Block.I2C, addr, new Uint8Array([reg]).buffer);
    return this.getReg(Block.I2C, addr, 1);
  }

  async setI2CReg(addr, reg, value) {
    await this.setRegBuffer(Block.I2C, addr, new Uint8Array([reg, value]).buffer);
  }

  async getI2CRegBuffer(addr, reg, length) {
    // Refused before any I/O: a longer read fails on the chip, and splitting
    // it here would be wrong for the tuner (its reads always start at
    // register 0, whatever the pointer says). Callers read in chunks.
    if (length > I2C_MAX_READ) {
      throw RadioError.invalidParameter('length', `I2C reads take at most ${I2C_MAX_READ} bytes`);
    }
    await this.setRegBuffer(Block.I2C, addr, new Uint8Array([reg]).buffer);
    const buffer = await this.getRegBuffer(Block.I2C, addr, length);
    return new Uint8Array(buffer);
  }

  async setI2CRegBuffer(addr, reg, data) {
    const buffer = new Uint8Array(1 + data.length);
    buffer[0] = reg;
    buffer.set(data, 1);
    await this.setRegBuffer(Block.I2C, addr, buffer.buffer);
  }

  async setGpioOutput(gpio) {
    const gpioMask = 1 << gpio;
    const gpd = await this.getSysReg(0x3004);
    await this.setSysReg(0x3004, gpd & ~gpioMask);

    const gpoe = await this.getSysReg(0x3003);
    await this.setSysReg(0x3003, gpoe | gpioMask);
  }

  async setGpioBit(gpio, value) {
    const gpioMask = 1 << gpio;
    let gpo = await this.getSysReg(0x3001);
    gpo = value ? (gpo | gpioMask) : (gpo & ~gpioMask);
    await this.setSysReg(0x3001, gpo);
  }

  async getGpioBit(gpio) {
    const gpi = await this.getSysReg(0x3002);
    return (gpi & (1 << gpio)) !== 0;
  }

  // 0x80 decodes to ~0 amplitude after (x-127.5)/128, unlike 0x00 which is a
  // near-full-scale DC step (I=Q=-0.996) that pops through the demodulator.
  silenceBuffer(length) {
    const buffer = new Uint8Array(length);
    buffer.fill(0x80);
    return buffer;
  }

  // The queued path's lengths are the configured buffer sizes, whole
  // packets already (getOptimalBufferSize); one that is not is still
  // requested in whole packets, and the surplus is dropped there
  // (getSamplesQueued trims to the length stored with the transfer).
  enqueueTransfer(length) {
    const promise = this.bulkIn(alignedBulkLength(length));
    // Guard against 'unhandledrejection' if this transfer rejects (e.g. the
    // device is unplugged) before any consumer awaits it. The original promise
    // is still awaited normally, so real errors still reach the consumer.
    promise.catch(() => {});
    this.transferQueue.push({ promise, length, startTime: performance.now() });
  }

  // A plain (unqueued) read of exactly `length` bytes or fewer (one
  // transfer may come back short; the caller tops up). The transfer is
  // requested in whole 512-byte packets; bytes beyond `length` are kept
  // for the next read, so a stream read in odd lengths stays continuous,
  // but only while nothing has touched the stream since: any control
  // sequence (a retune, the FIFO reset of the measurement's steps) moves
  // controlEpoch, and a drain or a halt clear drops them too. A halted
  // pipe ('stall', or a rejected transfer: node-usb's LIBUSB_ERROR_PIPE)
  // is cleared, the FIFO reset, and the read tried once more; a second
  // failure throws.
  async getSamples(length) {
    // Serialize against control sequences, mirroring getSamplesQueued.
    await this.controlLock;

    const kept = this.takeSampleRemainder(length);
    if (kept && kept.length >= length) return kept;

    // The epoch before the read: a control sequence that starts while the
    // transfer is in flight (or the halt recovery inside it) makes both the
    // kept bytes and any surplus stale against what comes after.
    const epoch = this.controlEpoch;
    const want = length - (kept?.length ?? 0);
    const { bytes: data, recovered } = await this.readBulkWithRecovery(want);
    const continuous = !recovered && this.controlEpoch === epoch;
    // Not continuous: the kept bytes go, the fresh ones fill the request.
    if (!continuous) {
      if (data.length >= length || !kept) return data.length > length ? data.subarray(0, length) : data;
      // The read was sized to top up the kept bytes (`want`), which are
      // gone now: read again for the whole `length` (after the control
      // sequence, behind the lock), so the call never returns short.
      this.sampleRemainder = null;
      return this.getSamples(length);
    }
    const take = Math.min(data.length, want);

    if (data.length > want) {
      this.sampleRemainder = { epoch, bytes: data.slice(want) };
    }

    if (!kept) return take === data.length ? data : data.subarray(0, take);
    const out = new Uint8Array(kept.length + take);
    out.set(kept, 0);
    out.set(data.subarray(0, take), kept.length);
    return out;
  }

  // Up to `length` bytes of a still-valid remainder (null when none).
  takeSampleRemainder(length) {
    const rem = this.sampleRemainder;
    this.sampleRemainder = null;
    if (!rem || rem.epoch !== this.controlEpoch || rem.bytes.length === 0) return null;
    if (rem.bytes.length > length) {
      this.sampleRemainder = { epoch: rem.epoch, bytes: rem.bytes.subarray(length) };
      return rem.bytes.subarray(0, length);
    }
    return rem.bytes;
  }

  // Resolves { bytes, recovered }: recovered when the halt was cleared and
  // the FIFO reset before the read that delivered.
  async readBulkWithRecovery(length) {
    const aligned = alignedBulkLength(length);
    let lastError = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      let result = null;

      try {
        result = await this.bulkIn(aligned);
      } catch (e) {
        lastError = e;
      }

      if (result && result.status === 'ok' && result.data) {
        return {
          bytes: new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength),
          recovered: attempt > 0,
        };
      }

      if (result && result.status !== 'stall') {
        lastError = new Error(`status ${result.status}`);
      }

      if (attempt === 0) await this.recoverHaltedPipe();
    }

    throw RadioError.usbTransferError(`bulk transfer in length=0x${aligned.toString(16)}`, lastError);
  }

  // Clear the endpoint halt and reset the EPA FIFO (page USB 0x2148, as
  // RTL2832U.resetBuffer does). Best effort: the stick may be gone.
  async recoverHaltedPipe() {
    await this.clearBulkHalt();

    try {
      await this.setUsbReg(0x2148, 0x0210, 2);
      await this.setUsbReg(0x2148, 0x0000, 2);
    } catch {
    }
  }

  primeTransferQueue(length) {
    if (this.transferStats.startTime === 0) {
      // A stream's first prime: its stall count starts at 0.
      this.transferStats.startTime = performance.now();
      this.stallsInARow = 0;
    }

    while (!this.closing && this.transferQueue.length < this.maxQueuedTransfers) {
      this.enqueueTransfer(length);
    }
  }

  async getSamplesQueued(length) {
    for (;;) {
      await this.controlLock;

      // close() has begun: no new transfers.
      if (this.closing) throw RadioError.deviceClosed();

      this.primeTransferQueue(length);

      const transfer = this.transferQueue.shift();
      let result;

      try {
        result = await transfer.promise;
      } catch (e) {
        // A rejected transfer (node-usb's LIBUSB_ERROR_PIPE on a halted
        // pipe): the halt is cleared and the FIFO reset before the caller
        // sees the failure, so its next read starts on a working pipe.
        this.drainTransferQueue();
        await this.recoverHaltedPipe();
        throw RadioError.usbTransferError(`bulk transfer in length=0x${length.toString(16)}`, e);
      }

      const transferTime = performance.now() - transfer.startTime;
      this.transferStats.transferTimes.push(transferTime);

      if (this.transferStats.transferTimes.length > 100) {
        this.transferStats.transferTimes.shift();
      }

      // A control sequence began while this transfer was in flight: its
      // data may predate a resampler/FIFO reset, so drop it and park on
      // the lock; primeTransferQueue then refills with fresh transfers.
      if (this.controlDepth > 0) {
        continue;
      }

      // Refill only below the cap so a reduced setMaxQueuedTransfers
      // depth actually converges.
      if (!this.closing && this.transferQueue.length < this.maxQueuedTransfers) {
        this.enqueueTransfer(length);
      }

      if (result.status === 'stall') {
        this.drainTransferQueue();
        await this.recoverHaltedPipe();
        this.stallsInARow++;
        if (this.stallsInARow >= STALL_LIMIT) {
          throw RadioError.usbTransferError(`bulk transfer in length=0x${length.toString(16)} (${this.stallsInARow} stalls in a row)`);
        }
        // Return zero-amplitude silence (0x80) rather than 0x00, which
        // would inject a near-full-scale DC block into the demodulator.
        return this.silenceBuffer(transfer.length);
      }

      if (result.status !== 'ok' || !result.data) {
        this.drainTransferQueue();
        throw RadioError.usbTransferError(
          `bulk transfer in length=0x${length.toString(16)}`,
        );
      }

      this.stallsInARow = 0;

      this.transferStats.totalTransfers++;
      this.transferStats.totalBytes += result.data.byteLength;

      // Trimmed to the length THIS transfer was queued for, not the
      // caller's: after a live rate decrease the queue still holds (and
      // refills with) transfers of the old, larger size, and cutting those
      // to the new length dropped valid samples (2.4 → 1.024 MS/s lost
      // about 48 ms per change).
      const bytes = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
      return bytes.length > transfer.length ? bytes.subarray(0, transfer.length) : bytes;
    }
  }

  drainTransferQueue() {
    for (const transfer of this.transferQueue) {
      transfer.promise.catch(() => {});
    }

    this.transferQueue = [];
    this.sampleRemainder = null;
  }

  // A halted bulk endpoint rejects transferIn with NetworkError (it does not
  // always surface as a 'stall' status), so recovery must clear the halt
  // explicitly. Best-effort: the device may already be gone.
  async clearBulkHalt() {
    this.sampleRemainder = null;

    try {
      await this.device.clearHalt('in', BULK_ENDPOINT);
    } catch {
    }
  }

  async beginControlTransfer(priority = ControlPriority.NORMAL) {
    const previous = this.controlLock;
    let release;
    const mine = new Promise(resolve => { release = resolve; });
    this.controlLock = mine;
    this.controlDepth++;
    this.controlEpoch++;

    // Wait for the previous holder to release before we take the lock. Only
    // after this resolves do we own it exclusively, so the release handle can
    // never be clobbered by a concurrent acquirer.
    await previous;

    this.currentRelease = release;

    if (priority === ControlPriority.IMMEDIATE) {
      // Abandon the queued reads AND wait for their in-flight URBs to
      // settle: the caller is about to reprogram the resampler/FIFO, and
      // toggling the EPA FIFO while 64 KB bulk URBs are still pending can
      // halt the endpoint (every later transferIn then rejects with
      // NetworkError). Bounded wait so a wedged pipe cannot stall control.
      const pending = this.transferQueue.map(t => t.promise.catch(() => {}));
      this.transferQueue = [];

      if (pending.length > 0) {
        await Promise.race([
          Promise.all(pending),
          new Promise(resolve => setTimeout(resolve, 250)),
        ]);
      }
    } else if (priority === ControlPriority.NORMAL) {
      while (this.transferQueue.length > 2) {
        const transfer = this.transferQueue.shift();

        if (transfer) {
          try {
            await transfer.promise;
          } catch {
            this.droppedTransfers++;
          }
        }
      }
    }
  }

  endControlTransfer() {
    this.controlDepth = Math.max(0, this.controlDepth - 1);
    this.controlEpoch++;

    const release = this.currentRelease;
    this.currentRelease = null;

    if (release) {
      release();
    }
  }

  getTransferStats() {
    const elapsed = (performance.now() - this.transferStats.startTime) / 1000;
    const avgTime = this.transferStats.transferTimes.length > 0
      ? this.transferStats.transferTimes.reduce((a, b) => a + b, 0) / this.transferStats.transferTimes.length
      : 0;

    return {
      totalTransfers: this.transferStats.totalTransfers,
      totalBytes: this.transferStats.totalBytes,
      bytesPerSecond: elapsed > 0 ? this.transferStats.totalBytes / elapsed : 0,
      avgTransferTimeMs: avgTime,
      queueDepth: this.transferQueue.length,
      transfersPerSecond: elapsed > 0 ? this.transferStats.totalTransfers / elapsed : 0,
      controlEpoch: this.controlEpoch,
    };
  }

  getDetailedTransferStats() {
    const stats = this.getTransferStats();
    const times = this.transferStats.transferTimes;

    let jitter = 0;

    if (times.length > 1) {
      const variance = times.reduce((sum, t) => sum + Math.pow(t - stats.avgTransferTimeMs, 2), 0) / times.length;
      jitter = Math.sqrt(variance);
    }

    const totalAttempts = stats.totalTransfers + this.droppedTransfers;
    const successRate = totalAttempts > 0 ? stats.totalTransfers / totalAttempts : 1;

    const recommendedDepth = Math.min(16, Math.max(4, Math.ceil(8 * (1 + jitter / Math.max(1, stats.avgTransferTimeMs)))));

    return {
      ...stats,
      jitterMs: jitter,
      droppedTransfers: this.droppedTransfers,
      successRate,
      currentBufferSize: this.currentBufferSize,
      recommendedQueueDepth: recommendedDepth,
    };
  }

  resetTransferStats() {
    // The USB test's next rate (and any fresh count) starts with no stalls behind it.
    this.stallsInARow = 0;
    this.transferStats = {
      totalTransfers: 0,
      totalBytes: 0,
      startTime: performance.now(),
      transferTimes: [],
    };
  }

  setMaxQueuedTransfers(count) {
    this.maxQueuedTransfers = Math.max(1, Math.min(16, count));
  }

  getMaxQueuedTransfers() {
    return this.maxQueuedTransfers;
  }

  numberToBuffer(value, length, bigEndian) {
    const buffer = new ArrayBuffer(length);
    const dv = new DataView(buffer);

    if (length === 1) {
      dv.setUint8(0, value);
    } else if (length === 2) {
      dv.setUint16(0, value, !bigEndian);
    } else if (length === 4) {
      dv.setUint32(0, value, !bigEndian);
    } else {
      throw RadioError.usbTransferError(`Cannot write ${length}-byte number`);
    }

    return buffer;
  }

  bufferToNumber(buffer) {
    const len = buffer.byteLength;
    const dv = new DataView(buffer);

    if (len === 0) {
      return 0;
    } else if (len === 1) {
      return dv.getUint8(0);
    } else if (len === 2) {
      return dv.getUint16(0, true);
    } else if (len === 4) {
      return dv.getUint32(0, true);
    }

    throw RadioError.usbTransferError(`Cannot parse ${len}-byte number`);
  }
}
