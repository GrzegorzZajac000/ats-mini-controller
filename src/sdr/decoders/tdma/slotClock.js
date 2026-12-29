// App code (not a port).
// A TDMA slot flywheel: a free-running slot counter that is locked by sync
// hits and keeps counting through missed ones (the frame-synchronisation
// state machine of Proakis, "Digital Communications", ch. 6.8, and Lin &
// Costello ch. 8's search / lock / flywheel stages). Protocol-free: slot
// length, frame structure and the tolerances are the caller's.
//
// Conventions:
// - Time is the number of stream symbols seen; `advance(n)` moves it on.
//   A sync hit is { pos } with `pos` the absolute stream index of the
//   reference symbol of its slot (the first symbol of the sync pattern,
//   say); the clock predicts one such reference position per slot, a TICK,
//   every `slotSymbols`. Tick k's number is `index` = the slot counter mod
//   period, period = slotsPerFrame × framesPerMultiframe ×
//   multiframesPerHyperframe; slot = index % slotsPerFrame, then frame and
//   multiframe in the usual nesting (hyperframes are not counted).
// - A hit may carry numbering { slot, frame, multiframe } (missing parts
//   are 0), meaning "the slot this hit marks has that number".
// - Acquisition: the first hit is a candidate. The clock LOCKS at a hit
//   whose position is a whole number m of slots, 1 <= m <= lockWindowSlots,
//   after a candidate, within `tolerance` symbols (the second grid-aligned
//   hit).
// - Locked, a hit within `tolerance` of a predicted tick is a TRACKING hit:
//   the tick grid is re-anchored on it and the missed count restarts. Any
//   other hit is ignored. A tracking hit whose numbering disagrees with
//   the count renumbers the clock.
// - A tick is JUDGED once `settle` symbols have passed it (the sync
//   pattern has to be read to the end before its hit exists): judged
//   without a tracking hit it is a miss. The clock holds through
//   `maxMissed` consecutive misses (default 8) and drops
//   at the next, back to acquisition. What a "miss" means for a protocol
//   with a sync only every few slots is the caller's choice of maxMissed.
// - advance(n) returns the ticks judged by this step:
//   { pos, index, slot, frame, multiframe, hit, missed, dropped? }.

const mod = (a, m) => ((a % m) + m) % m;

/**
 * @param {{ slotSymbols: number, slotsPerFrame: number, framesPerMultiframe?: number,
 *   multiframesPerHyperframe?: number, tolerance?: number, lockWindowSlots?: number,
 *   maxMissed?: number, settle?: number }} options
 */
export function createSlotClock({
  slotSymbols, slotsPerFrame, framesPerMultiframe = 1, multiframesPerHyperframe = 1,
  tolerance = 1, lockWindowSlots = 24, maxMissed = 8, settle = 0,
} = {}) {
  const posInt = (v, name, min = 1) => {
    if (!Number.isInteger(v) || v < min) throw new Error(`slotClock: ${name} must be an integer >= ${min}`);
  };
  posInt(slotSymbols, 'slotSymbols');
  posInt(slotsPerFrame, 'slotsPerFrame');
  posInt(framesPerMultiframe, 'framesPerMultiframe');
  posInt(multiframesPerHyperframe, 'multiframesPerHyperframe');
  posInt(tolerance, 'tolerance', 0);
  posInt(lockWindowSlots, 'lockWindowSlots');
  posInt(maxMissed, 'maxMissed', 0);
  posInt(settle, 'settle', 0);
  const period = slotsPerFrame * framesPerMultiframe * multiframesPerHyperframe;

  let now = 0;
  let locked = false;
  let drops = 0;
  let missed = 0;
  let anchorPos = 0; // absolute position of tick anchorK
  let anchorK = 0;
  let indexOffset = 0; // index of tick k = (k + indexOffset) mod period
  let judgedK = 0; // ticks <= judgedK are judged
  let candidates = [];
  const hitTicks = new Set();

  const indexOfTick = k => mod(k + indexOffset, period);
  const tickPos = k => anchorPos + (k - anchorK) * slotSymbols;
  const numberingIndex = (n = {}) => {
    const slot = n.slot ?? 0;
    const frame = n.frame ?? 0;
    const multiframe = n.multiframe ?? 0;
    if (slot >= slotsPerFrame || frame >= framesPerMultiframe || multiframe >= multiframesPerHyperframe || slot < 0 || frame < 0 || multiframe < 0) throw new Error('slotClock: numbering outside the frame structure');
    return (multiframe * framesPerMultiframe + frame) * slotsPerFrame + slot;
  };
  const fields = index => ({
    index,
    slot: index % slotsPerFrame,
    frame: Math.floor(index / slotsPerFrame) % framesPerMultiframe,
    multiframe: Math.floor(index / (slotsPerFrame * framesPerMultiframe)) % multiframesPerHyperframe,
  });

  function onSync(hit, numbering) {
    const pos = hit.pos;
    if (!Number.isFinite(pos)) throw new Error('slotClock: a hit needs a position');
    const wanted = numbering ? numberingIndex(numbering) : null;
    if (locked) {
      const rel = Math.round((pos - anchorPos) / slotSymbols);
      if (Math.abs(pos - anchorPos - rel * slotSymbols) > tolerance) return { accepted: false, locked: true };
      if (rel < 0) return { accepted: false, locked: true };
      const k = anchorK + rel;
      anchorPos = pos;
      anchorK = k;
      missed = 0;
      if (k > judgedK) hitTicks.add(k);
      let renumbered = false;
      if (wanted !== null && wanted !== indexOfTick(k)) {
        indexOffset = mod(wanted - k, period);
        renumbered = true;
      }
      return { accepted: true, locked: true, renumbered };
    }
    for (const c of candidates) {
      const delta = pos - c.pos;
      const m = Math.round(delta / slotSymbols);
      if (m < 1 || m > lockWindowSlots || Math.abs(delta - m * slotSymbols) > tolerance) continue;
      locked = true;
      anchorPos = pos;
      anchorK = 0;
      indexOffset = wanted !== null ? wanted : mod((c.index ?? 0) + m, period);
      judgedK = 0;
      missed = 0;
      hitTicks.clear();
      candidates = [];
      return { accepted: true, locked: true, justLocked: true, renumbered: false };
    }
    candidates.push({ pos, index: wanted });
    candidates = candidates.filter(c => pos - c.pos <= (lockWindowSlots + 1) * slotSymbols).slice(-16);
    return { accepted: true, locked: false };
  }

  function advance(n) {
    if (!Number.isFinite(n) || n < 0) throw new Error('slotClock: advance needs a non-negative count');
    now += n;
    const events = [];
    if (!locked) return events;
    while (locked && tickPos(judgedK + 1) + settle <= now) {
      const k = ++judgedK;
      const hit = hitTicks.has(k);
      hitTicks.delete(k);
      if (hit) missed = 0;
      else missed++;
      const event = { pos: tickPos(k), ...fields(indexOfTick(k)), hit, missed };
      if (!hit && missed > maxMissed) {
        event.dropped = true;
        locked = false;
        drops++;
        candidates = [];
        hitTicks.clear();
      }
      events.push(event);
    }
    return events;
  }

  function state() {
    const k = locked ? anchorK + Math.floor((now - anchorPos) / slotSymbols) : null;
    return {
      locked,
      now,
      missed,
      drops,
      ...(locked ? {
        ...fields(indexOfTick(k)),
        tickPos: tickPos(k),
        nextTickPos: tickPos(k + 1),
        symbolInSlot: now - tickPos(k),
      } : { index: null, slot: null, frame: null, multiframe: null, tickPos: null, nextTickPos: null, symbolInSlot: null }),
    };
  }

  return { onSync, advance, state };
}
