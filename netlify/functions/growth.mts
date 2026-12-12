import { timingSafeEqual } from 'node:crypto';
import { getDeployStore } from '@netlify/blobs';
import { readBoundedJson, readBoundedJsonStream } from '../../src/bounded-json.mts';
import { buildGrowthReport, type GrowthInput } from '../../src/growth.mts';

declare const Netlify: { env: { get(name: string): string | undefined } };
const headers = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' };

function authorized(request: Request, name: string) {
  const secret = Netlify.env.get(name);
  if (!secret || secret.length < 32) return false;
  const actual = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export default async function growth(request: Request): Promise<Response> {
  if (request.method === 'PUT') {
    if (!authorized(request, 'ATN_GROWTH_IMPORT_TOKEN')) {
      return Response.json({ error: 'unauthorized' }, { status: 401, headers });
    }
    let input: GrowthInput;
    try {
      input = await readBoundedJson(request, 2_000_000) as GrowthInput;
      buildGrowthReport(input);
    } catch {
      return Response.json({ error: 'snapshot_invalid' }, { status: 400, headers });
    }
    try {
      await getDeployStore({ name: 'growth-private' }).setJSON('search-console', input);
      return new Response(null, { status: 204, headers });
    } catch {
      return Response.json({ error: 'snapshot_write_failed' }, { status: 503, headers });
    }
  }
  if (request.method !== 'GET') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { ...headers, allow: 'GET, PUT' } });
  }
  const editorial = new URL(request.url).searchParams.get('view') === 'editorial';
  const tokenName = editorial ? 'ATN_GROWTH_EDITORIAL_TOKEN' : 'ATN_GROWTH_READ_TOKEN';
  if (!authorized(request, tokenName)) return Response.json({ error: 'unauthorized' }, { status: 401, headers });

  // Deploy-scoped storage keeps previews isolated from the published site.
  try {
    const snapshot = await getDeployStore({ name: 'growth-private' }).get('search-console', { type: 'stream' });
    if (!snapshot) return Response.json({ error: 'snapshot_unavailable' }, { status: 503, headers });
    const input = await readBoundedJsonStream(snapshot, null, 2_000_000, AbortSignal.timeout(5000), false);
    const { opportunities, ...summary } = buildGrowthReport(input as GrowthInput);
    if (editorial) {
      return Response.json({
        from: summary.from, to: summary.to,
        items: opportunities.slice(0, 10).map(({ postId, page, measuredQueries, signals, priority }) => ({
          postId, page, queries: measuredQueries.map(({ query }) => query), signals, priority,
        })),
      }, { headers });
    }
    return Response.json({ ...summary, opportunities: opportunities.slice(0, 20) }, { headers });
  } catch {
    return Response.json({ error: 'snapshot_read_failed' }, { status: 503, headers });
  }
}
