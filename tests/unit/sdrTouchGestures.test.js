/* Contract: the spectrum's touch recogniser. Pointer samples in,
 * intents out, on an injected clock: a short still press is a tap (acted on
 * at the lift), a still hold is a long press, a finger that moved is a pan
 * and never a tap, two fingers pinch (content stays under the fingers) or
 * move the dB window together, and a third finger, a cancel or the first
 * lifted finger of two ends the gesture with nothing more done. */
import { describe, expect, it } from 'vitest';
import {
  LONG_PRESS_MS,
  TAP_MAX_MS,
  TAP_SLOP_PX,
  TWO_FINGER_SLOP_PX,
  createTouchRecognizer,
} from '@/sdr/touchGestures';

const at = (id, x, y, t) => ({ id, x, y, t });
const ofType = (intents, type) => intents.filter(i => i.type === type);

/**
 * Where a point of the content drawn at `x` ends up after `intents`, in
 * screen pixels: a pinch scales the screen by 1 / factor around its anchor
 * (factor is the view width's), a pan moves it by dx.
 */
function follow(x, intents) {
  let at = x;
  for (const intent of intents) {
    if (intent.type === 'pinch') at = intent.anchorX + (at - intent.anchorX) / intent.factor;
    if (intent.type === 'pan') at += intent.dx;
  }
  return at;
}

describe('touch recogniser', () => {
  it('uses the board\'s thresholds', () => {
    expect(TAP_MAX_MS).toBe(300);
    expect(TAP_SLOP_PX).toBe(10);
    expect(LONG_PRESS_MS).toBe(500);
    expect(TWO_FINGER_SLOP_PX).toBe(6);
  });

  it('a 120 ms press within 4 px is one tap, at the lift, where it was pressed', () => {
    const rec = createTouchRecognizer();
    expect(rec.down(at(1, 100, 50, 1000))).toEqual([]);
    expect(rec.move(at(1, 103, 52, 1060))).toEqual([]);
    expect(rec.up(at(1, 104, 50, 1120))).toEqual([{ type: 'tap', x: 100, y: 50 }]);
    expect(rec.size()).toBe(0);
  });

  it('the tap limits are inclusive: 300 ms and 10 px still tap, 301 ms does not', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 0, 0, 0));
    rec.move(at(1, 6, 8, 100)); // exactly 10 px away
    expect(rec.up(at(1, 6, 8, 300))).toEqual([{ type: 'tap', x: 0, y: 0 }]);
    rec.down(at(2, 0, 0, 1000));
    expect(rec.up(at(2, 0, 0, 1301))).toEqual([]);
  });

  it('a 350 ms press does nothing', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.tick(350)).toEqual([]);
    expect(rec.up(at(1, 100, 50, 350))).toEqual([]);
  });

  it('a lift that lands more than 10 px away is no tap', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.up(at(1, 111, 50, 100))).toEqual([]);
  });

  it('an 11 px move pans, from the pressed point on, and the lift is no tap', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.move(at(1, 105, 50, 16))).toEqual([]);
    // Past the slop: the content catches up with the finger at once.
    expect(rec.move(at(1, 111, 50, 32))).toEqual([{ type: 'pan', dx: 11 }]);
    expect(rec.move(at(1, 131, 52, 48))).toEqual([{ type: 'pan', dx: 20 }]);
    // Back inside the slop is still a pan (it never turns into a tap).
    expect(rec.move(at(1, 102, 50, 64))).toEqual([{ type: 'pan', dx: -29 }]);
    // A purely vertical step moves nothing sideways: no empty pan.
    expect(rec.move(at(1, 102, 90, 80))).toEqual([]);
    expect(rec.up(at(1, 102, 90, 100))).toEqual([]);
  });

  it('a still 520 ms press is a long press from tick, once, and the lift is no tap', () => {
    const rec = createTouchRecognizer();
    expect(rec.deadline()).toBeNull();
    rec.down(at(1, 100, 50, 1000));
    expect(rec.deadline()).toBe(1500);
    expect(rec.tick(1499)).toEqual([]);
    expect(rec.tick(1520)).toEqual([{ type: 'longPress', x: 100, y: 50 }]);
    expect(rec.deadline()).toBeNull();
    expect(rec.tick(1600)).toEqual([]);
    // After the long press the finger may wander: nothing pans.
    expect(rec.move(at(1, 160, 50, 1650))).toEqual([]);
    expect(rec.up(at(1, 160, 50, 1700))).toEqual([]);
  });

  it('a hold that drifts 8 px (inside the slop) is still a long press', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.move(at(1, 104, 53, 150))).toEqual([]);
    expect(rec.move(at(1, 108, 50, 300))).toEqual([]); // 8 px from the press
    expect(rec.deadline()).toBe(500);
    expect(rec.tick(500)).toEqual([{ type: 'longPress', x: 100, y: 50 }]);
    expect(rec.up(at(1, 108, 50, 600))).toEqual([]);
  });

  it('a press moved 11 px at 300 ms and then held is no long press', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.move(at(1, 111, 50, 300))).toEqual([{ type: 'pan', dx: 11 }]);
    expect(rec.deadline()).toBeNull();
    expect(rec.tick(600)).toEqual([]);
    expect(rec.up(at(1, 111, 50, 700))).toEqual([]);
  });

  it('a long press whose timer came late is still the long press, never a pan or a tap', () => {
    // The page was busy and tick never ran: the next sample past the
    // deadline says the hold qualified before anything else happened.
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.up(at(1, 100, 50, 650))).toEqual([{ type: 'longPress', x: 100, y: 50 }]);
    rec.down(at(2, 100, 50, 1000));
    expect(rec.move(at(2, 140, 50, 1600))).toEqual([{ type: 'longPress', x: 100, y: 50 }]);
    expect(rec.move(at(2, 180, 50, 1620))).toEqual([]);
    expect(rec.up(at(2, 180, 50, 1640))).toEqual([]);
  });

  it('two fingers pinching apart zoom in around their midpoint, the content staying under them', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 10));
    // 100 px apart to 200 px apart around x 150 (each finger reports its own move).
    const intents = [
      ...rec.move(at(1, 50, 80, 30)),
      ...rec.move(at(2, 250, 80, 30)),
    ];
    const pinches = ofType(intents, 'pinch');
    expect(pinches[0]).toEqual({ type: 'pinch', anchorX: 150, factor: 100 / 150 });
    expect(pinches.reduce((product, p) => product * p.factor, 1)).toBeCloseTo(0.5, 12);
    // The midpoint drifts while one finger has moved and the other not yet;
    // the pans bring it back: net, the zoom is around x 150.
    expect(ofType(intents, 'pan').reduce((sum, p) => sum + p.dx, 0)).toBeCloseTo(0, 12);
    expect(follow(150, intents)).toBeCloseTo(150, 9);
    expect(follow(100, intents)).toBeCloseTo(50, 9);
    expect(follow(200, intents)).toBeCloseTo(250, 9);
    expect(ofType(intents, 'dbShift')).toEqual([]);
    expect(ofType(intents, 'tap')).toEqual([]);
  });

  it('two fingers pinching together zoom out', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 50, 80, 0));
    rec.down(at(2, 250, 80, 0));
    const intents = [...rec.move(at(1, 100, 80, 20)), ...rec.move(at(2, 200, 80, 20))];
    expect(ofType(intents, 'pinch').reduce((product, p) => product * p.factor, 1)).toBeCloseTo(2, 12);
    expect(follow(50, intents)).toBeCloseTo(100, 9);
    expect(follow(250, intents)).toBeCloseTo(200, 9);
  });

  it('nothing happens until the two fingers have moved past their slop', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    expect(rec.move(at(1, 97, 82, 10))).toEqual([]); // gap +3, midpoint 1.5 / 1
    expect(rec.move(at(2, 203, 80, 10))).toEqual([]); // gap +6: still within
    // The step that decides carries everything since the second finger landed.
    const intents = rec.move(at(2, 210, 80, 20));
    expect(ofType(intents, 'pinch')).toEqual([{ type: 'pinch', anchorX: 150, factor: 100 / 113 }]);
    expect(follow(100, intents)).toBeCloseTo(97, 9);
    expect(follow(200, intents)).toBeCloseTo(210, 9);
  });

  it('two fingers moving down 30 px together with the gap unchanged shift the dB window by 30', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 180, 80, 0));
    const intents = [
      ...rec.move(at(1, 100, 95, 16)),
      ...rec.move(at(2, 180, 95, 16)),
      ...rec.move(at(1, 101, 110, 32)),
      ...rec.move(at(2, 180, 110, 32)),
    ];
    expect(intents.every(i => i.type === 'dbShift')).toBe(true);
    expect(intents.reduce((sum, i) => sum + i.dy, 0)).toBeCloseTo(30, 12);
    // Up moves it back the other way.
    const back = [...rec.move(at(1, 101, 100, 48)), ...rec.move(at(2, 180, 100, 48))];
    expect(back.reduce((sum, i) => sum + i.dy, 0)).toBeCloseTo(-10, 12);
    // Locked to the dB window: a gap change now zooms nothing.
    expect(rec.move(at(2, 260, 100, 64))).toEqual([]);
  });

  it('a pinch stays a pinch: a later common vertical move shifts no dB', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    rec.move(at(1, 80, 80, 10));
    const intents = [...rec.move(at(1, 80, 120, 20)), ...rec.move(at(2, 200, 120, 20))];
    expect(ofType(intents, 'dbShift')).toEqual([]);
  });

  it('two fingers moving sideways together pan', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    const intents = [...rec.move(at(1, 140, 80, 16)), ...rec.move(at(2, 240, 80, 16))];
    expect(ofType(intents, 'pinch').reduce((product, p) => product * p.factor, 1)).toBeCloseTo(1, 12);
    expect(follow(100, intents)).toBeCloseTo(140, 9);
    expect(follow(200, intents)).toBeCloseTo(240, 9);
  });

  it('a second finger ends a one-finger press: no tap, no long press', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 50));
    expect(rec.deadline()).toBeNull();
    expect(rec.tick(700)).toEqual([]);
    expect(rec.up(at(2, 200, 80, 100))).toEqual([]);
    expect(rec.up(at(1, 100, 80, 120))).toEqual([]);
  });

  it('the first lifted finger of two ends the gesture: nothing pans from the one left', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    rec.move(at(2, 240, 80, 16));
    expect(rec.up(at(1, 100, 80, 32))).toEqual([]);
    expect(rec.move(at(2, 300, 80, 48))).toEqual([]);
    expect(rec.tick(2000)).toEqual([]);
    expect(rec.up(at(2, 300, 80, 64))).toEqual([]);
    // All lifted: the next press is a gesture of its own.
    rec.down(at(3, 50, 50, 100));
    expect(rec.up(at(3, 50, 50, 150))).toEqual([{ type: 'tap', x: 50, y: 50 }]);
  });

  it('a third finger cancels: nothing more until every finger is up', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    rec.move(at(2, 260, 80, 16));
    expect(rec.down(at(3, 150, 40, 20))).toEqual([]);
    expect(rec.move(at(1, 20, 80, 32))).toEqual([]);
    expect(rec.move(at(2, 300, 130, 32))).toEqual([]);
    expect(rec.move(at(3, 150, 140, 32))).toEqual([]);
    expect(rec.up(at(3, 150, 140, 40))).toEqual([]);
    expect(rec.move(at(1, 0, 80, 48))).toEqual([]);
    expect(rec.up(at(1, 0, 80, 50))).toEqual([]);
    expect(rec.up(at(2, 300, 130, 60))).toEqual([]);
    expect(rec.size()).toBe(0);
  });

  it('a cancel mid-pan ends it: no tap and nothing from a late sample of that finger', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    rec.move(at(1, 130, 50, 16));
    expect(rec.cancel(1)).toEqual([]);
    expect(rec.size()).toBe(0);
    expect(rec.move(at(1, 160, 50, 32))).toEqual([]);
    expect(rec.up(at(1, 100, 50, 48))).toEqual([]);
    // A cancelled still press is no tap and no long press either.
    rec.down(at(2, 100, 50, 100));
    rec.cancel(2);
    expect(rec.tick(1000)).toEqual([]);
    expect(rec.up(at(2, 100, 50, 150))).toEqual([]);
  });

  it('a cancel of one finger of two ends the gesture for the other too', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 80, 0));
    rec.down(at(2, 200, 80, 0));
    expect(rec.cancel(2)).toEqual([]);
    expect(rec.move(at(1, 40, 80, 16))).toEqual([]);
    expect(rec.up(at(1, 40, 80, 32))).toEqual([]);
    expect(rec.size()).toBe(0);
  });

  it('a cancel or a lift of a finger it never saw changes nothing', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0));
    expect(rec.cancel(9)).toEqual([]);
    expect(rec.up(at(9, 0, 0, 10))).toEqual([]);
    expect(rec.move(at(9, 50, 0, 10))).toEqual([]);
    expect(rec.up(at(1, 100, 50, 100))).toEqual([{ type: 'tap', x: 100, y: 50 }]);
  });

  it('a primary down starts afresh: a finger whose lift was lost wedges nothing', () => {
    const rec = createTouchRecognizer();
    rec.down(at(1, 100, 50, 0)); // its up and cancel never arrive
    // The browser makes the next first finger primary (no touch is active
    // for it): that press is a gesture of its own, not a second finger.
    rec.down({ ...at(2, 300, 50, 5000), primary: true });
    expect(rec.size()).toBe(1);
    expect(rec.deadline()).toBe(5500);
    expect(rec.up(at(2, 300, 50, 5100))).toEqual([{ type: 'tap', x: 300, y: 50 }]);
    // The lost finger's late samples change nothing.
    expect(rec.move(at(1, 150, 50, 5200))).toEqual([]);
    expect(rec.up(at(1, 150, 50, 5300))).toEqual([]);
    // A second finger is never primary: it joins the gesture as before.
    rec.down({ ...at(3, 100, 80, 6000), primary: true });
    rec.down({ ...at(4, 200, 80, 6010), primary: false });
    expect(ofType(rec.move(at(4, 260, 80, 6020)), 'pinch')).toHaveLength(1);
  });

  it('takes its own thresholds', () => {
    const rec = createTouchRecognizer({ tapMaxMs: 100, tapSlopPx: 2, longPressMs: 200 });
    rec.down(at(1, 0, 0, 0));
    expect(rec.up(at(1, 0, 0, 150))).toEqual([]);
    rec.down(at(2, 0, 0, 1000));
    expect(rec.move(at(2, 3, 0, 1010))).toEqual([{ type: 'pan', dx: 3 }]);
    rec.up(at(2, 3, 0, 1020));
    rec.down(at(3, 0, 0, 2000));
    expect(rec.deadline()).toBe(2200);
  });
});
