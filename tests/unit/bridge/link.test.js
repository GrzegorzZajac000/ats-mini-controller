// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, confirmationKeys, respond, startInitiator } from '@/bridge/cpace';
import { GATHER_CAP_MS, NETWORK_WINDOW_MS, readLinkStats, restartIceOverCtl, watchLink } from '@/bridge/guest/link';
import { iceUfrag, sdpMac, verifySdpMac } from '@/bridge/rtc';
import { FakePeer, PASSWORD, ROOM, flush } from './fakes';

const peerWithStats = entries => {
  const pc = new FakePeer({});
  pc.stats = new Map(entries.map(e => [e.id, e]));
  return pc;
};
const pairStats = ({ local = 'prflx', remote = 'relay', rtt = 0.12, jbDelay = 0, jbEmitted = 0 } = {}) => [
  { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
  { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: rtt },
  { id: 'L', type: 'local-candidate', candidateType: local },
  { id: 'R', type: 'remote-candidate', candidateType: remote },
  { id: 'I', type: 'inbound-rtp', kind: 'audio', jitterBufferDelay: jbDelay, jitterBufferEmittedCount: jbEmitted },
];

describe('link stats', () => {
  it('names the path and estimates the one-way delay from rtt/2 and the jitter buffer', async () => {
    const first = await readLinkStats(peerWithStats(pairStats({ jbDelay: 10, jbEmitted: 100 })));
    expect(first).toMatchObject({ path: 'relay', ownRelay: false, rttMs: 120, jitterMs: 100, delayMs: 160 });
    const second = await readLinkStats(peerWithStats(pairStats({ jbDelay: 22, jbEmitted: 200 })), first);
    expect(second.jitterMs).toBe(120);
    expect((await readLinkStats(peerWithStats(pairStats({ local: 'host', remote: 'srflx' })))).path).toBe('direct');
    expect((await readLinkStats(peerWithStats(pairStats({ local: 'relay', remote: 'srflx' })))).ownRelay).toBe(true);
  });

  it('says nothing about a path it cannot see, and survives a failing getStats', async () => {
    expect((await readLinkStats(peerWithStats([]))).path).toBe(null);
    const broken = new FakePeer({});
    broken.getStats = async () => { throw new Error('closed'); };
    expect(await readLinkStats(broken)).toBe(null);
  });
});

describe('watching the link', () => {
  const setup = () => {
    const pc = new FakePeer({});
    const channels = { state: pc.createDataChannel('state'), ctl: pc.createDataChannel('ctl') };
    pc.connect();
    const win = new EventTarget();
    const nav = { connection: new EventTarget() };
    const lost = [];
    let clock = 0;
    const dispose = watchLink({ pc, channels, win, nav, now: () => clock, onLost: r => lost.push(r) });
    return { pc, channels, win, nav, lost, dispose, tick: ms => { clock += ms; } };
  };

  it('waits out a plain disconnect, gives up on failure', () => {
    const s = setup();
    s.pc.setIce('disconnected');
    expect(s.lost).toEqual([]);
    s.pc.setState('failed');
    expect(s.lost).toEqual(['failed']);
  });

  it('re-joins at once when a network change meets a disconnect, in either order', () => {
    const a = setup();
    a.nav.connection.type = 'wifi';
    a.nav.connection.dispatchEvent(new Event('change'));
    a.pc.setIce('disconnected');
    a.nav.connection.type = 'cellular';
    a.nav.connection.dispatchEvent(new Event('change'));
    expect(a.lost).toEqual(['network']);
    const b = setup();
    b.win.dispatchEvent(new Event('offline'));
    b.tick(9000);
    b.pc.setIce('disconnected');
    expect(b.lost).toEqual(['network']);
    const c = setup();
    c.win.dispatchEvent(new Event('online'));
    c.tick(NETWORK_WINDOW_MS);
    c.pc.setIce('disconnected');
    expect(c.lost).toEqual([]);
  });

  it('counts a navigator.connection change only when the connection type changed', () => {
    const a = setup();
    a.nav.connection.type = 'wifi';
    a.nav.connection.dispatchEvent(new Event('change')); // the first sighting of a type: nothing to compare yet
    a.pc.setIce('disconnected');
    a.nav.connection.dispatchEvent(new Event('change')); // same type (effectiveType or rtt moved)
    expect(a.lost).toEqual([]);
    a.nav.connection.type = 'cellular';
    a.nav.connection.dispatchEvent(new Event('change'));
    expect(a.lost).toEqual(['network']);
    const b = setup();
    b.nav.connection.type = 'wifi';
    b.nav.connection.dispatchEvent(new Event('change'));
    b.nav.connection.type = 'cellular';
    b.nav.connection.dispatchEvent(new Event('change'));
    b.pc.setIce('disconnected');
    expect(b.lost).toEqual(['network']);
    const c = setup(); // no type at all, or 'unknown': ignored
    c.pc.setIce('disconnected');
    c.nav.connection.dispatchEvent(new Event('change'));
    c.nav.connection.type = 'unknown';
    c.nav.connection.dispatchEvent(new Event('change'));
    expect(c.lost).toEqual([]);
  });

  it('reports a loss that already happened when the watch starts, once', () => {
    const pc = new FakePeer({});
    const channels = { state: pc.createDataChannel('state'), ctl: pc.createDataChannel('ctl') };
    pc.setState('failed');
    const lost = [];
    watchLink({ pc, channels, win: new EventTarget(), nav: { connection: new EventTarget() }, onLost: r => lost.push(r) });
    expect(lost).toEqual(['failed']);
    const pc2 = new FakePeer({});
    const ch2 = { state: pc2.createDataChannel('state'), ctl: pc2.createDataChannel('ctl') };
    pc2.connect();
    ch2.ctl.close();
    const lost2 = [];
    watchLink({ pc: pc2, channels: ch2, win: new EventTarget(), nav: { connection: new EventTarget() }, onLost: r => lost2.push(r) });
    pc2.setState('failed');
    expect(lost2).toEqual(['closed']);
  });

  it('removes every listener it added, after a loss and after dispose', () => {
    const run = end => {
      const pc = new FakePeer({});
      const channels = { state: pc.createDataChannel('state'), ctl: pc.createDataChannel('ctl') };
      pc.connect();
      const win = new EventTarget();
      const nav = { connection: new EventTarget() };
      const targets = [pc, channels.ctl, win, nav.connection];
      const live = new Map(targets.map(t => [t, new Set()]));
      for (const t of targets) {
        const add = t.addEventListener.bind(t);
        const remove = t.removeEventListener.bind(t);
        t.addEventListener = (type, fn) => { live.get(t).add(`${type}`); add(type, fn); };
        t.removeEventListener = (type, fn) => { live.get(t).delete(`${type}`); remove(type, fn); };
      }
      const dispose = watchLink({ pc, channels, win, nav, onLost: () => {} });
      expect([...live.values()].every(s => s.size > 0)).toBe(true);
      end(pc, dispose);
      for (const s of live.values()) expect([...s]).toEqual([]);
    };
    run(pc => pc.setState('failed'));
    run((pc, dispose) => dispose());
  });

  it('notices the host going away through the ctl channel, reports once and stops listening', () => {
    const s = setup();
    s.channels.ctl.close();
    s.pc.setState('failed');
    expect(s.lost).toEqual(['closed']);
    const t = setup();
    t.dispose();
    t.pc.setState('failed');
    expect(t.lost).toEqual([]);
  });
});

describe('ICE restart over the ctl channel', () => {
  const keysFor = () => {
    const host = startInitiator({ password: PASSWORD, roomId: ROOM });
    const guest = respond({ password: PASSWORD, roomId: ROOM, sid: host.sid, yHost: host.yHost });
    const transcript = { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest };
    return { keys: confirmationKeys(guest.isk), transcript };
  };

  it('sends a MAC’d re-offer with a fresh ICE ufrag and applies a re-answer only when the host key signed it', async () => {
    const { keys, transcript } = keysFor();
    const pc = new FakePeer({});
    const first = await pc.createOffer();
    await pc.setLocalDescription(first);
    pc.iceGatheringState = 'gathering';
    const sent = [];
    const answer = { sdp: 'v=0\r\no=host 2\r\n', mac: sdpMac(keys.hostKey, MAC_LABEL_REANSWER, transcript, 'v=0\r\no=host 2\r\n') };
    const done = restartIceOverCtl({ pc, send: m => { sent.push(m); return true; }, nextReanswer: async () => answer, keys, transcript });
    await flush();
    pc.setGathering('complete');
    expect(await done).toBe(true);
    expect(sent[0]).toEqual({ t: 'reoffer', sdp: expect.stringContaining('restart'), mac: sdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, sent[0].sdp) });
    expect(iceUfrag(sent[0].sdp)).not.toBe(null);
    expect(iceUfrag(sent[0].sdp)).not.toBe(iceUfrag(first.sdp));
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: answer.sdp });
  });

  it('refuses at once an offer whose ICE ufrag is missing or not fresh, sending nothing', async () => {
    const { keys, transcript } = keysFor();
    const same = new FakePeer({});
    const first = await same.createOffer();
    await same.setLocalDescription(first);
    same.createOffer = async () => first; // a browser that ignored iceRestart
    const sent = [];
    expect(await restartIceOverCtl({ pc: same, send: m => { sent.push(m); return true; }, nextReanswer: async () => null, keys, transcript })).toBe(false);
    const none = new FakePeer({});
    none.createOffer = async () => ({ type: 'offer', sdp: 'v=0\r\n' });
    expect(await restartIceOverCtl({ pc: none, send: m => { sent.push(m); return true; }, nextReanswer: async () => null, keys, transcript })).toBe(false);
    expect(sent).toEqual([]);
    expect(none.localDescription ?? null).toBe(null);
  });

  it('rolls back on a forged, relabelled or missing re-answer and keeps the old path', async () => {
    vi.useFakeTimers();
    const { keys, transcript } = keysFor();
    const pc = new FakePeer({});
    pc.iceGatheringState = 'complete';
    pc.signalingState = 'have-local-offer';
    const rollback = vi.spyOn(pc, 'setLocalDescription');
    // A 'complete' left over from the last gathering: the wait accepts it after 1 s, inside the cap.
    const restart = async (send, answer) => {
      const done = restartIceOverCtl({ pc, send, nextReanswer: async () => answer, keys, transcript });
      await vi.advanceTimersByTimeAsync(GATHER_CAP_MS);
      return done;
    };
    const forged = { sdp: 'v=0', mac: sdpMac(keys.guestKey, MAC_LABEL_REANSWER, transcript, 'v=0') };
    expect(await restart(() => true, forged)).toBe(false);
    expect(rollback).toHaveBeenLastCalledWith({ type: 'rollback' });
    // The host's own key, but the MAC of its first answer: never a re-answer.
    const relabelled = { sdp: 'v=0', mac: sdpMac(keys.hostKey, MAC_LABEL_CPACE3, transcript, 'v=0') };
    expect(await restart(() => true, relabelled)).toBe(false);
    expect(pc.remoteDescription).toBe(null);
    expect(await restart(() => false, forged)).toBe(false);
  });

  it('waits for gathering, but never longer than the cap', async () => {
    vi.useFakeTimers();
    const { keys, transcript } = keysFor();
    const pc = new FakePeer({});
    pc.iceGatheringState = 'gathering';
    const sent = [];
    const p = restartIceOverCtl({ pc, send: m => { sent.push(m); return true; }, nextReanswer: async () => null, keys, transcript, gatherMs: 5000 });
    await vi.advanceTimersByTimeAsync(4999);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(1);
    expect(await p).toBe(false);
  });

  it('does not trust a “complete” left over from the last gathering: the re-offer carries what the restart gathered', async () => {
    const { keys, transcript } = keysFor();
    const pc = new FakePeer({});
    // Chrome may still report 'complete' right after the restart's setLocalDescription.
    pc.iceGatheringState = 'complete';
    const sent = [];
    const done = restartIceOverCtl({ pc, send: m => { sent.push(m); return true; }, nextReanswer: async () => null, keys, transcript });
    await flush();
    expect(sent).toEqual([]);
    pc.setGathering('gathering');
    pc.localDescription = { type: 'offer', sdp: `${pc.localDescription.sdp}a=candidate:1 1 udp 1 203.0.113.7 3478 typ relay\r\n` };
    pc.setGathering('complete');
    expect(await done).toBe(false);
    expect(sent[0].sdp).toContain('typ relay');
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, sent[0].sdp, sent[0].mac)).toBe(true);
  });

  it('stops when the peer connection closed while gathering: nothing is sent', async () => {
    const { keys, transcript } = keysFor();
    const pc = new FakePeer({});
    pc.iceGatheringState = 'gathering';
    const sent = [];
    const done = restartIceOverCtl({ pc, send: m => { sent.push(m); return true; }, nextReanswer: async () => null, keys, transcript });
    await flush();
    pc.close();
    pc.setGathering('complete');
    expect(await done).toBe(false);
    expect(sent).toEqual([]);
  });

  afterEach(() => vi.useRealTimers());
});
