import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGrowthReport } from '../src/growth.mts';
import growth from '../netlify/functions/growth.mts';

test('benchmarks observed CTR, keeps missing prior rows unknown, and strips AI position', () => {
  const page = 'https://arabiatrend.com/archives/11';
  const low = { keys: [page], clicks: 1, impressions: 100, position: 11 };
  const peers = Array.from({ length: 5 }, (_, i) => ({
    ...low, keys: ['https://arabiatrend.com/archives/' + (12 + i)], clicks: 10,
  }));
  const current = { startDate: '2026-11-02', endDate: '2026-11-02', rows: [low, ...peers] };
  const report = buildGrowthReport({
    current, previous: { startDate: '2026-11-01', endDate: '2026-11-01', rows: [] },
    queries: { ...current, rows: [{ ...low, keys: ['query', page] }] },
    generative: { page: { ...current, rows: [low] } },
  });
  assert.equal(report.opportunities[0].potentialClicks, 9);
  assert.equal(report.opportunities[0].lostClicks, null);
  assert.deepEqual(report.opportunities[0].signals, ['ctr_gap', 'near_page_one']);
  assert.deepEqual(report.generative.page.rows[0], { key: page, clicks: 1, impressions: 100, ctr: 0.01 });
});

test('missing credentials deny reads and imports before storage is accessed', async () => {
  Object.defineProperty(globalThis, 'Netlify', { configurable: true, value: { env: { get: () => undefined } } });
  try {
    for (const [method, query] of [['GET', ''], ['GET', '?view=editorial'], ['PUT', '']]) {
      const result = await growth(new Request('https://example.test/growth' + query, { method }));
      assert.equal(result.status, 401);
      assert.equal(result.headers.get('cache-control'), 'private, no-store');
    }
  } finally {
    Reflect.deleteProperty(globalThis, 'Netlify');
  }
});
