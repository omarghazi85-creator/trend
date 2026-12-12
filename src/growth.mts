export type SearchRow = { keys: string[]; clicks: number; impressions: number; position?: number | null };
export type SearchSlice = { startDate: string; endDate: string; rows: SearchRow[]; hasMore?: boolean };
export type GrowthInput = {
  current: SearchSlice;
  previous: SearchSlice;
  queries: SearchSlice;
  channels?: Record<string, SearchSlice>;
  generative?: Partial<Record<'page' | 'country' | 'device' | 'date', SearchSlice>>;
};
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const articlePattern = /^https:\/\/arabiatrend\.com\/archives\/(\d+)\/?$/;

function validate(slice: SearchSlice, dimensions: number) {
  if (!slice || !datePattern.test(slice.startDate) || !datePattern.test(slice.endDate) ||
      slice.startDate > slice.endDate || !Array.isArray(slice.rows) || slice.rows.length > 25000) {
    throw new Error('Invalid Search Console slice');
  }
  for (const row of slice.rows) {
    if (!Array.isArray(row.keys) || row.keys.length !== dimensions ||
        row.keys.some(key => typeof key !== 'string' || key.length > 2048) ||
        !Number.isSafeInteger(row.clicks) || !Number.isSafeInteger(row.impressions) ||
        row.clicks < 0 || row.impressions < row.clicks ||
        (row.position != null && (!Number.isFinite(row.position) || row.position < 1))) {
      throw new Error('Invalid Search Console row');
    }
  }
}

export function buildGrowthReport(input: GrowthInput) {
  validate(input.current, 1);
  validate(input.previous, 1);
  validate(input.queries, 2);
  const { current, previous, queries } = input;
  const duration = (slice: SearchSlice) => Date.parse(slice.endDate) - Date.parse(slice.startDate);
  if (previous.endDate >= current.startDate || duration(previous) !== duration(current) ||
      queries.startDate !== current.startDate || queries.endDate !== current.endDate) {
    throw new Error('Search Console comparison windows must be comparable');
  }
  const articles = current.rows.filter(row => articlePattern.test(row.keys[0]));
  const baseline = new Map<number, SearchRow[]>();
  const band = (position: number) => position <= 3 ? 3 : position <= 7 ? 7 : position <= 12 ? 12 : position <= 20 ? 20 : 100;
  for (const row of articles) {
    if (row.position == null || row.impressions < 50) continue;
    const key = band(row.position);
    const group = baseline.get(key) ?? [];
    group.push(row);
    baseline.set(key, group);
  }
  const byPage = new Map<string, SearchRow[]>();
  const byQuery = new Map<string, SearchRow[]>();
  for (const row of queries.rows) {
    const [query, page] = row.keys;
    if (!articlePattern.test(page) || row.impressions < 5) continue;
    for (const [map, key] of [[byPage, page], [byQuery, query]] as const) {
      const group = map.get(key) ?? [];
      group.push(row);
      map.set(key, group);
    }
  }
  const previousByPage = new Map(previous.rows.map(row => [row.keys[0], row]));
  const opportunities = articles.flatMap(row => {
    const page = row.keys[0];
    const prior = previousByPage.get(page);
    const measuredQueries = (byPage.get(page) ?? []).sort((a, b) => b.impressions - a.impressions);
    const peers = row.position == null ? [] : (baseline.get(band(row.position)) ?? []).filter(peer => peer !== row);
    const peerImpressions = peers.reduce((sum, peer) => sum + peer.impressions, 0);
    const peerCtr = peers.length >= 5 && peerImpressions >= 500
      ? peers.reduce((sum, peer) => sum + peer.clicks, 0) / peerImpressions : null;
    const potentialClicks = row.impressions >= 100 && peerCtr != null
      ? Math.max(0, Math.round(row.impressions * peerCtr - row.clicks)) : null;
    const lostClicks = prior ? Math.max(0, prior.clicks - row.clicks) : null;
    const nearPageOne = measuredQueries.filter(query => query.position != null &&
      query.position > 10 && query.position <= 20 && query.impressions >= 20).slice(0, 5);
    const overlaps = measuredQueries.filter(query => (byQuery.get(query.keys[0]) ?? [])
      .some(other => other.keys[1] !== page && other.impressions >= 10)).slice(0, 5);
    const signals = [
      ...(potentialClicks != null && potentialClicks >= 3 ? ['ctr_gap'] : []),
      ...(lostClicks != null && lostClicks >= 5 && prior && row.clicks <= prior.clicks * 0.8 ? ['click_decline'] : []),
      ...(nearPageOne.length ? ['near_page_one'] : []),
      ...(overlaps.length ? ['shared_query_review'] : []),
    ];
    if (!signals.length) return [];
    const priority = (potentialClicks ?? 0) + (signals.includes('click_decline') ? (lostClicks ?? 0) * 0.6 : 0)
      + (nearPageOne.length ? 3 : 0) + (overlaps.length ? 1 : 0);
    return [{
      postId: Number(page.match(articlePattern)?.[1]), page, clicks: row.clicks, impressions: row.impressions,
      ctr: row.impressions ? row.clicks / row.impressions : null, position: row.position ?? null, peerCtr,
      peerCount: peers.length, potentialClicks, lostClicks, priority: Math.round(priority), signals,
      measuredQueries: measuredQueries.slice(0, 5).map(query => ({
        query: query.keys[0], impressions: query.impressions, clicks: query.clicks, position: query.position ?? null,
      })),
      nearPageOne: nearPageOne.map(query => query.keys[0]),
      overlapCandidates: overlaps.map(query => ({
        query: query.keys[0], pages: [...new Set((byQuery.get(query.keys[0]) ?? []).map(other => other.keys[1]))],
      })),
    }];
  }).sort((a, b) => b.priority - a.priority || b.impressions - a.impressions || a.postId - b.postId);
  const channels = Object.fromEntries(Object.entries(input.channels ?? {}).map(([name, slice]) => {
    validate(slice, 1);
    return [name, {
      from: slice.startDate, to: slice.endDate, rows: slice.rows.length,
      status: slice.rows.length ? 'sample' : 'no_rows', hasMore: slice.hasMore ?? null,
      clicksInRows: slice.rows.reduce((sum, row) => sum + row.clicks, 0),
      impressionsInRows: slice.rows.reduce((sum, row) => sum + row.impressions, 0),
    }];
  }));
  const generative = Object.fromEntries(Object.entries(input.generative ?? {}).map(([dimension, slice]) => {
    if (!['page', 'country', 'device', 'date'].includes(dimension)) throw new Error('Unsupported generative dimension');
    validate(slice, 1);
    return [dimension, { from: slice.startDate, to: slice.endDate, hasMore: slice.hasMore ?? null,
      rows: slice.rows.map(({ keys, clicks, impressions }) => ({
        key: keys[0], clicks, impressions, ctr: impressions ? clicks / impressions : null,
      })),
    }];
  }));
  return {
    source: 'Google Search Console',
    from: current.startDate, to: current.endDate,
    previousFrom: previous.startDate, previousTo: previous.endDate,
    samples: { pages: current.rows.length, queries: queries.rows.length,
      pagesHaveMore: current.hasMore ?? null, queriesHaveMore: queries.hasMore ?? null },
    channels, generative, opportunities,
  };
}
