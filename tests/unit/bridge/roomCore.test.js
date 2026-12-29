// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { CLOSE, GUEST_FRAME_BURST, HOST_FRAME_BURST, HOST_TURN_REFRESH_INTERVAL_MS, ROOM_TOMBSTONE_MS, TURN_REQUESTS_PER_GUEST, createRoomCore } from '@/bridge/server/roomCore';
import { HANDSHAKE_TIMEOUT_MS, HOST_GRACE_MS, JOINS_PER_MINUTE, MAX_GUESTS, MAX_INVALID_MESSAGES } from '@/bridge/protocol';

const TOKEN = 'A'.repeat(43);
// Token hashes as the wrapper computes them: SHA-256, 64 lowercase hex digits.
const HASH1 = 'a1'.repeat(32);
const HASH2 = 'b2'.repeat(32);
const j = o => JSON.stringify(o);
let clock;
let ids;
let core;
const make = (opts = {}) => createRoomCore({ now: () => clock, randomId: () => `guest${String(++ids).padStart(3, '0')}`, ...opts });
const sent = (fx, to) => fx.filter(e => e.type === 'send' && e.to === to).map(e => e.msg);
const closes = (fx, to) => fx.filter(e => e.type === 'close' && e.to === to).map(e => e.code);
const has = (fx, type) => fx.some(e => e.type === type);
const claimHost = (id = 'h1', hash = HASH1) => { core.open(id, 'host'); return core.message(id, j({ t: 'claim', hostToken: TOKEN }), { tokenHash: hash }); };
const join = id => { core.open(id, 'guest'); return core.message(id, j({ t: 'join', protocol: 1 })); };

beforeEach(() => { clock = 1_000_000; ids = 0; core = make(); });

describe('host claim', () => {
  it('stores only the token hash, says hello and persists', () => {
    const fx = claimHost();
    expect(fx).toContainEqual({ type: 'hello', to: 'h1', role: 'host' });
    expect(fx).toContainEqual({ type: 'persist', state: { tokenHash: HASH1, hostGoneAt: null, closed: false, lastHostTurn: clock, awayDrops: [] } });
    expect(JSON.stringify(fx)).not.toContain(TOKEN);
  });

  it('refuses a second host with another token', () => {
    claimHost();
    core.open('h2', 'host');
    const fx = core.message('h2', j({ t: 'claim', hostToken: TOKEN }), { tokenHash: HASH2 });
    expect(sent(fx, 'h2')).toEqual([{ t: 'error', code: 'room-taken' }]);
    expect(closes(fx, 'h2')).toEqual([CLOSE.TAKEN]);
  });

  it('lets the same host reclaim after a drop and replaces a stale socket', () => {
    claimHost();
    core.open('h2', 'host');
    const fx = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    expect(closes(fx, 'h1')).toEqual([CLOSE.REPLACED]);
    expect(fx).toContainEqual({ type: 'hello', to: 'h2', role: 'host' });
  });

  it('answers a reclaim of a room that never existed with room-gone', () => {
    core.open('h1', 'host');
    const fx = core.message('h1', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    expect(sent(fx, 'h1')).toEqual([{ t: 'error', code: 'room-gone' }]);
  });

  it('ignores host messages before the claim', () => {
    core.open('h1', 'host');
    expect(core.message('h1', j({ t: 'turn-refresh' }))).toEqual([]);
  });
});

describe('guest join', () => {
  it('relays the join to the host, says hello with the guest id, and marks it pending', () => {
    claimHost();
    const fx = join('g1');
    expect(fx).toContainEqual({ type: 'hello', to: 'g1', role: 'guest', guestId: 'guest001' });
    expect(sent(fx, 'h1')).toEqual([{ t: 'join', guestId: 'guest001', protocol: 1 }]);
  });

  it('tells a guest when there is no room or no host', () => {
    let fx = join('g1');
    expect(sent(fx, 'g1')).toEqual([{ t: 'ended' }]);
    claimHost();
    core.closed('h1');
    fx = join('g2');
    expect(sent(fx, 'g2')).toEqual([{ t: 'host-offline' }]);
    expect(closes(fx, 'g2')).toEqual([CLOSE.HOST_OFFLINE]);
  });

  it('admits one handshake at a time and drops a stale one after the timeout', () => {
    claimHost();
    join('g1');
    let fx = join('g2');
    expect(sent(fx, 'g2')).toEqual([{ t: 'rejected', reason: 'busy', retryAfter: 2 }]);
    clock += HANDSHAKE_TIMEOUT_MS;
    fx = join('g3');
    expect(closes(fx, 'g1')).toEqual([CLOSE.TIMEOUT]);
    expect(sent(fx, 'h1')).toContainEqual({ t: 'left', guestId: 'guest001' });
    expect(sent(fx, 'h1')).toContainEqual({ t: 'join', guestId: 'guest002', protocol: 1 });
  });

  it('limits joins per minute per room', () => {
    claimHost();
    for (let i = 0; i < JOINS_PER_MINUTE; i += 1) {
      core.open(`g${i}`, 'guest');
      core.message(`g${i}`, j({ t: 'join', protocol: 1 }));
      core.closed(`g${i}`);
      clock += 10;
    }
    const fx = join('late');
    expect(sent(fx, 'late')[0]).toMatchObject({ t: 'rejected', reason: 'rate' });
  });

  it('caps concurrent guests on the signaling socket', () => {
    claimHost();
    for (let i = 0; i < MAX_GUESTS; i += 1) {
      join(`g${i}`);
      core.message('h1', j({ t: 'admit', guestId: `guest${String(i + 1).padStart(3, '0')}` }));
    }
    const fx = join('extra');
    expect(sent(fx, 'extra')).toEqual([{ t: 'rejected', reason: 'full', retryAfter: 30 }]);
  });
});

describe('relaying and admission', () => {
  beforeEach(() => { claimHost(); join('g1'); });

  it('passes payloads both ways without reading them', () => {
    const payload = { t: 'cpace2', yGuest: 'y', sdp: 'v=0', mac: 'm' };
    expect(sent(core.message('g1', j({ t: 'to-host', payload })), 'h1')).toEqual([{ t: 'from', guestId: 'guest001', payload }]);
    const back = { t: 'cpace3', sdp: 'v=0', mac: 'm' };
    expect(sent(core.message('h1', j({ t: 'to', guestId: 'guest001', payload: back })), 'g1')).toEqual([{ t: 'from-host', payload: back }]);
  });

  it('gives TURN to a guest only after the host admits it', () => {
    expect(core.message('g1', j({ t: 'turn' }))).toEqual([]);
    const fx = core.message('h1', j({ t: 'admit', guestId: 'guest001' }));
    expect(sent(fx, 'g1')).toEqual([{ t: 'admitted' }]);
    expect(core.message('g1', j({ t: 'turn' }))).toContainEqual({ type: 'turn', to: 'g1', role: 'guest' });
  });

  it('closes a rejected guest with the reason and frees the handshake slot', () => {
    const fx = core.message('h1', j({ t: 'reject', guestId: 'guest001', reason: 'password', retryAfter: 8 }));
    expect(sent(fx, 'g1')).toEqual([{ t: 'rejected', reason: 'password', retryAfter: 8 }]);
    expect(closes(fx, 'g1')).toEqual([CLOSE.REJECTED]);
    core.closed('g1');
    expect(sent(join('g2'), 'h1')).toEqual([{ t: 'join', guestId: 'guest002', protocol: 1 }]);
  });

  it('tells the host when a guest’s signaling socket closes', () => {
    expect(sent(core.closed('g1'), 'h1')).toEqual([{ t: 'left', guestId: 'guest001' }]);
  });

  it('disconnects a socket after too many invalid frames', () => {
    let fx = [];
    for (let i = 0; i < MAX_INVALID_MESSAGES; i += 1) fx = core.message('g1', '{"t":"nope"}');
    expect(closes(fx, 'g1')).toEqual([CLOSE.INVALID]);
  });

  it('does not close a host over a long legitimate session', () => {
    for (let i = 0; i < 2000; i += 1) {
      clock += 100;
      expect(closes(core.message('h1', j({ t: 'turn-refresh' })), 'h1')).toEqual([]);
    }
  });

  it('closes a socket that bursts past its bucket and sends nobody anything', () => {
    let fx = [];
    for (let i = 0; i < HOST_FRAME_BURST; i += 1) core.message('h1', j({ t: 'turn-refresh' }));
    fx = core.message('h1', j({ t: 'turn-refresh' }));
    expect(fx).toEqual([{ type: 'close', to: 'h1', code: CLOSE.BUDGET, reason: 'budget' }]);
    for (let i = 0; i < GUEST_FRAME_BURST; i += 1) core.message('g1', j({ t: 'to-host', payload: { t: 'cand', c: 'x' } }));
    fx = core.message('g1', j({ t: 'to-host', payload: { t: 'cand', c: 'x' } }));
    expect(fx).toEqual([{ type: 'close', to: 'g1', code: CLOSE.BUDGET, reason: 'budget' }]);
  });

  it('refuses a guest TURN request past the cap', () => {
    core.message('h1', j({ t: 'admit', guestId: 'guest001' }));
    for (let i = 0; i < TURN_REQUESTS_PER_GUEST; i += 1) expect(has(core.message('g1', j({ t: 'turn' })), 'turn')).toBe(true);
    const fx = core.message('g1', j({ t: 'turn' }));
    expect(has(fx, 'turn')).toBe(false);
    expect(sent(fx, 'g1')).toEqual([{ t: 'error', code: 'turn-limit' }]);
  });
});

describe('host away, grace period and stop', () => {
  it('keeps the room for the grace period, then ends it', () => {
    claimHost();
    join('g1');
    let fx = core.closed('h1');
    expect(fx).toContainEqual({ type: 'setAlarm', at: clock + HOST_GRACE_MS });
    expect(sent(fx, 'g1')).toEqual([{ t: 'host-offline' }]);
    clock += HOST_GRACE_MS - 1;
    expect(core.alarm()).toEqual([{ type: 'setAlarm', at: clock + 1 }]);
    clock += 1;
    fx = core.alarm();
    expect(has(fx, 'revokeTurn')).toBe(true);
    expect(has(fx, 'wipe')).toBe(true);
    expect(core.state.closed).toBe(true);
  });

  it('cancels the alarm when the host comes back in time', () => {
    claimHost();
    core.closed('h1');
    clock += 30_000;
    core.open('h2', 'host');
    const fx = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    expect(has(fx, 'deleteAlarm')).toBe(true);
    clock += HOST_GRACE_MS;
    expect(core.alarm()).toEqual([]);
  });

  it('on close: tells every guest, revokes TURN, wipes the room and refuses later joins', () => {
    claimHost();
    join('g1');
    const fx = core.message('h1', j({ t: 'close' }));
    expect(sent(fx, 'g1')).toEqual([{ t: 'ended' }]);
    expect(has(fx, 'revokeTurn') && has(fx, 'wipe')).toBe(true);
    expect(sent(join('g2'), 'g2')).toEqual([{ t: 'ended' }]);
  });

  it('restores claimed host and admitted guests from attachments after an eviction', () => {
    core = make({ stored: { tokenHash: HASH1, hostGoneAt: null, closed: false }, sockets: [{ id: 'h1', role: 'host', claimed: true }, { id: 'g1', role: 'guest', guestId: 'guest009', admitted: true }] });
    expect(core.message('g1', j({ t: 'turn' }))).toContainEqual({ type: 'turn', to: 'g1', role: 'guest' });
    expect(sent(core.message('g1', j({ t: 'to-host', payload: { t: 'cand', c: 'x' } })), 'h1')).toHaveLength(1);
  });
});

describe('eviction recovery', () => {
  const claimedRoom = { tokenHash: HASH1, hostGoneAt: null, closed: false };

  it('starts the grace period for a host whose socket is missing after an eviction, then ends the room', () => {
    core = make({ stored: claimedRoom, sockets: [] });
    const fx = core.closed('h1', { id: 'h1', role: 'host', claimed: true });
    expect(fx).toContainEqual({ type: 'setAlarm', at: clock + HOST_GRACE_MS });
    clock += HOST_GRACE_MS;
    const end = core.alarm();
    expect(has(end, 'wipe') && has(end, 'revokeTurn')).toBe(true);
  });

  it('self-heals a claimed room with no host and no grace on any event', () => {
    core = make({ stored: claimedRoom, sockets: [] });
    const fx = core.open('g1', 'guest');
    expect(fx).toContainEqual({ type: 'setAlarm', at: clock + HOST_GRACE_MS });
    expect(core.state.hostGoneAt).toBe(clock);
  });

  it('tells the host when an unknown guest socket closes, using its attachment', () => {
    core = make({ stored: claimedRoom, sockets: [{ id: 'h1', role: 'host', claimed: true }] });
    const fx = core.closed('g1', { id: 'g1', role: 'guest', guestId: 'guest009', admitted: true });
    expect(sent(fx, 'h1')).toEqual([{ t: 'left', guestId: 'guest009' }]);
  });

  it('marks a replaced host socket as no longer the claimed host', () => {
    claimHost();
    core.open('h2', 'host');
    const fx = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    const att = fx.find(e => e.type === 'attach' && e.to === 'h1');
    expect(att.attachment.claimed).toBe(false);
    core = make({ stored: claimedRoom, sockets: [att.attachment, { id: 'h2', role: 'host', claimed: true }] });
    expect(core.closed('h2', { id: 'h2', role: 'host', claimed: true })).toContainEqual({ type: 'setAlarm', at: clock + HOST_GRACE_MS });
  });

  it('keeps a restored fresh handshake pending and drops a stale one', () => {
    const base = { tokenHash: HASH1, hostGoneAt: null, closed: false };
    const host = { id: 'h1', role: 'host', claimed: true };
    core = make({ stored: base, sockets: [host, { id: 'g1', role: 'guest', guestId: 'guest009', admitted: false, joinedAt: clock }] });
    expect(sent(join('g2'), 'g2')).toEqual([{ t: 'rejected', reason: 'busy', retryAfter: 2 }]);
    core = make({ stored: base, sockets: [host, { id: 'g1', role: 'guest', guestId: 'guest009', admitted: false, joinedAt: clock - HANDSHAKE_TIMEOUT_MS }] });
    const fx = join('g2');
    expect(closes(fx, 'g1')).toEqual([CLOSE.TIMEOUT]);
    expect(sent(fx, 'h1').filter(m => m.t === 'left')).toEqual([{ t: 'left', guestId: 'guest009' }]);
    expect(sent(fx, 'h1')).toContainEqual({ t: 'join', guestId: 'guest001', protocol: 1 });
    expect(sent(core.closed('g1'), 'h1')).toEqual([]);
  });

  it('does not let repeated evicted handshakes wedge the room as full', () => {
    const base = { tokenHash: HASH1, hostGoneAt: null, closed: false };
    const sockets = [{ id: 'h1', role: 'host', claimed: true }];
    for (let i = 0; i < MAX_GUESTS; i += 1) sockets.push({ id: `s${i}`, role: 'guest', guestId: `old${i}`, admitted: false, joinedAt: clock - HANDSHAKE_TIMEOUT_MS });
    core = make({ stored: base, sockets });
    expect(sent(join('g1'), 'h1')).toContainEqual({ t: 'join', guestId: 'guest001', protocol: 1 });
  });
});

describe('hardening', () => {
  it('handles a repeated close of the same socket once', () => {
    claimHost();
    join('g1');
    core.message('h1', j({ t: 'admit', guestId: 'guest001' }));
    const att = { id: 'g1', role: 'guest', guestId: 'guest001', admitted: true };
    expect(sent(core.closed('g1', att), 'h1')).toEqual([{ t: 'left', guestId: 'guest001' }]);
    expect(core.closed('g1', att)).toEqual([]);
    core.closed('h1');
    const at = core.state.hostGoneAt;
    clock += 5000;
    expect(core.closed('h1', { id: 'h1', role: 'host', claimed: true })).toEqual([]);
    expect(core.state.hostGoneAt).toBe(at);
  });

  it('does not start a ghost grace for a host closing after the room was stopped', () => {
    claimHost();
    core.message('h1', j({ t: 'close' }));
    core = make({ stored: undefined, sockets: [] });
    const fx = core.closed('h1', { id: 'h1', role: 'host', claimed: true });
    expect(has(fx, 'persist') || has(fx, 'setAlarm')).toBe(false);
  });

  it('persists the dropped flag when the host drop ends a pending handshake, and tells a reclaiming host', () => {
    claimHost();
    join('g1');
    const fx = core.closed('h1');
    const types = fx.map(e => e.type);
    const attach = fx.find(e => e.type === 'attach' && e.to === 'g1');
    expect(attach.attachment.dropped).toBe(true);
    expect(types.indexOf('attach')).toBeLessThan(types.indexOf('close'));
    core.open('h2', 'host');
    const back = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    expect(sent(back, 'h2')).toEqual([{ t: 'left', guestId: 'guest001' }]);
  });

  it('writes the dropped attachment before closing a timed-out guest', () => {
    claimHost();
    join('g1');
    clock += HANDSHAKE_TIMEOUT_MS;
    const fx = join('g2');
    const a = fx.findIndex(e => e.type === 'attach' && e.to === 'g1');
    const c = fx.findIndex(e => e.type === 'close' && e.to === 'g1');
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(c);
  });

  it('allows one host turn-refresh per interval', () => {
    claimHost();
    clock += HOST_TURN_REFRESH_INTERVAL_MS;
    expect(has(core.message('h1', j({ t: 'turn-refresh' })), 'turn')).toBe(true);
    clock += HOST_TURN_REFRESH_INTERVAL_MS - 1;
    const fx = core.message('h1', j({ t: 'turn-refresh' }));
    expect(has(fx, 'turn')).toBe(false);
    expect(sent(fx, 'h1')).toEqual([{ t: 'error', code: 'turn-limit' }]);
    clock += 1;
    expect(has(core.message('h1', j({ t: 'turn-refresh' })), 'turn')).toBe(true);
  });

  it('ignores to-host and turn from a dropped guest', () => {
    claimHost();
    join('g1');
    core.message('h1', j({ t: 'admit', guestId: 'guest001' }));
    core.message('h1', j({ t: 'reject', guestId: 'guest001', reason: 'password' }));
    expect(core.message('g1', j({ t: 'to-host', payload: { t: 'cand', c: 'x' } }))).toEqual([]);
    expect(core.message('g1', j({ t: 'turn' }))).toEqual([]);
  });
});

describe('state surviving hibernation', () => {
  const lastPersist = fx => fx.filter(e => e.type === 'persist').at(-1).state;
  const rebuild = (stored, sockets) => { clock += 11_000; core = make({ stored, sockets }); };

  it('keeps the host turn-refresh limit across a rebuild and across a reclaim', () => {
    const fx0 = claimHost();
    clock += HOST_TURN_REFRESH_INTERVAL_MS;
    const fx = core.message('h1', j({ t: 'turn-refresh' }));
    expect(has(fx, 'turn')).toBe(true);
    rebuild(lastPersist(fx), [{ id: 'h1', role: 'host', claimed: true }]);
    expect(sent(core.message('h1', j({ t: 'turn-refresh' })), 'h1')).toEqual([{ t: 'error', code: 'turn-limit' }]);
    // a reclaim stamps it too
    core.closed('h1');
    core.open('h2', 'host');
    const back = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    rebuild(lastPersist(back), [{ id: 'h2', role: 'host', claimed: true }]);
    expect(has(core.message('h2', j({ t: 'turn-refresh' })), 'turn')).toBe(false);
    expect(fx0.length).toBeGreaterThan(0);
  });

  it('tells a reclaiming host about guests dropped while it was away, across a rebuild', () => {
    claimHost();
    join('g1');
    const fx = core.closed('h1');
    rebuild(lastPersist(fx), []);
    core.open('h2', 'host');
    const back = core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 });
    expect(sent(back, 'h2')).toEqual([{ t: 'left', guestId: 'guest001' }]);
    expect(lastPersist(back).awayDrops).toEqual([]);
  });

  it('ignores a duplicate host close after a rebuild', () => {
    claimHost();
    const fx = core.closed('h1');
    const stored = lastPersist(fx);
    rebuild(stored, []);
    const again = core.closed('h1', { id: 'h1', role: 'host', claimed: true });
    expect(has(again, 'setAlarm') || has(again, 'persist')).toBe(false);
    expect(core.state.hostGoneAt).toBe(stored.hostGoneAt);
  });
});

describe('final fixes: repeated claims, malformed hashes, tombstones', () => {
  // The 2nd and 3rd frames count as invalid: MAX_INVALID_MESSAGES - 2 more invalid frames close the socket, one fewer does not.
  const expectInvalidCount = (id, counted) => {
    for (let i = 0; i < MAX_INVALID_MESSAGES - counted - 1; i += 1) expect(closes(core.message(id, '{"t":"nope"}'), id)).toEqual([]);
    expect(closes(core.message(id, '{"t":"nope"}'), id)).toEqual([CLOSE.INVALID]);
  };

  it('treats a claim or reclaim from the already-claimed host socket as invalid: one hello, one persist', () => {
    const fx = [...claimHost(), ...core.message('h1', j({ t: 'claim', hostToken: TOKEN }), { tokenHash: HASH1 }), ...core.message('h1', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 })];
    expect(fx.filter(e => e.type === 'hello')).toHaveLength(1);
    expect(fx.filter(e => e.type === 'persist')).toHaveLength(1);
    expect(sent(fx, 'h1')).toEqual([]);
    expectInvalidCount('h1', 2);
  });

  it('refuses a claim without a well-formed token hash as invalid, storing nothing', () => {
    core.open('h1', 'host');
    const bad = [undefined, null, 'hash1', HASH1.toUpperCase(), `${HASH1}0`, HASH1.slice(1), 42];
    const fx = bad.flatMap(tokenHash => core.message('h1', j({ t: 'claim', hostToken: TOKEN }), { tokenHash }));
    expect(fx.filter(e => e.type !== 'close')).toEqual([]);
    expect(core.state.tokenHash).toBe(null);
    expect(core.message('h1', j({ t: 'claim', hostToken: TOKEN }))).toEqual([]); // no extra at all
    expectInvalidCount('h1', bad.length + 1);
  });

  it('on close ends with a wipe, then the tombstone and its 30-day alarm', () => {
    claimHost();
    join('g1');
    clock += 5000;
    const endedAt = clock;
    const fx = core.message('h1', j({ t: 'close' }));
    expect(fx.slice(-2)).toEqual([{ type: 'persist', state: { closed: true, endedAt } }, { type: 'setAlarm', at: endedAt + ROOM_TOMBSTONE_MS }]);
    const types = fx.map(e => e.type);
    expect(types.indexOf('revokeTurn')).toBe(0);
    expect(types.indexOf('deleteAlarm')).toBeLessThan(types.indexOf('wipe'));
    expect(types.indexOf('wipe')).toBeLessThan(types.lastIndexOf('persist'));
    expect(closes(fx, 'h1')).toEqual([CLOSE.NORMAL]);
    expect(ROOM_TOMBSTONE_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it('leaves the same tombstone when the grace period runs out', () => {
    claimHost();
    core.closed('h1');
    clock += HOST_GRACE_MS;
    const fx = core.alarm();
    expect(fx.slice(-2)).toEqual([{ type: 'persist', state: { closed: true, endedAt: clock } }, { type: 'setAlarm', at: clock + ROOM_TOMBSTONE_MS }]);
  });

  it('refuses claim, reclaim and join on a core rebuilt from the tombstone', () => {
    claimHost();
    const tombstone = core.message('h1', j({ t: 'close' })).filter(e => e.type === 'persist').at(-1).state;
    clock += 60_000;
    core = make({ stored: tombstone, sockets: [] });
    for (const t of ['claim', 'reclaim']) {
      core.open(`${t}1`, 'host');
      const fx = core.message(`${t}1`, j({ t, hostToken: TOKEN }), { tokenHash: HASH2 });
      expect(sent(fx, `${t}1`)).toEqual([{ t: 'error', code: 'room-gone' }]);
      expect(closes(fx, `${t}1`)).toEqual([CLOSE.ENDED]);
      expect(has(fx, 'hello') || has(fx, 'persist')).toBe(false);
    }
    expect(sent(join('g1'), 'g1')).toEqual([{ t: 'ended' }]);
  });

  it('keeps the tombstone until it is due, then wipes it without a further alarm', () => {
    claimHost();
    const endedAt = clock;
    const tombstone = core.message('h1', j({ t: 'close' })).filter(e => e.type === 'persist').at(-1).state;
    core = make({ stored: tombstone, sockets: [] });
    clock = endedAt + ROOM_TOMBSTONE_MS - 1;
    const early = core.alarm();
    expect(early.some(e => ['wipe', 'revokeTurn', 'persist', 'deleteAlarm'].includes(e.type))).toBe(false);
    expect(early).toEqual([{ type: 'setAlarm', at: endedAt + ROOM_TOMBSTONE_MS }]);
    clock += 1;
    expect(core.alarm()).toEqual([{ type: 'wipe' }]);
    expect(core.alarm()).toEqual([{ type: 'wipe' }]); // a retried alarm wipes again, never re-arms
  });
});

describe('an ended room', () => {
  it('does nothing for frames racing Stop (no TURN, no storage), and still says it ended', () => {
    claimHost();
    join('g1');
    core.message('h1', j({ t: 'admit', guestId: 'guest001' }));
    core.message('h1', j({ t: 'close' }));
    // Frames already in flight on the sockets Stop is closing: no mint, no persist over the tombstone.
    clock += HOST_TURN_REFRESH_INTERVAL_MS;
    expect(core.message('h1', j({ t: 'turn-refresh' }))).toEqual([]);
    expect(core.message('g1', j({ t: 'turn' }))).toEqual([]);
    expect(core.message('g1', j({ t: 'to-host', payload: { t: 'cand', c: 'x' } }))).toEqual([]);
    expect(core.message('h1', j({ t: 'to', guestId: 'guest001', payload: { t: 'cand', c: 'x' } }))).toEqual([]);
    expect(core.state).toMatchObject({ closed: true, tokenHash: null, lastHostTurn: null });
    core.open('h2', 'host');
    expect(sent(core.message('h2', j({ t: 'reclaim', hostToken: TOKEN }), { tokenHash: HASH1 }), 'h2')).toEqual([{ t: 'error', code: 'room-gone' }]);
    expect(sent(join('g2'), 'g2')).toEqual([{ t: 'ended' }]);
  });
});
