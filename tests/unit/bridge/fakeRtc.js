// A minimal RTCPeerConnection for the host bridge tests: records what the
// code under test does and lets the test drive the connection's events.
export class FakeChannel {
  constructor(label, options) {
    this.label = label;
    this.options = options;
    this.readyState = 'connecting';
    this.sent = [];
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { if (this.readyState === 'closed') return; this.readyState = 'closed'; this.onclose?.(); }
  open() { this.readyState = 'open'; this.onopen?.(); }
  receive(msg) { this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) }); }
}

export class FakePeerConnection {
  static instances = [];
  static answers = 0;
  constructor(config) {
    this.config = config;
    this.connectionState = 'new';
    this.iceGatheringState = 'new';
    this.remoteDescription = null;
    this.localDescription = null;
    this.channels = {};
    this.candidates = [];
    this.listeners = new Map();
    this.closed = false;
    this.stats = new Map();
    FakePeerConnection.instances.push(this);
  }
  createDataChannel(label, options) { const ch = new FakeChannel(label, options); this.channels[label] = ch; return ch; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  addTrack(track, stream) {
    const sender = { track, stream, replaceTrack: async next => { sender.track = next; } };
    this.sender = sender;
    return sender;
  }
  async createAnswer() { FakePeerConnection.answers += 1; return { type: 'answer', sdp: `v=0\r\na=answer:${FakePeerConnection.answers}\r\n` }; }
  async setLocalDescription(description) {
    this.localDescription = description;
    // Like a browser after a restart: 'complete' lingers, the switch to
    // 'gathering' arrives asynchronously, and the test finishes gathering.
    if (this.iceGatheringState === 'complete' && this.flipOnSld !== false) {
      setTimeout(() => { this.iceGatheringState = 'gathering'; this.dispatch('icegatheringstatechange'); }, 0);
    }
  }
  dispatch(name) { for (const [fn, n] of [...this.listeners]) if (n === name) fn(); }
  finishGathering() { this.iceGatheringState = 'complete'; this.dispatch('icegatheringstatechange'); }
  async addIceCandidate(candidate) { this.candidates.push(candidate); }
  setConfiguration(config) { this.config = config; }
  getConfiguration() { return this.config; }
  addEventListener(name, fn) { this.listeners.set(fn, name); }
  removeEventListener(name, fn) { this.listeners.delete(fn); }
  async getStats() { return this.stats; }
  close() { this.closed = true; this.connectionState = 'closed'; }
  // Test drivers
  localCandidate(candidate) { this.onicecandidate?.({ candidate }); }
  connect() {
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
    this.channels.ctl.open();
    this.channels.state.open();
  }
  fail() { this.connectionState = 'failed'; this.onconnectionstatechange?.(); }
}

export const OFFER_SDP = [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=recvonly', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=fingerprint:sha-256 AA:BB', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', '',
].join('\r\n');

export const hostCandidate = n => ({ candidate: `candidate:${n} 1 udp 1 203.0.113.${n} 3478 typ relay`, sdpMid: '0', sdpMLineIndex: 0 });
