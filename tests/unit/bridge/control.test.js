// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createLease } from '@/bridge/lease';
import { createTokenBucket } from '@/bridge/tokenBucket';
import { createTuneQueue } from '@/bridge/tuneQueue';

describe('control lease', () => {
  it('goes to the first guest who acts and stays with them', () => {
    const lease = createLease({ idleMs: 1000 });
    expect(lease.claim('g1', 0)).toEqual({ ok: true, took: true });
    expect(lease.claim('g1', 500)).toEqual({ ok: true, took: false });
    expect(lease.claim('g2', 600)).toEqual({ ok: false, holder: 'g1' });
  });

  it('frees after the idle time, on release and when the host takes it back', () => {
    const lease = createLease({ idleMs: 1000 });
    lease.claim('g1', 0);
    expect(lease.claim('g2', 999)).toEqual({ ok: false, holder: 'g1' });
    expect(lease.claim('g2', 1000)).toEqual({ ok: true, took: true });
    expect(lease.release('g1')).toBe(false);
    expect(lease.release('g2')).toBe(true);
    expect(lease.holder(1001)).toBe(null);
    lease.claim('g3', 2000);
    expect(lease.revoke()).toBe('g3');
    expect(lease.holder(2001)).toBe(null);
  });
});

describe('token bucket', () => {
  it('allows a burst of 10 then one more every 100 ms', () => {
    const bucket = createTokenBucket();
    for (let i = 0; i < 10; i += 1) expect(bucket.take(0)).toBe(true);
    expect(bucket.take(0)).toBe(false);
    expect(bucket.take(99)).toBe(false);
    expect(bucket.take(200)).toBe(true);
  });
});

describe('tune queue', () => {
  it('runs one tune at a time and replaces the waiting one with the newest', async () => {
    const started = [];
    let release;
    const run = intent => { started.push(intent.hz); return new Promise(r => { release = () => r({ ok: true, hz: intent.hz }); }); };
    const q = createTuneQueue(run);
    const a = q.push({ hz: 1 });
    const b = q.push({ hz: 2 });
    const c = q.push({ hz: 3 });
    expect(await b).toEqual({ ok: false, reason: 'superseded' });
    release();
    expect(await a).toEqual({ ok: true, hz: 1 });
    await Promise.resolve();
    expect(started).toEqual([1, 3]);
    release();
    expect(await c).toEqual({ ok: true, hz: 3 });
  });

  it('turns a thrown error into a failed result and keeps going', async () => {
    const q = createTuneQueue(async intent => { if (intent.hz === 1) throw new Error('Device status not available'); return { ok: true }; });
    expect(await q.push({ hz: 1 })).toEqual({ ok: false, reason: 'Device status not available' });
    expect(await q.push({ hz: 2 })).toEqual({ ok: true });
  });
});
