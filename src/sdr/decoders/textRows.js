// App code (not a port).
// Lines of decoded text for the text decoders:
// fragments append to the open row; a row closes after
// TEXT_ROW_SILENCE_MS of stream time without text or at TEXT_ROW_MAX_CHARS,
// so a MessageList row is a line. The open row is a new object on every
// change; at most TEXT_MAX_ROWS rows are kept, the oldest go
// and are counted as dropped. `messages` counts closed rows and never goes
// down (a reset clears the rows, not the count).

export const TEXT_ROW_SILENCE_MS = 2000;
export const TEXT_ROW_MAX_CHARS = 80;
export const TEXT_MAX_ROWS = 500;

/**
 * @param {{ prefix: string, freqHz?: number|null }} options
 */
export function createTextRows({ prefix, freqHz = null }) {
  const rows = [];
  let open = null;
  let lastTextAt = 0;
  let dropped = 0;
  let messages = 0;
  let serial = 0;
  let freq = freqHz;
  let dirty = true;
  let view = null;

  function push(row) {
    rows.push(row);
    if (rows.length > TEXT_MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
  }

  function close() {
    if (!open) return;
    // A word gap before the silence leaves a trailing space: a line has none.
    const text = open.text.trimEnd();
    if (text !== open.text) rows[rows.length - 1] = Object.freeze({ ...open, text });
    open = null;
    messages += 1;
    dirty = true;
  }

  function append(text, atMs) {
    for (const ch of text) {
      if (!open) {
        // A new line never starts with the space that ended the last one.
        if (ch === ' ' || ch === '\n') continue;
        serial += 1;
        open = Object.freeze({ key: `${prefix}${serial}`, atMs, freqHz: freq, text: ch });
        push(open);
      } else if (ch === '\n') {
        close();
        continue;
      } else {
        const next = Object.freeze({ ...open, text: open.text + ch });
        rows[rows.length - 1] = next;
        open = next;
      }
      lastTextAt = atMs;
      dirty = true;
      if (open.text.length >= TEXT_ROW_MAX_CHARS) close();
    }
  }

  return {
    append,
    /** Stream time moved on: a row silent for TEXT_ROW_SILENCE_MS closes. */
    tick(atMs) {
      if (open && atMs - lastTextAt >= TEXT_ROW_SILENCE_MS) close();
    },
    setFreq(hz) {
      freq = hz;
    },
    get messages() {
      return messages;
    },
    /** `{ list: { rows, dropped } }`, the same object until something changed; null before any text. */
    view() {
      if (!dirty) return view;
      dirty = false;
      view = rows.length === 0 && dropped === 0 && view === null ? null : Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
      return view;
    },
    clear() {
      rows.length = 0;
      open = null;
      dropped = 0;
      dirty = true;
      view = Object.freeze({ list: Object.freeze({ rows: Object.freeze([]), dropped: 0 }) });
      dirty = false;
    },
  };
}
