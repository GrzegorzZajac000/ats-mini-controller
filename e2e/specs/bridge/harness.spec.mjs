import { expect, test } from '../../support/bridge.mjs';
import { inboundAudio } from '../../support/rtcProbe.mjs';

// The harness on its own, without the app's bridge code: two browser contexts
// meet through the relay (the real RoomCore) and a plain WebRTC call carries
// the fake microphone. When a bridge spec fails and this one passes, look at
// the app, not at the harness.

const ROOM = 'HarnessRoomHarnessRoo0';

// Runs in the host page: claims ROOM, answers each guest's offer with the microphone.
function hostScript(room) {
  const h = { closeCodes: [], hello: null };
  window.__harness = h;
  const pcs = new Map();
  let chain = Promise.resolve();
  const micPromise = navigator.mediaDevices.getUserMedia({ audio: true });
  const connect = () => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/bridge/room/${room}?role=host`);
    ws.onclose = event => h.closeCodes.push(event.code);
    ws.onopen = () => ws.send(JSON.stringify({ t: h.hello ? 'reclaim' : 'claim', hostToken: 'h'.repeat(43) }));
    ws.onmessage = event => {
      const m = JSON.parse(event.data);
      chain = chain.then(async () => {
        if (m.t === 'hello') h.hello = m;
        if (m.t !== 'from') return;
        if (m.payload.t === 'cpace2') {
          const pc = new RTCPeerConnection({ iceServers: h.hello.iceServers });
          pcs.set(m.guestId, pc);
          pc.onicecandidate = e => { if (e.candidate) ws.send(JSON.stringify({ t: 'to', guestId: m.guestId, payload: { t: 'cand', candidates: [e.candidate.toJSON()] } })); };
          await pc.setRemoteDescription({ type: 'offer', sdp: m.payload.sdp });
          const mic = await micPromise;
          mic.getTracks().forEach(track => pc.addTrack(track, mic));
          ws.send(JSON.stringify({ t: 'admit', guestId: m.guestId }));
          await pc.setLocalDescription(await pc.createAnswer());
          ws.send(JSON.stringify({ t: 'to', guestId: m.guestId, payload: { t: 'cpace3', sdp: pc.localDescription.sdp } }));
        }
        if (m.payload.t === 'cand') for (const c of m.payload.candidates) await pcs.get(m.guestId).addIceCandidate(c);
      });
    };
  };
  h.reconnect = connect;
  connect();
}

// Runs in the guest page: joins ROOM, offers to receive audio and plays it, hangs up the socket once connected.
function guestScript(room) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.addTransceiver('audio', { direction: 'recvonly' });
  // Chrome computes the inbound audioLevel only for a track that is played out.
  pc.ontrack = event => {
    const audio = document.createElement('audio');
    audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    document.body.append(audio);
    audio.play();
  };
  const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/bridge/room/${room}?role=guest`);
  let chain = Promise.resolve();
  pc.onicecandidate = e => { if (e.candidate && ws.readyState === 1) ws.send(JSON.stringify({ t: 'to-host', payload: { t: 'cand', candidates: [e.candidate.toJSON()] } })); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'connected' && ws.readyState === 1) ws.close(1000, 'connected'); };
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', protocol: 1 }));
  ws.onmessage = event => {
    const m = JSON.parse(event.data);
    chain = chain.then(async () => {
      if (m.t === 'hello') {
        await pc.setLocalDescription(await pc.createOffer());
        ws.send(JSON.stringify({ t: 'to-host', payload: { t: 'cpace2', sdp: pc.localDescription.sdp } }));
      }
      if (m.t === 'from-host' && m.payload.t === 'cpace3') await pc.setRemoteDescription({ type: 'answer', sdp: m.payload.sdp });
      if (m.t === 'from-host' && m.payload.t === 'cand') for (const c of m.payload.candidates) await pc.addIceCandidate(c);
    });
  };
}

test.describe('bridge e2e harness', () => {
  test('two contexts meet through the relay and the fake microphone reaches the guest', async ({ page, relay, guest }) => {
    await page.goto('/en/privacy-policy');
    await page.evaluate(hostScript, ROOM);
    await expect.poll(() => page.evaluate(() => window.__harness.hello?.version ?? null)).toBe('e2e-1');
    expect(await page.evaluate(() => navigator.userAgentData?.mobile)).toBe(false);

    await guest.page.goto('/en/privacy-policy');
    expect(await guest.page.evaluate(() => navigator.userAgentData?.mobile)).toBe(true);
    await guest.page.evaluate(guestScript, ROOM);
    await expect.poll(async () => (await inboundAudio(guest.page))?.bytesReceived ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
    // The tone, not silence: the level is well above zero.
    await expect.poll(async () => (await inboundAudio(guest.page))?.audioLevel ?? 0).toBeGreaterThan(0.05);
    // Connected, the guest hangs up its socket (1000) and the room tells the host.
    await expect.poll(() => relay.log.filter(e => e.dir === 'close' && e.role === 'guest').map(e => `${e.by}:${e.code}`)).toEqual(['page:1000']);
    expect(relay.frames('out', 'left')).toHaveLength(1);

    // A deploy that drops the socket: the page sees 1006, its reclaim gets the new version.
    relay.redeploy({ version: 'e2e-2', drop: true });
    await expect.poll(() => page.evaluate(() => window.__harness.closeCodes)).toEqual([1006]);
    await page.evaluate(() => window.__harness.reconnect());
    await expect.poll(() => page.evaluate(() => window.__harness.hello.version)).toBe('e2e-2');
    // The call itself never noticed.
    const before = (await inboundAudio(guest.page)).bytesReceived;
    await expect.poll(async () => (await inboundAudio(guest.page)).bytesReceived).toBeGreaterThan(before);
  });
});

// The guest's guards are as strict as the host's (see e2e/specs/meta): these
// are expected to fail, so Playwright reports an error only if a guard stopped working.
test.describe('bridge guest guards', () => {
  test('an /api request a guest page makes unmocked fails the test', async ({ guest }) => {
    test.fail();
    await guest.page.goto('/en/privacy-policy');
    await guest.page.evaluate(() => fetch('/api/solar').catch(() => {}));
  });

  test('a console.error on a guest page fails the test', async ({ guest }) => {
    test.fail();
    await guest.page.goto('/en/privacy-policy');
    await guest.page.evaluate(() => console.error('e2e guest guard test'));
  });

  test('a request to another host from a guest page fails the test', async ({ guest }) => {
    test.fail();
    await guest.page.goto('/en/privacy-policy');
    await guest.page.evaluate(() => fetch('https://example.com/').catch(() => {}));
  });
});
