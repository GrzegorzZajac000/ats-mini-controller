import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandQueue } from '@/class/CommandQueue';

// idle(): what a tune waits for before it writes F straight to the radio, so
// that a press still queued behind the 50 ms spacing cannot land after it.

afterEach(() => { vi.useRealTimers(); });

const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

describe('CommandQueue.idle()', () => {
  it('resolves true at once on an idle queue, without a timer', async () => {
    vi.useFakeTimers();
    const queue = new CommandQueue();
    await expect(queue.idle(1000)).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits until every queued command has run', async () => {
    const queue = new CommandQueue();
    const ran = [];
    queue.enqueue(async () => { ran.push('S'); });
    queue.enqueue(async () => { ran.push('B'); });
    await expect(queue.idle(5000)).resolves.toBe(true);
    expect(ran).toEqual(['S', 'B']);
  });

  it('a disconnect (clear) while a command is in flight ends the wait once that command ends', async () => {
    const queue = new CommandQueue();
    const write = deferred();
    queue.enqueue(() => write.promise);
    queue.enqueue(async () => {});
    const idle = queue.idle(5000);
    queue.clear();
    write.resolve();
    await expect(idle).resolves.toBe(true);
    expect(queue.processing).toBe(false);
  });

  it('is bounded: a write that never ends gives false after the timeout, not a hang', async () => {
    vi.useFakeTimers();
    const queue = new CommandQueue();
    queue.enqueue(() => new Promise(() => {}));
    const idle = queue.idle(2000);
    await vi.advanceTimersByTimeAsync(1999);
    let settled = false;
    idle.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(idle).resolves.toBe(false);
  });

  it('does not deadlock when awaited from inside a queued command: false at the bound, then the queue goes on', async () => {
    vi.useFakeTimers();
    const queue = new CommandQueue();
    let inner = null;
    const outer = queue.enqueue(async () => { inner = await queue.idle(1500); return 'done'; });
    const next = queue.enqueue(async () => 'next');
    await vi.advanceTimersByTimeAsync(1500);
    await expect(outer).resolves.toBe('done');
    expect(inner).toBe(false);
    await vi.advanceTimersByTimeAsync(queue.commandDelay);
    await expect(next).resolves.toBe('next');
  });

  it('a timed-out waiter leaves nothing behind: no timer, no waiter', async () => {
    vi.useFakeTimers();
    const queue = new CommandQueue();
    const write = deferred();
    queue.enqueue(() => write.promise);
    const early = queue.idle(100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(early).resolves.toBe(false);
    const late = queue.idle(5000);
    write.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expect(late).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
