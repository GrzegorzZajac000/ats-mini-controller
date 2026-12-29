import { beforeEach, describe, expect, it, vi } from 'vitest';

// 2026-12-19: one failed productdetail.get left 20 of 54 products on their old
// price until the next cron run. A batch now gets one more try.
const api = vi.hoisted(() => ({ getProductDetail: vi.fn(), generateAffiliateLink: vi.fn() }));
vi.mock('../../src/functions/aliexpress.js', () => api);
const { syncGearSnapshot } = await import('@/functions/aliexpressSync');

const products = [{ productId: '1', sourceUrl: 'https://example.com/1', slug: 'a', label: 'A' }];
const good = { ok: true, result: { products: { product: [{ product_id: 1, target_sale_price: '9.99' }] } } };
const kv = () => { const m = new Map(); return { get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const run = () => syncGearSnapshot({ products, creds: { trackingId: 't' }, kv: kv(), throttleMs: 0, retryPauseMs: 0 });

beforeEach(() => {
  api.getProductDetail.mockReset();
  api.generateAffiliateLink.mockReset().mockResolvedValue({ ok: true, result: {} });
});

describe('syncGearSnapshot: a batch that fails once', () => {
  it.each([
    ['a refusal', () => api.getProductDetail.mockResolvedValueOnce({ ok: false, error: { code: 'X' } })],
    ['a timeout', () => api.getProductDetail.mockRejectedValueOnce(new Error('timed out'))],
  ])('%s: the second try counts', async (_name, failOnce) => {
    failOnce();
    api.getProductDetail.mockResolvedValue(good);
    expect(await run()).toMatchObject({ ok: 1, failed: 0 });
  });

  it('twice: the products are reported failed with the reason, and it is not tried forever', async () => {
    api.getProductDetail.mockRejectedValue(new Error('timed out'));
    const report = await run();
    expect(report).toMatchObject({ ok: 0, failed: 1 });
    expect(report.items[0].error).toContain('timed out');
    expect(api.getProductDetail).toHaveBeenCalledTimes(2);
  });
});
