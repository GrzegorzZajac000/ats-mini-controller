// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const valid = (over = {}) => ({
  kind: 'error', code: 'TypeError', message: 'x is not a function', stack: 'TypeError: x\n    at a (b.js:1:1)',
  route: 'https://site.test/en', build: 'a1b2c3d', browser: 'chrome', ...over,
});
const request = (body, { headers = {}, raw } = {}) => new Request('https://site.test/api/client-error', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw ?? JSON.stringify(body),
});
let log;
beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => log.mockRestore());

describe('POST /api/client-error', () => {
  it('answers 204 with no body and writes exactly one structured console.log', async () => {
    const res = await POST(request(valid()));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe('[client-error]');
    expect(JSON.parse(log.mock.calls[0][1])).toMatchObject({ kind: 'error', code: 'TypeError', build: 'a1b2c3d' });
  });

  it('logs only the known fields, never IP or user agent, and device fields only when given', async () => {
    await POST(request(valid({ extra: 'nope', transport: 'usb', vid_pid: 'usb:1:2', firmware: 'official' }), {
      headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'UA-SECRET', 'x-forwarded-for': '198.51.100.1' },
    }));
    const text = log.mock.calls[0][1];
    expect(text).not.toMatch(/203\.0\.113|UA-SECRET|198\.51|nope/);
    expect(JSON.parse(text)).toMatchObject({ transport: 'usb', vid_pid: 'usb:1:2', firmware: 'official' });
    await POST(request(valid()));
    expect(JSON.parse(log.mock.calls[1][1])).not.toHaveProperty('transport');
  });

  it('logs the RTL-SDR facts, and the connect code with a hyphen', async () => {
    await POST(request(valid({ kind: 'connection', code: 'linux-busy', family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U', vid_pid: 'usb:3034:10296' })));
    expect(JSON.parse(log.mock.calls[0][1])).toMatchObject({ code: 'linux-busy', family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U' });
    for (const bad of [valid({ family: 'x' }), valid({ chip: 5 }), valid({ code: '-lead' })]) {
      expect((await POST(request(bad))).status).toBe(400);
    }
  });

  it('an unlisted tuner or chip is logged as "other", not refused and not as the text', async () => {
    expect((await POST(request(valid({ tuner: 'R820T SN123', chip: '/dev/bus/usb/1/4' })))).status).toBe(204);
    const logged = JSON.parse(log.mock.calls.at(-1)[1]);
    expect(logged).toMatchObject({ tuner: 'other', chip: 'other' });
    expect(JSON.stringify(logged)).not.toMatch(/SN123|\/dev/);
  });

  it('403 for a foreign Origin, 415 for a non-JSON type, 413 over 8 KiB, nothing logged', async () => {
    expect((await POST(request(valid(), { headers: { origin: 'https://evil.test' } }))).status).toBe(403);
    expect((await POST(request(valid(), { headers: { 'content-type': 'text/plain' } }))).status).toBe(415);
    expect((await POST(request(valid({ stack: 'x'.repeat(9000) })))).status).toBe(413);
    expect(log).not.toHaveBeenCalled();
  });

  // The header and footer have their own error boundaries (src/shell/IslandBoundary).
  it('accepts the island kinds and logs the fixed source class', async () => {
    for (const kind of ['render_header', 'render_footer']) {
      expect((await POST(request(valid({ kind, source: 'other.app.ats.none' })))).status).toBe(204);
    }
    const logged = log.mock.calls.map(c => JSON.parse(c[1]));
    expect(logged.map(l => l.kind)).toEqual(['render_header', 'render_footer']);
    expect(logged.every(l => l.source === 'other.app.ats.none')).toBe(true);
  });

  it('400 for malformed JSON and for invalid shapes', async () => {
    expect((await POST(request(null, { raw: '{nope' }))).status).toBe(400);
    for (const bad of [
      valid({ kind: 'weird' }), valid({ code: 'has space' }), valid({ message: 'm'.repeat(301) }),
      valid({ stack: 's'.repeat(4001) }), valid({ message: 5 }), valid({ build: '' }), valid({ transport: 'serial' }),
      valid({ vid_pid: 'drop table' }), valid({ route: 'r'.repeat(300) }), [], 'str',
      valid({ source: 'x is not a function' }), valid({ source: 'resize_observer.page.ats' }), valid({ source: 5 }),
    ]) expect((await POST(request(bad))).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('echoes the body in no response', async () => {
    const res = await POST(request(valid({ message: 'SECRETTEXT' })));
    expect(await res.text()).not.toContain('SECRETTEXT');
    const bad = await POST(request(valid({ kind: 'SECRETTEXT' })));
    expect(await bad.text()).not.toContain('SECRETTEXT');
  });
});
