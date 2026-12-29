/**
 * Command queue system to prevent overlapping serial commands
 */
export class CommandQueue {
  constructor() {
    this.queue = [];
    this.processing = false;
    this.commandDelay = 50;
    // idle() waiters, each called with `true` when the loop ends.
    this._idleWaiters = new Set();
  }

  /**
   * Add command to queue
   * @param {Function} commandFn - Async function to execute
   * @returns {Promise} Promise that resolves when command is executed
   */
  async enqueue(commandFn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ commandFn, resolve, reject });

      if (!this.processing) {
        this.processQueue();
      }
    });
  }

  /**
   * Process queued commands sequentially
   */
  async processQueue() {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;

    while (this.queue.length > 0) {
      const { commandFn, resolve, reject } = this.queue.shift();

      try {
        const result = await commandFn();
        resolve(result);
      } catch (err) {
        reject(err);
      }

      if (this.queue.length > 0) {
        await new Promise(r => setTimeout(r, this.commandDelay));
      }
    }

    this.processing = false;
    for (const done of [...this._idleWaiters]) done(true);
  }

  /**
   * Resolves once nothing is queued or being written: `true` then, `false`
   * when `timeoutMs` passes first.
   *
   * A tune writes F straight to the radio, past this queue, so it waits here
   * first: otherwise a press still waiting out the 50 ms spacing (Next band,
   * a volume restore press) lands after F and the radio ends somewhere else.
   *
   * Always bounded by the caller's timeout: a write that never returns, a
   * stream of new commands, or an await from inside a queued command (which
   * the loop cannot finish while it waits) would otherwise hang the caller.
   * A disconnect needs no special case: `clear()` empties the queue and the
   * loop ends after the command in flight.
   *
   * @param {number} timeoutMs
   * @returns {Promise<boolean>}
   */
  idle(timeoutMs) {
    if (!this.processing && this.queue.length === 0) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = value => {
        clearTimeout(timer);
        this._idleWaiters.delete(done);
        resolve(value);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this._idleWaiters.add(done);
    });
  }

  /**
   * Clear all pending commands.
   *
   * Pending entries are resolved (silent cancellation) so callers awaiting
   * `enqueue()` settle instead of hanging forever after a disconnect.
   * `processing` is deliberately NOT reset here: a loop may still be awaiting
   * a command, and resetting the flag would let a new `enqueue()` start a
   * second parallel loop that breaks the inter-command spacing guarantee.
   * The running loop exits on its own once it sees the emptied queue.
   */
  clear() {
    const pending = this.queue;
    this.queue = [];
    for (const { resolve } of pending) {
      resolve(undefined);
    }
  }

  /**
   * Get queue length
   * @returns {number}
   */
  get length() {
    return this.queue.length;
  }
}

const commandQueue = new CommandQueue();

export default commandQueue;
