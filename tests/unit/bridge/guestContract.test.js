// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, confirmationKeys, respond, startInitiator,
} from '@/bridge/cpace';
import { validateHostCtl, validateState } from '@/bridge/messages';
import {
  CHANNELS, createCandidateBatcher, createChannels, decodeCandidates, encodeCandidates, iceUfrag, sdpMac, verifySdpMac, waitForGathering,
} from '@/bridge/rtc';

// What the guest takes from the host's side of the wire. If any of these
// fails, the shared helper or the validators differ from what the guest
// assumes: reconcile the two sides, do not edit the expectations to make
// them pass.

afterEach(() => vi.useRealTimers());

describe('the WebRTC helper shared with the host', () => {
  it('opens both DataChannels negotiated, state unordered without retransmits, ctl reliable', () => {
    expect(CHANNELS.state).toEqual({ label: 'state', id: 0, negotiated: true, ordered: false, maxRetransmits: 0 });
    expect(CHANNELS.ctl).toEqual({ label: 'ctl', id: 1, negotiated: true, ordered: true });
    const made = [];
    const channels = createChannels({ createDataChannel: (label, options) => { made.push([label, options]); return { label }; } });
    expect(channels).toEqual({ state: { label: 'state' }, ctl: { label: 'ctl' } });
    expect(made).toEqual([['state', { id: 0, negotiated: true, ordered: false, maxRetransmits: 0 }], ['ctl', { id: 1, negotiated: true, ordered: true }]]);
  });

  it('carries candidates in `cand` payloads and refuses malformed ones', () => {
    const payload = encodeCandidates([{ candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 }]);
    expect(payload.t).toBe('cand');
    expect(decodeCandidates(JSON.parse(JSON.stringify(payload)))).toEqual([{ candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 }]);
    for (const junk of [null, {}, { t: 'cand', candidates: 'x' }, { t: 'cand', candidates: [{ candidate: 7 }] }]) expect(decodeCandidates(junk)).toBe(null);
  });

  it('batches candidates (the guest socket may send 5 frames/s) and flushes on demand', () => {
    vi.useFakeTimers();
    const sent = [];
    const batcher = createCandidateBatcher({ send: p => sent.push(p), delayMs: 250 });
    batcher.add({ candidate: 'a', sdpMid: '0', sdpMLineIndex: 0 });
    batcher.add({ candidate: 'b', sdpMid: '0', sdpMLineIndex: 0 });
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(sent).toHaveLength(1);
    batcher.add({ candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 });
    batcher.flush();
    expect(sent.map(p => p.candidates.length)).toEqual([2, 1]);
  });

  it('MACs an SDP over the CPace transcript with one direction’s key, bound to its message type', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw' });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId: 'Usxh8pRpCcE4iSik0cXOTw', sid: host.sid, yHost: host.yHost });
    const keys = confirmationKeys(guest.isk);
    const transcript = { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest };
    expect([MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REOFFER, MAC_LABEL_REANSWER]).toEqual(['cpace2', 'cpace3', 'reoffer', 'reanswer']);
    const mac = sdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n');
    expect(mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', mac)).toBe(true);
    expect(verifySdpMac(keys.hostKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', mac)).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=1\r\n', mac)).toBe(false);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, 'v=0\r\n', '@@not base64url@@')).toBe(false);
    // The label is part of the MAC: the room cannot pass a cpace2 off as a
    // reoffer, or a cpace3 as a reanswer (spec section 6, amended 2026-10-04).
    const sdp = 'v=0\r\na=ice-ufrag:Ab12\r\n';
    for (const [key, made, other] of [
      [keys.guestKey, MAC_LABEL_CPACE2, MAC_LABEL_REOFFER], [keys.guestKey, MAC_LABEL_REOFFER, MAC_LABEL_CPACE2],
      [keys.hostKey, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER], [keys.hostKey, MAC_LABEL_REANSWER, MAC_LABEL_CPACE3],
    ]) {
      const tag = sdpMac(key, made, transcript, sdp);
      expect(verifySdpMac(key, made, transcript, sdp, tag), made).toBe(true);
      expect(verifySdpMac(key, other, transcript, sdp, tag), `${made} as ${other}`).toBe(false);
    }
  });

  it('reads the ICE ufrag that every re-offer must change', () => {
    expect(iceUfrag('v=0\r\na=ice-ufrag:Ab12\r\na=ice-pwd:x\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:Ab12\r\n')).toBe('Ab12');
    expect(iceUfrag('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:Cd34\r\n')).toBe('Cd34');
    expect(iceUfrag('v=0\r\n')).toBe(null);
  });

  it('does not trust a “complete” gathering state right after a restart (the ctl restart waits with it)', async () => {
    vi.useFakeTimers();
    const listeners = new Set();
    const pc = { iceGatheringState: 'complete', addEventListener: (n, f) => listeners.add(f), removeEventListener: (n, f) => listeners.delete(f) };
    const fire = state => { pc.iceGatheringState = state; [...listeners].forEach(f => f()); };
    let result = null;
    waitForGathering(pc, 5000, { afterRestart: true }).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(10);
    expect(result).toBe(null);
    fire('gathering');
    fire('complete');
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe('complete');
    expect(listeners.size).toBe(0);
  });
});

describe('the host’s messages the guest must accept', () => {
  it('a real status frame: step and bandwidth are the firmware’s strings ("5k", "4.0k")', () => {
    const state = { t: 'state', seq: 1, frequencyHz: 9580000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: 18 };
    expect(validateState(JSON.stringify(state))).toEqual({ ok: true, msg: state });
  });

  it('a request to restart ICE over the ctl channel (the host renewed its TURN credentials)', () => {
    expect(validateHostCtl(JSON.stringify({ t: 'notice', kind: 'iceRestart' })).ok).toBe(true);
  });
});
