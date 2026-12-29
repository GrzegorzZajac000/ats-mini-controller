// @vitest-environment node
import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeD1 } from '../../../../tests/utils/fakeD1';

const env = vi.hoisted(() => ({ current: {} }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({ env: env.current }) }));

const { POST } = await import('./route');

const SECRET = 'test-signing-secret';
const LIMIT = 64 * 1024;
const sign = body => createHmac('sha256', SECRET).update(body).digest('hex');
const donation = (over = {}) => JSON.stringify({
  type: 'donation.created', live_mode: true, created: 1_800_000_000,
  data: { id: 4242, amount: 5, currency: 'usd', created_at: 1_800_000_000, supporter_name: 'NAME-MARKER', supporter_email: 'mail@marker.test' },
  ...over,
});
const post = (body, { signature = sign(body), headers = {} } = {}) => POST(new Request('https://site.test/api/bmc-webhook', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(signature === null ? {} : { 'x-signature-sha256': signature }), ...headers },
  body,
}));
// A body whose size no Content-Length announces.
const streamed = bytes => new Request('https://site.test/api/bmc-webhook', {
  method: 'POST',
  headers: { 'x-signature-sha256': 'a'.repeat(64) },
  body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
  duplex: 'half',
});
const rows = db => db.sqlite.prepare('SELECT * FROM support_payments').all();

let db;
beforeEach(() => {
  db = createFakeD1('migrations/0002_support_payments.sql');
  env.current = { HEARD_DB: db, BMC_WEBHOOK_SECRET: SECRET };
});

describe('POST /api/bmc-webhook', () => {
  it('stores a signed donation: amount, currency and time, nothing about the supporter', async () => {
    const res = await post(donation());
    expect(res.status).toBe(200);
    const stored = rows(db);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ payment_id: 4242, amount_cents: 500, currency: 'USD', refunded: 0 });
    expect(JSON.stringify(stored)).not.toMatch(/MARKER|marker/);
  });

  it('stores the same payment once, however often it is delivered', async () => {
    await post(donation());
    await post(donation());
    expect(rows(db)).toHaveLength(1);
  });

  it.each([
    ['a wrong signature', { signature: 'b'.repeat(64) }],
    ['no signature', { signature: null }],
  ])('refuses %s and stores nothing', async (_name, options) => {
    const res = await post(donation(), options);
    expect(res.status).toBe(401);
    expect(rows(db)).toEqual([]);
  });

  it('refuses a body one byte over the limit without a Content-Length to announce it', async () => {
    expect((await POST(streamed(new Uint8Array(LIMIT + 1).fill(0x20)))).status).toBe(413);
    // The limit itself is read in full, and then fails on its signature.
    expect((await POST(streamed(new Uint8Array(LIMIT).fill(0x20)))).status).toBe(401);
  });

  it('counts bytes, not characters', async () => {
    // Under the limit in characters, over it in UTF-8 bytes.
    const body = 'ż'.repeat(LIMIT / 2 + 1);
    expect(body.length).toBeLessThan(LIMIT);
    expect((await POST(streamed(new TextEncoder().encode(body)))).status).toBe(413);
  });

  it('answers 503 while the secret is not set, so the sender tries again', async () => {
    env.current = { HEARD_DB: db };
    expect((await post(donation())).status).toBe(503);
  });
});
