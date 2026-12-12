import { buildGrowthReport } from '../src/growth.mts';

const token = process.env.ATN_GSC_ACCESS_TOKEN;
const [, , startDate, endDate, previousStart, previousEnd] = process.argv;
const date = /^\d{4}-\d{2}-\d{2}$/;
if (!token || ![startDate, endDate, previousStart, previousEnd].every(value => date.test(value ?? ''))) {
  throw new Error('Provide ATN_GSC_ACCESS_TOKEN and current start/end and previous start/end dates');
}
const endpoint = 'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aarabiatrend.com/searchAnalytics/query';
const historicalStart = '2026-05-18';

async function query(type: string, dimensions: string[], from: string, to: string, scope?: string) {
  const rowLimit = 1000;
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ startDate: from, endDate: to, dimensions, type, scope, rowLimit, dataState: 'final' }),
  });
  if (!response.ok) throw new Error(`Search Console ${type}/${scope ?? 'overall'} returned HTTP ${response.status}`);
  const result = await response.json();
  const rows = result.rows ?? [];
  if (!Array.isArray(rows)) throw new Error('Invalid Search Console response');
  return { startDate: from, endDate: to, rows, hasMore: rows.length === rowLimit };
}

const current = await query('web', ['page'], startDate, endDate);
const previous = await query('web', ['page'], previousStart, previousEnd);
const queries = await query('web', ['query', 'page'], startDate, endDate);
const channels = {
  webOverall: current,
  googleNews: await query('googleNews', ['page'], startDate, endDate),
  discover: await query('discover', ['page'], startDate, endDate),
  webGenerativeAi: await query('web', ['page'], startDate, endDate, 'generativeAi'),
};
const generative = Object.fromEntries(await Promise.all(['page', 'country', 'device', 'date'].map(async dimension => [
  dimension, await query('web', [dimension], historicalStart, endDate, 'generativeAi'),
])));
const snapshot = { current, previous, queries, channels, generative };
buildGrowthReport(snapshot);
process.stdout.write(JSON.stringify(snapshot) + '\n');
