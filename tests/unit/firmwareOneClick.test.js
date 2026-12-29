// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { downloadFirmware, fetchableAsset, recommendedDownload } from '@/functions/firmwareDownload';
import { firmwareFileResponse } from '@/functions/firmwareFile';
import { normalizeReleases } from '@/functions/githubReleases';
import { isHandheld } from '@/functions/handheld';

const ORIGIN = 'https://atsminiradio.com';
const GOOD = '/api/firmware-file/v2.51/ats-mini-v2.51-ospi.zip';
const get = (path, init) => new Request(`${ORIGIN}${path}`, init);
const zip = () => new Response('zipzip', { headers: { 'content-length': '6', 'set-cookie': 'x=1' } });

describe('/api/firmware-file', () => {
  it('leaves every other path alone', async () => {
    expect(await firmwareFileResponse(get('/api/firmware-releases'))).toBeNull();
  });

  it('passes a release archive through, with headers of its own, and keeps a copy', async () => {
    const fetchImpl = vi.fn(async () => zip());
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => {}) };
    const waits = [];
    const res = await firmwareFileResponse(get(`${GOOD}?x=1`), { fetchImpl, cache, waitUntil: p => waits.push(p) });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://github.com/esp32-si4732/ats-mini/releases/download/v2.51/ats-mini-v2.51-ospi.zip');
    expect(await res.text()).toBe('zipzip');
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('set-cookie')).toBeNull();
    await Promise.all(waits);
    // One entry whatever the query.
    expect(cache.put.mock.calls[0][0].url).toBe(`${ORIGIN}${GOOD}`);
  });

  it('answers from the copy without asking GitHub', async () => {
    const fetchImpl = vi.fn();
    const res = await firmwareFileResponse(get(GOOD), { fetchImpl, cache: { match: async () => new Response('kept') } });
    expect(await res.text()).toBe('kept');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('takes a build between tags', async () => {
    const fetchImpl = vi.fn(async () => zip());
    await firmwareFileResponse(get('/api/firmware-file/v2.38-3-g6b81d91/ats-mini-v2.38-3-g6b81d91-qspi.zip'), { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    '/api/firmware-file/v2.51/ats-mini-v2.50-ospi.zip',
    '/api/firmware-file/v2.51/ats-mini-v2.51-ospi-ota.bin',
    '/api/firmware-file/v2.51/ats-mini-v2.51-lilygo-t-embed.zip',
    '/api/firmware-file/v2.51/evil.zip',
    '/api/firmware-file/v2.51/..%2f..%2f..%2fother/ats-mini-v2.51-ospi.zip',
    '/api/firmware-file/v2.51/x/ats-mini-v2.51-ospi.zip',
    '/api/firmware-file/https://example.com/ats-mini-v2.51-ospi.zip',
    '/api/firmware-file/',
  ])('refuses %s without a request', async path => {
    const fetchImpl = vi.fn();
    expect((await firmwareFileResponse(get(path), { fetchImpl })).status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is for this site, and only reads', async () => {
    const fetchImpl = vi.fn();
    expect((await firmwareFileResponse(get(GOOD, { method: 'POST' }), { fetchImpl })).status).toBe(405);
    const foreign = { url: `${ORIGIN}${GOOD}`, method: 'GET', headers: new Headers({ 'sec-fetch-site': 'cross-site' }) };
    expect((await firmwareFileResponse(foreign, { fetchImpl })).status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps no failure, and says which kind it was', async () => {
    const cache = { match: async () => undefined, put: vi.fn() };
    const status = async fetchImpl => (await firmwareFileResponse(get(GOOD), { fetchImpl, cache })).status;
    expect(await status(async () => new Response('', { status: 404 }))).toBe(404);
    expect(await status(async () => new Response('', { status: 503 }))).toBe(502);
    expect(await status(async () => { throw new TypeError('down'); })).toBe(502);
    expect(await status(async () => new Response('x', { headers: { 'content-length': String(1e9) } }))).toBe(502);
    expect(cache.put).not.toHaveBeenCalled();
  });
});

const sha = text => createHash('sha256').update(text).digest('hex');
const release = (tag, digests) => normalizeReleases([{
  tag_name: tag, draft: false, prerelease: false, published_at: 'x', html_url: 'x',
  assets: Object.entries(digests).map(([variant, digest]) => ({ name: `ats-mini-${tag}-${variant}.zip`, digest, browser_download_url: 'x' })),
}])[0];

describe('the one-press download', () => {
  it('reads GitHub’s digest, and nothing that only looks like one', () => {
    const r = release('v2.51', { ospi: `sha256:${sha('a')}`, qspi: 'sha512:abc' });
    expect(r.assets.map(a => a.sha256)).toEqual([sha('a'), null]);
  });

  it('picks the newest release with a checked build for this radio', () => {
    const list = [release('v2.50', { ospi: `sha256:${sha('b')}` }), release('v2.51', { ospi: undefined, qspi: `sha256:${sha('c')}` })];
    expect(recommendedDownload(list, 'ospi').release.tag).toBe('v2.50');
    expect(recommendedDownload(list, 'qspi').release.tag).toBe('v2.51');
    expect(recommendedDownload(list, null)).toBeNull();
    expect(recommendedDownload(null, 'ospi')).toBeNull();
    expect(fetchableAsset(list[1], 'ospi')).toBeNull();
  });

  const download = { release: { tag: 'v2.51' }, asset: { name: 'ats-mini-v2.51-ospi.zip', sha256: sha('zipzip') } };
  it('returns the file when the checksum matches', async () => {
    const fetchImpl = vi.fn(async () => zip());
    const file = await downloadFirmware(download, { fetchImpl });
    expect(fetchImpl.mock.calls[0][0]).toBe(GOOD);
    expect([file.name, await file.text()]).toEqual(['ats-mini-v2.51-ospi.zip', 'zipzip']);
  });
  it('one changed byte is refused', async () => {
    await expect(downloadFirmware(download, { fetchImpl: async () => new Response('zipziq') })).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' });
  });
  it('a refused or lost request is a failed download', async () => {
    await expect(downloadFirmware(download, { fetchImpl: async () => new Response('', { status: 502 }) })).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    await expect(downloadFirmware(download, { fetchImpl: async () => { throw new TypeError('x'); } })).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
  });
});

describe('isHandheld: the device, not the window', () => {
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.3 Safari/605.1.15';
  it.each([
    ['iPhone', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)', maxTouchPoints: 5 }, true],
    ['iPad (says it is a Mac)', { userAgent: MAC, maxTouchPoints: 5 }, true],
    ['Android phone', { userAgentData: { mobile: true }, userAgent: 'Mozilla/5.0 (Linux; Android 10; K)' }, true],
    ['Android tablet (not "mobile")', { userAgentData: { mobile: false }, userAgent: 'Mozilla/5.0 (Linux; Android 10; K)' }, true],
    ['Mac', { userAgent: MAC, maxTouchPoints: 0 }, false],
    ['Windows laptop with a touch screen', { userAgentData: { mobile: false }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 10 }, false],
    ['ChromeOS', { userAgentData: { mobile: false }, userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', maxTouchPoints: 10 }, false],
    ['Linux', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0', maxTouchPoints: 0 }, false],
  ])('%s', (_, nav, expected) => { expect(isHandheld(nav)).toBe(expected); });
  it('nothing to ask (the server)', () => { expect(isHandheld(null)).toBe(false); });
});
