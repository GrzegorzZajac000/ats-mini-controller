// App code (not a port).
//
// The spectrum's touch recogniser,
// written from the Pointer Events model: every finger is a pointer with its
// own id that goes down, moves and goes up (or is cancelled by the browser).
// Pointer samples in, intents out; no DOM and no clock of its own (the
// caller passes each sample's time and calls tick() when deadline() comes
// round), so the rules are tested without a browser. SpectrumScreen turns
// the intents into service calls, and only for pointerType 'touch': the
// mouse and the pen keep the pointer map.
//
// One finger: a short still press is a tap (reported at the lift, WCAG
// 2.5.2), a still hold is a long press (reported once, at the deadline), a
// finger that moved past the slop pans and is never a tap afterwards.
// Two fingers (a second one down before the first is up): their horizontal
// gap and midpoint drive the view (pinch and pan together, so the content
// stays under both fingers), or, when they move up or down together with
// the gap unchanged, the dB window. The first finger lifted, a third finger
// or a cancel ends the gesture; nothing more happens until every finger is
// up.
//
// Intents (every one is a change to make now, relative to the last one):
//   { type: 'tap', x, y }          where the finger went down
//   { type: 'longPress', x, y }    where the finger went down
//   { type: 'pan', dx }            the content moves dx px (right > 0)
//   { type: 'pinch', anchorX, factor }  the view's width × factor around
//                                  the content at anchorX (< 1 zooms in)
//   { type: 'dbShift', dy }        the fingers moved dy px (down > 0)

// The board's tap: at most 300 ms between down and up…
export const TAP_MAX_MS = 300;
// …within 10 px of where it went down (the board's slop). Past it a
// finger pans, and a hold is no long press.
export const TAP_SLOP_PX = 10;
// The long press that opens the spectrum's actions. Not in the
// design: 500 ms is the default.
export const LONG_PRESS_MS = 500;
// Two fingers decide what they do once their gap or their midpoint moved
// this far: smaller than the tap slop, because a pinch starts small.
export const TWO_FINGER_SLOP_PX = 6;

/**
 * A recogniser for one surface. Methods take `p = { id, x, y, t }` (the
 * pointer id, CSS px, ms on the caller's clock) and return intents[].
 * `down` also takes `primary` (the event's isPrimary): the browser makes
 * the first finger of a touch primary only when no other touch is active,
 * so a primary down starts afresh, and a finger whose lift or cancel never
 * arrived cannot wedge the next gesture into a two-finger one.
 */
export function createTouchRecognizer({
  tapMaxMs = TAP_MAX_MS,
  tapSlopPx = TAP_SLOP_PX,
  longPressMs = LONG_PRESS_MS,
  twoFingerSlopPx = TWO_FINGER_SLOP_PX,
} = {}) {
  // id → { x, y } (the latest sample of each finger down).
  const fingers = new Map();
  // 'idle' (no finger), 'press' (one finger, still within the slop),
  // 'pan', 'two' (two fingers, undecided), 'zoom', 'db', 'over' (the
  // gesture ended; waiting for the fingers to lift).
  let mode = 'idle';
  // The one-finger press: where and when it went down, and the x the last
  // pan reported up to.
  let press = null;
  // The two-finger state: the gap and midpoint when the second finger
  // landed (start*), and as last reported (last*).
  let pair = null;

  const twoOf = () => {
    const [a, b] = [...fingers.values()];
    return { gap: Math.abs(a.x - b.x), midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
  };

  const end = () => {
    mode = fingers.size === 0 ? 'idle' : 'over';
    press = null;
    pair = null;
  };

  // A hold that passed its deadline before this sample is the long press,
  // even if tick() never ran (a busy page fires timers late, input first).
  const catchUp = t => {
    if (mode !== 'press' || t < press.t + longPressMs) return [];
    const { x, y } = press;
    end();
    return [{ type: 'longPress', x, y }];
  };

  const zoomIntents = now => {
    const out = [];
    // A gap of zero (fingers one above the other) would be an infinite
    // zoom: count it as a pixel.
    const factor = Math.max(pair.lastGap, 1) / Math.max(now.gap, 1);
    if (factor !== 1) out.push({ type: 'pinch', anchorX: pair.lastMidX, factor });
    const dx = now.midX - pair.lastMidX;
    if (dx !== 0) out.push({ type: 'pan', dx });
    pair.lastGap = now.gap;
    pair.lastMidX = now.midX;
    return out;
  };

  const dbIntents = now => {
    const dy = now.midY - pair.lastMidY;
    pair.lastMidY = now.midY;
    return dy === 0 ? [] : [{ type: 'dbShift', dy }];
  };

  return {
    down(p) {
      if (p.primary === true) {
        fingers.clear();
        end();
      }
      if (fingers.has(p.id)) return [];
      const late = catchUp(p.t);
      fingers.set(p.id, { x: p.x, y: p.y });
      if (late.length) return late;
      if (fingers.size === 1 && mode === 'idle') {
        mode = 'press';
        press = { x: p.x, y: p.y, t: p.t, lastX: p.x };
      } else if (fingers.size === 2 && (mode === 'press' || mode === 'pan')) {
        const now = twoOf();
        mode = 'two';
        press = null;
        pair = {
          startGap: now.gap,
          startMidX: now.midX,
          startMidY: now.midY,
          lastGap: now.gap,
          lastMidX: now.midX,
          lastMidY: now.midY,
        };
      } else {
        // A third finger, or a finger landing while an ended gesture waits
        // for its fingers to lift.
        end();
      }
      return [];
    },

    move(p) {
      const finger = fingers.get(p.id);
      if (!finger) return [];
      const late = catchUp(p.t);
      finger.x = p.x;
      finger.y = p.y;
      if (late.length) return late;
      if (mode === 'press') {
        if (Math.hypot(p.x - press.x, p.y - press.y) <= tapSlopPx) return [];
        mode = 'pan';
      }
      if (mode === 'pan') {
        const dx = p.x - press.lastX;
        press.lastX = p.x;
        return dx === 0 ? [] : [{ type: 'pan', dx }];
      }
      if (mode === 'two') {
        const now = twoOf();
        const gapMoved = Math.abs(now.gap - pair.startGap);
        const sideways = Math.abs(now.midX - pair.startMidX);
        const vertical = Math.abs(now.midY - pair.startMidY);
        if (gapMoved > twoFingerSlopPx) mode = 'zoom';
        else if (vertical > twoFingerSlopPx && vertical >= sideways) mode = 'db';
        else if (sideways > twoFingerSlopPx) mode = 'zoom';
        else return [];
      }
      if (mode === 'zoom') return zoomIntents(twoOf());
      if (mode === 'db') return dbIntents(twoOf());
      return [];
    },

    up(p) {
      if (!fingers.has(p.id)) return [];
      const late = catchUp(p.t);
      if (late.length) {
        fingers.delete(p.id);
        end();
        return late;
      }
      const tap = mode === 'press'
        && p.t - press.t <= tapMaxMs
        && Math.hypot(p.x - press.x, p.y - press.y) <= tapSlopPx;
      const out = tap ? [{ type: 'tap', x: press.x, y: press.y }] : [];
      fingers.delete(p.id);
      end();
      return out;
    },

    cancel(id) {
      if (!fingers.has(id)) return [];
      fingers.delete(id);
      end();
      return [];
    },

    tick(t) {
      return catchUp(t);
    },

    /** When tick() may next report something (the long press), or null. */
    deadline() {
      return mode === 'press' ? press.t + longPressMs : null;
    },

    /** How many fingers are down. */
    size() {
      return fingers.size;
    },
  };
}
