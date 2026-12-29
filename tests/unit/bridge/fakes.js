// Test doubles for the guest's network: a WebSocket, an RTCPeerConnection
// with DataChannels, and a scripted host that answers the guest with the
// REAL CPace initiator so the handshake is the production one.
import { fromBase64url, toBase64url } from '@/bridge/bytes';
import { MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, confirmationKeys, startInitiator } from '@/bridge/cpace';
import { readSdpPayload } from '@/bridge/guest/frames';
import { iceUfrag, sdpMac, verifySdpMac } from '@/bridge/rtc';

export const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
export const PASSWORD = 'k7m2q9xd4tpew8hn';
export const HOST_SDP = 'v=0\r\no=host 1\r\na=fingerprint:sha-256 HH\r\n';
export const TURN_SERVERS = [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'gu', credential: 'gc' }];

/** Let queued messages and promise chains run (microtasks only, so fake timers do not block it). */
export async function flush(times = 50) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

export class FakeSocket extends EventTarget {
  static instances = [];
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closedWith = null;
    this.onSend = null;
    FakeSocket.instances.push(this);
  }
  send(text) {
    if (this.readyState !== 1) throw new Error('InvalidStateError');
    const msg = JSON.parse(text);
    this.sent.push(msg);
    queueMicrotask(() => this.onSend?.(msg));
  }
  close(code, reason) {
    if (this.readyState === 3) return;
    this.closedWith = { code, reason };
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  // test drivers
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  receive(msg) { this.dispatchEvent(new MessageEvent('message', { data: typeof msg === 'string' ? msg : JSON.stringify(msg) })); }
  drop() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

export class FakeChannel extends EventTarget {
  constructor(label, options) {
    super();
    this.label = label;
    this.options = options;
    this.readyState = 'connecting';
    this.sent = [];
  }
  send(data) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    this.sent.push(JSON.parse(data));
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
  open() { this.readyState = 'open'; this.dispatchEvent(new Event('open')); }
  receive(msg) { this.dispatchEvent(new MessageEvent('message', { data: typeof msg === 'string' ? msg : JSON.stringify(msg) })); }
}

export class FakePeer extends EventTarget {
  static instances = [];
  constructor(config) {
    super();
    this.config = config;
    this.channels = {};
    this.transceivers = [];
    this.connectionState = 'new';
    this.iceConnectionState = 'new';
    this.localDescription = null;
    this.remoteDescription = null;
    this.added = [];
    this.offers = 0;
    this.iceGeneration = 1;
    this.closed = false;
    this.ontrack = null;
    this.onicecandidate = null;
    this.stats = new Map();
    FakePeer.instances.push(this);
  }
  createDataChannel(label, options) {
    this.channels[label] = new FakeChannel(label, options);
    return this.channels[label];
  }
  addTransceiver(kind, init) { this.transceivers.push({ kind, init }); }
  async createOffer(options = {}) {
    this.offers += 1;
    // Like a browser: the same ICE credentials until an iceRestart offer brings new ones.
    if (options.iceRestart) this.iceGeneration += 1;
    return { type: 'offer', sdp: `v=0\r\no=guest ${this.offers}${options.iceRestart ? ' restart' : ''}\r\na=ice-ufrag:guest${this.iceGeneration}\r\na=fingerprint:sha-256 GG\r\n` };
  }
  async setLocalDescription(description) { this.localDescription = description; }
  async setRemoteDescription(description) {
    const first = !this.remoteDescription;
    this.remoteDescription = description;
    if (first) this.ontrack?.({ track: { kind: 'audio' }, streams: [{ id: 'remote-stream' }] });
  }
  async addIceCandidate(candidate) {
    if (!this.remoteDescription) throw new Error('InvalidStateError: no remote description');
    this.added.push(candidate);
  }
  getConfiguration() { return this.config; }
  setConfiguration(config) { this.config = config; }
  async getStats() { return this.stats; }
  close() {
    this.closed = true;
    this.connectionState = 'closed';
    for (const c of Object.values(this.channels)) c.close();
  }
  // test drivers
  emitCandidate(candidate) { this.onicecandidate?.({ candidate }); }
  setState(state) {
    this.connectionState = state;
    this.iceConnectionState = state === 'connected' ? 'connected' : state;
    this.dispatchEvent(new Event('connectionstatechange'));
    this.dispatchEvent(new Event('iceconnectionstatechange'));
  }
  setIce(state) {
    this.iceConnectionState = state;
    this.dispatchEvent(new Event('iceconnectionstatechange'));
  }
  setGathering(state) {
    this.iceGatheringState = state;
    this.dispatchEvent(new Event('icegatheringstatechange'));
  }
  connect() {
    this.setState('connected');
    for (const c of Object.values(this.channels)) c.open();
  }
}

/**
 * A host on the far side of a FakeSocket: answers join, cpace2, turn and
 * reoffer the way the real host does (every MAC bound to its message type; a
 * re-offer must bring a fresh ICE ufrag, else it is a replay and gets no
 * answer). Options:
 *   password      what the host shares (default PASSWORD)
 *   reject        a `rejected` frame to send instead of hello
 *   wrongRetry    retryAfter for a wrong password
 *   tamper        sign cpace3 with the guest's key (a forged answer)
 *   tamperReanswer  MAC the reanswer with the cpace3 label
 *   turnReply     the frame to answer `turn` with
 *   candidates    cand payloads sent right after cpace3
 */
export function createFakeHost({ password = PASSWORD, roomId = ROOM, guestId = 'guestA0001', reject, wrongRetry, tamper = false, tamperReanswer = false, turnReply, candidates = [] } = {}) {
  const host = { received: [], keys: null, transcript: null, remoteSdp: null };
  host.attach = socket => {
    socket.onSend = msg => {
      host.received.push(msg);
      if (msg.t === 'join') {
        if (reject) { socket.receive(reject); return; }
        socket.receive({ t: 'hello', version: 'v1', protocol: 1, guestId });
        host.cpace = startInitiator({ password, roomId });
        socket.receive({ t: 'from-host', payload: { t: 'cpace1', sid: toBase64url(host.cpace.sid), yHost: toBase64url(host.cpace.yHost) } });
      }
      if (msg.t === 'to-host' && msg.payload.t === 'cpace2') {
        const yGuest = fromBase64url(msg.payload.yGuest);
        host.keys = confirmationKeys(host.cpace.finish(yGuest));
        host.transcript = { sid: host.cpace.sid, yHost: host.cpace.yHost, yGuest };
        if (!verifySdpMac(host.keys.guestKey, MAC_LABEL_CPACE2, host.transcript, msg.payload.sdp, msg.payload.mac)) {
          socket.receive({ t: 'rejected', reason: 'password', ...(wrongRetry ? { retryAfter: wrongRetry } : {}) });
          return;
        }
        host.remoteSdp = msg.payload.sdp;
        socket.receive({ t: 'admitted' });
        const key = tamper ? host.keys.guestKey : host.keys.hostKey;
        socket.receive({ t: 'from-host', payload: { t: 'cpace3', sdp: HOST_SDP, mac: sdpMac(key, MAC_LABEL_CPACE3, host.transcript, HOST_SDP) } });
        for (const payload of candidates) socket.receive({ t: 'from-host', payload });
      }
      if (msg.t === 'turn') socket.receive(turnReply ?? { t: 'turn', iceServers: TURN_SERVERS });
      if (msg.t === 'to-host' && msg.payload.t === 'reoffer') {
        const ufrag = iceUfrag(msg.payload.sdp);
        const ok = readSdpPayload(msg.payload) && verifySdpMac(host.keys.guestKey, MAC_LABEL_REOFFER, host.transcript, msg.payload.sdp, msg.payload.mac)
          && ufrag !== null && ufrag !== iceUfrag(host.remoteSdp);
        if (!ok) return;
        host.remoteSdp = msg.payload.sdp;
        const sdp = `${HOST_SDP}a=restart\r\n`;
        socket.receive({ t: 'from-host', payload: { t: 'reanswer', sdp, mac: tamperReanswer ? sdpMac(host.keys.hostKey, MAC_LABEL_CPACE3, host.transcript, sdp) : sdpMac(host.keys.hostKey, MAC_LABEL_REANSWER, host.transcript, sdp) } });
      }
    };
  };
  return host;
}

/** An <audio> element double: play() resolves unless `refuse` names the error. */
export function fakeAudio({ refuse = null, fixedVolume = false } = {}) {
  const el = new EventTarget();
  const attrs = new Map();
  let volume = 1;
  Object.assign(el, {
    srcObject: null,
    loop: false,
    paused: true,
    plays: 0,
    refuse,
    play() {
      el.plays += 1;
      if (el.refuse) return Promise.reject(Object.assign(new Error(el.refuse), { name: el.refuse }));
      el.paused = false;
      return Promise.resolve();
    },
    pause() { el.paused = true; },
    load() {},
    getAttribute: name => (attrs.has(name) ? attrs.get(name) : null),
    removeAttribute: name => { attrs.delete(name); },
  });
  Object.defineProperty(el, 'src', { get: () => attrs.get('src') ?? '', set: v => { attrs.set('src', v); } });
  Object.defineProperty(el, 'volume', { get: () => volume, set: v => { if (!fixedVolume) volume = v; } });
  return el;
}

export function fakeMediaSession() {
  return {
    metadata: null,
    playbackState: 'none',
    handlers: {},
    positions: [],
    setActionHandler(action, fn) { this.handlers[action] = fn; },
    setPositionState(state) { this.positions.push(state); },
  };
}

export const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 16; Magic V3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36';
export const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';

/** navigator double with the APIs the guest page touches. */
export function fakeNav({ userAgent = ANDROID_UA, audioSession = true, wakeLock = true } = {}) {
  const nav = { userAgent, mediaSession: fakeMediaSession(), connection: new EventTarget() };
  if (audioSession) nav.audioSession = { type: 'auto' };
  if (wakeLock) {
    nav.wakeLock = {
      requests: 0,
      async request() {
        nav.wakeLock.requests += 1;
        const sentinel = new EventTarget();
        sentinel.release = async () => { sentinel.dispatchEvent(new Event('release')); };
        nav.wakeLock.held = sentinel;
        return sentinel;
      },
    };
  }
  return nav;
}

export class FakeMetadata {
  constructor(init) { Object.assign(this, init); }
}
