// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { toBase64url } from '@/bridge/bytes';
import { confirmationKeys, respond, startInitiator } from '@/bridge/cpace';
import {
  CAND_BATCH_MAX, CHANNELS, MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, createCandidateBatcher, createChannels,
  createRemoteCandidates, decodeCandidates, encodeCandidates, iceUfrag, mungeOpus, pathFromStats, rtcConfig, sdpMac, sendJson, verifySdpMac,
  waitForGathering,
} from '@/bridge/rtc';

const OFFER = [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63', 'a=recvonly',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1',
  'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', '',
].join('\r\n');
const cand = (n, mid = '0') => ({ candidate: `candidate:${n} 1 udp 2122260223 192.168.1.${n} 5000${n} typ host`, sdpMid: mid, sdpMLineIndex: 0 });

describe('data channels', () => {
  it('opens both negotiated: state unordered without retransmits (id 0), ctl reliable (id 1)', () => {
    expect(CHANNELS.state).toEqual({ label: 'state', id: 0, negotiated: true, ordered: false, maxRetransmits: 0 });
    expect(CHANNELS.ctl).toEqual({ label: 'ctl', id: 1, negotiated: true, ordered: true });
    const made = [];
    const channels = createChannels({ createDataChannel: (label, options) => { made.push([label, options]); return { label }; } });
    expect(channels).toEqual({ state: { label: 'state' }, ctl: { label: 'ctl' } });
    expect(made).toEqual([['state', { id: 0, negotiated: true, ordered: false, maxRetransmits: 0 }], ['ctl', { id: 1, negotiated: true, ordered: true }]]);
  });

  it('builds an ICE configuration with policy all', () => {
    expect(rtcConfig([{ urls: 'stun:x' }])).toEqual({ iceServers: [{ urls: 'stun:x' }], iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    expect(rtcConfig(undefined).iceServers).toEqual([]);
  });
});

describe('Opus munging', () => {
  it('replaces dtx and sets mono, 32 kbps and FEC on the opus fmtp line only', () => {
    const out = mungeOpus(OFFER);
    expect(out).toContain('a=fmtp:111 minptime=10;stereo=0;sprop-stereo=0;usedtx=0;useinbandfec=1;maxaveragebitrate=32000\r\n');
    expect(out).toContain('a=fmtp:63 111/111\r\n');
    expect(out.match(/usedtx/g)).toHaveLength(1);
    expect(out.split('\r\n')).toHaveLength(OFFER.split('\r\n').length);
  });

  it('adds an fmtp line when the offer has none, and leaves SDP without opus alone', () => {
    const bare = OFFER.replace('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\n', '');
    expect(mungeOpus(bare)).toContain('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=0;sprop-stereo=0;usedtx=0;useinbandfec=1;maxaveragebitrate=32000\r\n');
    const noOpus = 'v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n';
    expect(mungeOpus(noOpus)).toBe(noOpus);
  });

  it('is idempotent and never treats an inherited name as a parameter', () => {
    expect(mungeOpus(mungeOpus(OFFER))).toBe(mungeOpus(OFFER));
    expect(mungeOpus(OFFER.replace('minptime=10', 'constructor=1'))).toContain('a=fmtp:111 constructor=1;');
  });
});

describe('candidates in `cand` payloads', () => {
  it('encode and decode round-trip, at most 8 per payload', () => {
    const payload = encodeCandidates([cand(1), { ...cand(2), usernameFragment: 'x' }]);
    expect(payload).toEqual({ t: 'cand', candidates: [cand(1), cand(2)] });
    expect(decodeCandidates(JSON.parse(JSON.stringify(payload)))).toEqual([cand(1), cand(2)]);
    expect(encodeCandidates(Array.from({ length: 12 }, (_, i) => cand(i))).candidates).toHaveLength(CAND_BATCH_MAX);
  });

  it('decode refuses anything malformed with null, never an exception', () => {
    for (const junk of [
      null, [], {}, 'cand', { t: 'cand' }, { t: 'cand', candidates: 'x' }, { t: 'cand', candidates: [] },
      { t: 'cand', candidates: [{ candidate: 7 }] }, { t: 'cand', candidates: [cand(1)], extra: 1 }, { t: 'other', candidates: [cand(1)] },
      { t: 'cand', candidates: [{ ...cand(1), sdpMLineIndex: 1.5 }] }, { t: 'cand', candidates: [{ ...cand(1), sdpMid: 3 }] },
      { t: 'cand', candidates: [{ ...cand(1), x: 1 }] }, { t: 'cand', candidates: [null] },
      { t: 'cand', candidates: Array.from({ length: CAND_BATCH_MAX + 1 }, (_, i) => cand(i)) },
      { t: 'cand', candidates: [{ ...cand(1), candidate: `candidate:${'x'.repeat(600)}` }] },
    ]) expect(decodeCandidates(junk)).toBe(null);
    expect(decodeCandidates({ t: 'cand', candidates: [{ candidate: 'candidate:1', sdpMid: null, sdpMLineIndex: null }] })).toHaveLength(1);
  });

  it('the batcher sends one payload per window, at once when full, and what waits on flush and close', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const b = createCandidateBatcher({ send });
    b.add(cand(1));
    b.add(cand(2));
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenLastCalledWith({ t: 'cand', candidates: [cand(1), cand(2)] });
    b.add({ candidate: '', sdpMid: '0', sdpMLineIndex: 0 });
    for (let i = 3; i < 3 + CAND_BATCH_MAX; i += 1) b.add(cand(i));
    expect(send).toHaveBeenCalledTimes(2);
    b.add(cand(20));
    b.add(null);
    expect(send).toHaveBeenLastCalledWith({ t: 'cand', candidates: [cand(20)] });
    b.add(cand(21));
    b.close();
    expect(send).toHaveBeenLastCalledWith({ t: 'cand', candidates: [cand(21)] });
    b.add(cand(22));
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('a slower guest batcher (250 ms, as the guest page uses) waits its window', () => {
    vi.useFakeTimers();
    const sent = [];
    const b = createCandidateBatcher({ send: p => sent.push(p), delayMs: 250 });
    b.add(cand(1));
    vi.advanceTimersByTime(249);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(1);
  });

  it('remote candidates wait for the remote description and survive the browser refusing one', async () => {
    const pc = { remoteDescription: null, addIceCandidate: vi.fn(async c => { if (c.candidate.startsWith('candidate:9')) throw new Error('bad'); }) };
    const remote = createRemoteCandidates(pc);
    expect(remote.push({ t: 'cand', candidates: [cand(1), cand(9)] })).toBe(true);
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    pc.remoteDescription = { type: 'offer' };
    await remote.drain();
    expect(pc.addIceCandidate).toHaveBeenCalledTimes(2);
    remote.push({ t: 'cand', candidates: [cand(2)] });
    expect(pc.addIceCandidate).toHaveBeenLastCalledWith(cand(2));
    expect(remote.push({ t: 'cand', candidates: 'no' })).toBe(false);
  });
});

describe('gathering for DataChannel restarts', () => {
  it('resolves at completion or after the timeout', async () => {
    vi.useFakeTimers();
    const listeners = new Set();
    const pc = { iceGatheringState: 'gathering', addEventListener: (n, f) => listeners.add(f), removeEventListener: (n, f) => listeners.delete(f) };
    const done = waitForGathering(pc, 5000);
    pc.iceGatheringState = 'complete';
    listeners.forEach(f => f());
    await expect(done).resolves.toBe('complete');
    expect(listeners.size).toBe(0);
    pc.iceGatheringState = 'gathering';
    const late = waitForGathering(pc);
    vi.advanceTimersByTime(5000);
    await expect(late).resolves.toBe('timeout');
  });
});

describe('gathering after an ICE restart', () => {
  function fakePc(state) {
    const listeners = new Set();
    return {
      iceGatheringState: state, listeners,
      addEventListener: (n, f) => listeners.add(f), removeEventListener: (n, f) => listeners.delete(f),
      set(st) { this.iceGatheringState = st; [...listeners].forEach(f => f()); },
    };
  }

  it('does not trust a lingering "complete": waits for gathering, then complete', async () => {
    vi.useFakeTimers();
    const pc = fakePc('complete');
    let result;
    waitForGathering(pc, 5000, { afterRestart: true }).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(10);
    expect(result).toBeUndefined();
    pc.set('gathering');
    pc.set('complete');
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe('complete');
    expect(pc.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('accepts the lingering "complete" after 1 s when gathering never switches', async () => {
    vi.useFakeTimers();
    const pc = fakePc('complete');
    const done = waitForGathering(pc, 5000, { afterRestart: true });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toBe('complete');
    expect(pc.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('resolves at the cap when gathering never completes', async () => {
    vi.useFakeTimers();
    const pc = fakePc('complete');
    const done = waitForGathering(pc, 5000, { afterRestart: true });
    pc.set('gathering');
    await vi.advanceTimersByTimeAsync(5000);
    await expect(done).resolves.toBe('timeout');
    expect(pc.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

describe('SDP binding', () => {
  it('MACs an SDP over the CPace transcript with one direction’s key', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw' });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw', sid: host.sid, yHost: host.yHost });
    const keys = confirmationKeys(guest.isk);
    const transcript = { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest };
    const mac = sdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n');
    expect(mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', mac)).toBe(true);
    expect(verifySdpMac(keys.hostKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', mac)).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=1\r\n', mac)).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', '@@not base64url@@')).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', toBase64url(new Uint8Array(31)))).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, null, mac)).toBe(false);
  });

  it('binds the message type: cpace2 never verifies as reoffer, cpace3 never as reanswer, and an unknown label never verifies', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw' });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw', sid: host.sid, yHost: host.yHost });
    const keys = confirmationKeys(guest.isk);
    const transcript = { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest };
    const sdp = 'v=0\r\na=ice-ufrag:abcd\r\n';
    const offer = sdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, sdp);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, sdp, offer)).toBe(false);
    const answer = sdpMac(keys.hostKey, MAC_LABEL_CPACE3, transcript, sdp);
    expect(verifySdpMac(keys.hostKey, MAC_LABEL_REANSWER, transcript, sdp, answer)).toBe(false);
    expect(verifySdpMac(keys.hostKey, MAC_LABEL_CPACE3, transcript, sdp, answer)).toBe(true);
    // A transcript object that happens to carry a label of its own cannot override the one asked for.
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_REOFFER, { ...transcript, label: MAC_LABEL_CPACE2 }, sdp, offer)).toBe(false);
    expect(verifySdpMac(keys.guestKey, 'nope', transcript, sdp, offer)).toBe(false);
    expect(verifySdpMac(keys.guestKey, undefined, transcript, sdp, offer)).toBe(false);
  });
});

describe('ICE username fragment', () => {
  it('reads the session-level a=ice-ufrag, else the first media section’s, else null', () => {
    expect(iceUfrag('v=0\r\na=ice-ufrag:Ses1\r\nm=audio 9 x 111\r\na=ice-ufrag:Med1\r\n')).toBe('Ses1');
    expect(iceUfrag('v=0\r\nm=audio 9 x 111\r\na=ice-ufrag:Med1+/\r\na=ice-pwd:p\r\nm=application 9 x\r\na=ice-ufrag:Med2\r\n')).toBe('Med1+/');
    expect(iceUfrag('v=0\na=ice-ufrag:lf\n')).toBe('lf');
    expect(iceUfrag(OFFER)).toBe(null);
    expect(iceUfrag('v=0\r\na=ice-ufrag:\r\n')).toBe(null);
    expect(iceUfrag('v=0\r\nxa=ice-ufrag:no\r\n')).toBe(null);
    expect(iceUfrag(null)).toBe(null);
    expect(iceUfrag(undefined)).toBe(null);
  });
});

describe('path from stats', () => {
  const report = entries => new Map(entries.map(e => [e.id, e]));
  it('reads the selected pair through the transport and reports relay or direct', () => {
    const relay = report([
      { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
      { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.2404 },
      { id: 'L', type: 'local-candidate', candidateType: 'relay' }, { id: 'R', type: 'remote-candidate', candidateType: 'prflx' },
    ]);
    expect(pathFromStats(relay)).toEqual({ path: 'relay', rttMs: 240, local: 'relay', remote: 'prflx' });
    const direct = report([
      { id: 'P', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' },
      { id: 'L', type: 'local-candidate', candidateType: 'host' }, { id: 'R', type: 'remote-candidate', candidateType: 'srflx' },
    ]);
    expect(pathFromStats(direct)).toEqual({ path: 'direct', rttMs: null, local: 'host', remote: 'srflx' });
    expect(pathFromStats(new Map()).path).toBe(null);
  });
});

describe('sendJson', () => {
  it('sends only on an open channel and never more than 16 KB', () => {
    const ch = { readyState: 'open', send: vi.fn() };
    expect(sendJson(ch, { t: 'lease', holder: null })).toBe(true);
    expect(ch.send).toHaveBeenCalledWith('{"t":"lease","holder":null}');
    expect(sendJson({ readyState: 'connecting', send: vi.fn() }, { t: 'x' })).toBe(false);
    expect(sendJson(ch, { t: 'slots', pad: 'x'.repeat(17000) })).toBe(false);
    expect(sendJson(null, { t: 'x' })).toBe(false);
  });
});
