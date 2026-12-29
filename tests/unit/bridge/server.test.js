// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTION_ORIGIN, handleBridgeRequest, originAllowed } from '@/bridge/server/route';
import { STUN_ONLY, TURN_API, TURN_FETCH_TIMEOUT_MS, clampTtl, mintIceServers, revokeTurn, withoutPort53 } from '@/bridge/server/turn';
import { TURN_TTL_HOST, TURN_TTL_MAX, TURN_TTL_MIN } from '@/bridge/protocol';

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const ICE = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u1', credential: 'c1' }] };
const okFetch = (body = ICE, status = 201) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }));

describe('TURN credentials', () => {
  it('maps a stalled TURN API to the network error and false, via the abort signal', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    const stalled = vi.fn((url, init) => new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); if (init.signal.aborted) reject(new Error('aborted')); }));
    expect((await mintIceServers({ keyId: 'k', token: 't', ttl: TURN_TTL_HOST, fetchImpl: stalled })).error).toBe('network');
    expect(await revokeTurn({ keyId: 'k', token: 't', username: 'u', fetchImpl: stalled })).toBe(false);
    expect(spy).toHaveBeenCalledWith(TURN_FETCH_TIMEOUT_MS);
    spy.mockRestore();
  });

  it('clamps the TTL and drops port 53', () => {
    expect(clampTtl(10)).toBe(TURN_TTL_MIN);
    expect(clampTtl(10 ** 9)).toBe(TURN_TTL_MAX);
    expect(withoutPort53(ICE.iceServers).flatMap(s => s.urls)).toEqual(['stun:stun.cloudflare.com:3478', 'turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp']);
  });

  it('mints with the key server-side and returns the username for revocation', async () => {
    const f = okFetch();
    const r = await mintIceServers({ keyId: 'k', token: 't', ttl: TURN_TTL_HOST, fetchImpl: f });
    expect(f).toHaveBeenCalledWith(`${TURN_API}/k/credentials/generate-ice-servers`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ ttl: TURN_TTL_HOST }), headers: expect.objectContaining({ Authorization: 'Bearer t' }) }));
    expect(r).toMatchObject({ username: 'u1', error: null });
  });

  it('falls back to STUN only and says why', async () => {
    expect(await mintIceServers({ keyId: '', token: '' })).toEqual({ iceServers: STUN_ONLY, username: null, error: 'missing-secrets' });
    expect((await mintIceServers({ keyId: 'k', token: 't', fetchImpl: okFetch({}, 500) })).error).toBe('http-500');
    expect((await mintIceServers({ keyId: 'k', token: 't', fetchImpl: okFetch({ nope: 1 }) })).error).toBe('bad-response');
    expect((await mintIceServers({ keyId: 'k', token: 't', fetchImpl: vi.fn(async () => { throw new Error('down'); }) })).error).toBe('network');
  });

  it('revokes by username', async () => {
    const f = vi.fn(async () => ({ ok: true, status: 204 }));
    expect(await revokeTurn({ keyId: 'k', token: 't', username: 'u/1', fetchImpl: f })).toBe(true);
    expect(f).toHaveBeenCalledWith(`${TURN_API}/k/credentials/u%2F1/revoke`, expect.objectContaining({ method: 'POST' }));
    expect(await revokeTurn({ keyId: 'k', token: 't', username: null })).toBe(false);
  });
});

describe('bridge route', () => {
  const stub = { fetch: vi.fn(async () => new Response('upgraded')) };
  const env = { BRIDGE_ROOM: { idFromName: vi.fn(name => `id:${name}`), get: vi.fn(() => stub) } };
  const req = (path, headers = {}) => new Request(`https://atsminiradio.com${path}`, { headers: { Upgrade: 'websocket', Origin: PRODUCTION_ORIGIN, ...headers } });

  it('leaves every other path to OpenNext', async () => {
    expect(await handleBridgeRequest(req('/pl/remote'), env)).toBe(null);
  });

  it('routes a valid upgrade to the room’s Durable Object', async () => {
    const res = await handleBridgeRequest(req(`/api/bridge/room/${ROOM}?role=guest`), env);
    expect(await res.text()).toBe('upgraded');
    expect(env.BRIDGE_ROOM.idFromName).toHaveBeenCalledWith(ROOM);
  });

  it('refuses bad room ids, plain requests, foreign origins, unknown roles and a missing binding', async () => {
    expect((await handleBridgeRequest(req('/api/bridge/room/short?role=host'), env)).status).toBe(404);
    expect((await handleBridgeRequest(req(`/api/bridge/room/${ROOM}?role=host`, { Upgrade: '' }), env)).status).toBe(426);
    expect((await handleBridgeRequest(req(`/api/bridge/room/${ROOM}?role=host`, { Origin: 'https://evil.example' }), env)).status).toBe(403);
    expect((await handleBridgeRequest(req(`/api/bridge/room/${ROOM}?role=admin`), env)).status).toBe(400);
    expect((await handleBridgeRequest(req(`/api/bridge/room/${ROOM}?role=host`), {})).status).toBe(503);
  });

  it('allows localhost origins only in development', () => {
    expect(originAllowed('http://localhost:8787', {})).toBe(false);
    expect(originAllowed('http://localhost:8787', { BRIDGE_DEV: '1' })).toBe(true);
    expect(originAllowed('http://127.0.0.1', { BRIDGE_DEV: '1' })).toBe(true);
    expect(originAllowed('https://localhost.evil.example', { BRIDGE_DEV: '1' })).toBe(false);
  });
});
