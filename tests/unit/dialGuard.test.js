import { describe, expect, it } from 'vitest';
import { createDialGuard, isRotateCommand, isRotateWrite, DialVolumeError } from '@/services/dialGuard';
import { hasDialFunction } from '@/const/firmware';

// Official firmware 2.49 added "Dial: Volume" (hold Volume in the menu): the
// main-screen dial, and with it the remote `R` / `r`, then change the volume
// instead of the frequency. The status frame does not say which, so the guard
// learns it from the first frame after a rotation.

const official = { id: 'official', commands: { left: 'r', right: 'R', volumeUp: 'V', volumeDown: 'v' } };
let seq = 0;
const frame = (over = {}) => ({
  version: 249, profileId: 'official', frequencyHz: 103_900_000, bandName: 'VHF', mode: 'FM', volume: 35, seqNum: seq++, ...over,
});

describe('isRotateCommand / isRotateWrite', () => {
  it('names the two encoder rotations and nothing else', () => {
    expect(isRotateCommand('left')).toBe(true);
    expect(isRotateCommand('right')).toBe(true);
    expect(isRotateCommand('volumeUp')).toBe(false);
    expect(isRotateWrite('R', official)).toBe(true);
    expect(isRotateWrite('r', official)).toBe(true);
    expect(isRotateWrite('V', official)).toBe(false);
    // A multi-character payload is a command with its own parser (F<hz>\r, a memory write), never a press.
    expect(isRotateWrite('#01,VHF,103900000,FM\r', official)).toBe(false);
    expect(isRotateWrite('R', { commands: {} })).toBe(false);
  });

  it('starts at 2.49', () => {
    expect(hasDialFunction(248)).toBe(false);
    expect(hasDialFunction(249)).toBe(true);
    expect(hasDialFunction(250)).toBe(true);
    expect(hasDialFunction(null)).toBe(false);
  });
});

describe('createDialGuard', () => {
  it('trips when the volume follows a rotation and the frequency stays', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    const out = g.observe(frame({ volume: 36 }));
    expect(out.tripped).toBe(true);
    expect(g.state).toMatchObject({ tripped: true });
    expect(g.refuses()).toBe(true);
  });

  it('a rotation down that lowers the volume trips too', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(-1);
    g.noteRotate(-1);
    expect(g.observe(frame({ volume: 33 })).tripped).toBe(true);
  });

  it('stays quiet when the dial tunes (frequency, band or mode moved)', () => {
    const g = createDialGuard();
    g.observe(frame());
    g.noteRotate(1);
    expect(g.observe(frame({ frequencyHz: 104_000_000 })).tripped).toBe(false);
    g.noteRotate(1);
    // Volume and frequency both moved: someone also used the radio. Not proof.
    expect(g.observe(frame({ frequencyHz: 104_100_000, volume: 36 })).tripped).toBe(false);
    expect(g.refuses()).toBe(false);
  });

  it('a volume change against the rotation is not the dial', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    expect(g.observe(frame({ volume: 34 })).tripped).toBe(false);
  });

  it('a volume change with no rotation pending is not the dial', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    expect(g.observe(frame({ volume: 40 })).tripped).toBe(false);
  });

  it('forgets a rotation that changed nothing for a few frames (a menu, the volume at its limit)', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 63 }));
    g.noteRotate(1);
    for (let i = 0; i < 5; i++) g.observe(frame({ volume: 63 }));
    // Much later the person turns the volume knob on the radio: not ours.
    expect(g.observe(frame({ volume: 62 })).tripped).toBe(false);
    expect(g.observe(frame({ volume: 63 })).tripped).toBe(false);
  });

  it('never applies before 2.49, to Monster or without a baseline frame', () => {
    const older = createDialGuard();
    older.observe(frame({ version: 248 }));
    older.noteRotate(1);
    expect(older.observe(frame({ version: 248, volume: 36 })).tripped).toBe(false);

    const monster = createDialGuard();
    monster.observe(frame({ profileId: 'monster' }));
    monster.noteRotate(1);
    expect(monster.observe(frame({ profileId: 'monster', volume: 36 })).tripped).toBe(false);

    const blind = createDialGuard();
    blind.noteRotate(1);
    blind.observe(frame({ volume: 35 }));
    expect(blind.observe(frame({ volume: 36 })).tripped).toBe(false);
  });

  it('asks to put the volume back once two frames agree, and stops when it is back', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    g.noteRotate(1);
    expect(g.observe(frame({ volume: 36 })).restore).toBe(0); // still moving: a press may be in flight
    expect(g.observe(frame({ volume: 37 })).restore).toBe(0);
    expect(g.observe(frame({ volume: 37 })).restore).toBe(-2); // stable: two down
    expect(g.observe(frame({ volume: 36 })).restore).toBe(0); // the presses landing
    expect(g.observe(frame({ volume: 35 })).restore).toBe(0);
    expect(g.observe(frame({ volume: 35 })).restore).toBe(0);
    expect(g.state.restoring).toBe(false);
  });

  it('gives up putting it back after three tries', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    g.observe(frame({ volume: 36 }));
    const sent = [];
    for (let i = 0; i < 20; i++) sent.push(g.observe(frame({ volume: 36 })).restore);
    expect(sent.filter(n => n !== 0)).toEqual([-1, -1, -1]);
    expect(g.state.restoring).toBe(false);
  });

  it('reset() lets rotations through again; a disconnect forgets everything', () => {
    const g = createDialGuard();
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    g.observe(frame({ volume: 36 }));
    g.reset();
    expect(g.refuses()).toBe(false);
    expect(g.state.tripped).toBe(false);
    // The dial still controls the volume: the next rotation trips again.
    g.observe(frame({ volume: 35 }));
    g.noteRotate(1);
    expect(g.observe(frame({ volume: 36 })).tripped).toBe(true);

    g.forget();
    expect(g.state).toEqual({ tripped: false, restoring: false });
    g.noteRotate(1); // no baseline after forget
    expect(g.observe(frame({ volume: 37 })).tripped).toBe(false);
  });

  it('keeps one state object until it changes (useSyncExternalStore)', () => {
    const g = createDialGuard();
    const before = g.state;
    g.observe(frame());
    expect(g.state).toBe(before);
    expect(Object.isFrozen(g.state)).toBe(true);
  });

  it('DialVolumeError carries a name callers can test', () => {
    expect(new DialVolumeError()).toBeInstanceOf(Error);
    expect(new DialVolumeError().name).toBe('DialVolumeError');
  });
});
