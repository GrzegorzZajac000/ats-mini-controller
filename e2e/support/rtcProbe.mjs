// In-page probes for the remote bridge specs. They watch what the app does
// and change nothing: installed with addInitScript, so they are in place
// before any app script runs.
//   - Every RTCPeerConnection and RTCDataChannel the page creates (a subclass
//     that records instances and otherwise is the browser's own), so a spec
//     can read getStats() and send a hand-made message down the `ctl` channel,
//     as a modified guest page could (host-side enforcement, spec section 3).
//   - Every navigator.mediaSession.setPositionState call (spec section 5).
// Two switches, off unless a spec turns them on, stand in for what a test
// cannot otherwise produce:
//   - blockIce: remote candidates are dropped (SDP lines and trickled ones),
//     a network where no path works (with the relay holding the page's own
//     candidates, ICE can never connect);
//   - refusePlay: the remote stream's <audio> (data-testid="remote-audio")
//     refuses play(), as a browser without a user gesture does.
function probeScript() {
  if (window.__bridgeProbe) return;
  const probe = { pcs: [], channels: [], positionStates: [], blockIce: false, refusePlay: false };
  window.__bridgeProbe = probe;
  const Native = window.RTCPeerConnection;
  if (Native) {
    window.RTCPeerConnection = class extends Native {
      constructor(...args) {
        super(...args);
        probe.pcs.push(this);
        this.addEventListener('datachannel', event => probe.channels.push(event.channel));
      }

      createDataChannel(...args) {
        const channel = super.createDataChannel(...args);
        probe.channels.push(channel);
        return channel;
      }

      setRemoteDescription(description) {
        if (!probe.blockIce || !description?.sdp) return super.setRemoteDescription(description);
        const sdp = description.sdp.split('\r\n').filter(line => !line.startsWith('a=candidate:')).join('\r\n');
        return super.setRemoteDescription({ type: description.type, sdp });
      }

      addIceCandidate(candidate) {
        return probe.blockIce ? Promise.resolve() : super.addIceCandidate(candidate);
      }
    };
  }
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function play() {
    if (probe.refusePlay && this.dataset?.testid === 'remote-audio') {
      return Promise.reject(new DOMException('Refused by the e2e probe', 'NotAllowedError'));
    }
    return nativePlay.call(this);
  };
  const session = navigator.mediaSession;
  if (session?.setPositionState) {
    const native = session.setPositionState.bind(session);
    session.setPositionState = state => {
      probe.positionStates.push(state === undefined ? null : { ...state });
      return native(state);
    };
  }
}

export const installRtcProbe = target => target.addInitScript(probeScript);

/** Inbound audio of the newest connected peer connection: { bytesReceived, packetsReceived, audioLevel } or null. */
export const inboundAudio = page => page.evaluate(async () => {
  for (const pc of [...window.__bridgeProbe.pcs].reverse()) {
    if (pc.connectionState !== 'connected') continue;
    for (const s of (await pc.getStats()).values()) {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') return { bytesReceived: s.bytesReceived ?? 0, packetsReceived: s.packetsReceived ?? 0, audioLevel: s.audioLevel ?? 0 };
    }
  }
  return null;
});

/** Sends `msg` down the newest open `ctl` channel; resolves with the host's `result` for msg.id, or null after timeoutMs. */
export const sendCtl = (page, msg, { timeoutMs = 5000 } = {}) => page.evaluate(([m, wait]) => new Promise(resolve => {
  const ctl = window.__bridgeProbe.channels.filter(c => c.label === 'ctl' && c.readyState === 'open').at(-1);
  if (!ctl) { resolve(null); return; }
  const done = value => { clearTimeout(timer); ctl.removeEventListener('message', onMessage); resolve(value); };
  const timer = setTimeout(() => done(null), wait);
  function onMessage(event) {
    let reply;
    try { reply = JSON.parse(event.data); } catch { return; }
    if (reply?.t === 'result' && reply.id === m.id) done(reply);
  }
  ctl.addEventListener('message', onMessage);
  ctl.send(JSON.stringify(m));
}), [msg, timeoutMs]);

/** Closes the newest open `ctl` channel from this side: the link is gone as far as the page is concerned. */
export const closeCtl = page => page.evaluate(() => {
  const ctl = window.__bridgeProbe.channels.filter(c => c.label === 'ctl' && c.readyState === 'open').at(-1);
  ctl?.close();
  return Boolean(ctl);
});

/** Every setPositionState argument so far. */
export const positionStates = page => page.evaluate(() => window.__bridgeProbe.positionStates);

/** Turns the probe's blockIce switch on or off (before the join it should affect). */
export const blockIce = (page, on = true) => page.evaluate(value => { window.__bridgeProbe.blockIce = value; }, on);

/** Turns the probe's refusePlay switch on or off. */
export const refusePlay = (page, on = true) => page.evaluate(value => { window.__bridgeProbe.refusePlay = value; }, on);
