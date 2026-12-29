import { afterEach, describe, expect, it, vi } from 'vitest';

const reply = body => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

async function fresh() {
  vi.resetModules();
  return (await import('./latestFirmwareRelease')).latestFirmwareRelease;
}

describe('latestFirmwareRelease', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('takes the newest release and reports a git-describe build as its base version', async () => {
    vi.stubGlobal('fetch', reply([
      { tag_name: 'v2.45-3-g6b81d91', published_at: '2026-10-20T10:00:00Z', draft: false, prerelease: false },
      { tag_name: 'v2.44', published_at: '2026-10-01T10:00:00Z', draft: false, prerelease: false },
    ]));
    const latest = await fresh();
    expect(await latest()).toEqual({ version: '2.45', publishedAt: '2026-10-20T10:00:00Z' });
  });

  it('asks GitHub once per build', async () => {
    const fetchMock = reply([{ tag_name: 'v2.44', published_at: '2026-10-01T10:00:00Z' }]);
    vi.stubGlobal('fetch', fetchMock);
    const latest = await fresh();
    await latest();
    await latest();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a network failure', vi.fn(async () => { throw new Error('offline'); })],
    ['an error status', vi.fn(async () => new Response('', { status: 403 }))],
    ['no usable release', reply([{ tag_name: 'nightly', published_at: '2026-10-01T10:00:00Z' }])],
  ])('gives null on %s, so the build still succeeds', async (_, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);
    const latest = await fresh();
    expect(await latest()).toBeNull();
  });
});
