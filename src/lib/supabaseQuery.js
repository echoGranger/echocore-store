/** PostgREST defaults to max 1000 rows per request — paginate to load full catalogs. */
const DEFAULT_PAGE_SIZE = 1000;
/** Pages requested at once after the first one (keeps mobile links from choking). */
const DEFAULT_CONCURRENCY = 6;

/**
 * Load every row of a query, 1000 at a time.
 *
 * `buildQuery(selectOptions)` must return a fresh, ordered query. Callers that pass
 * `selectOptions` into `.select(columns, selectOptions)` let the first page report the
 * total row count, and the remaining pages are then fetched in parallel. Callers that
 * ignore it still work: pages are read one after another, as before.
 */
export async function fetchAllSupabaseRows(
  buildQuery,
  { pageSize = DEFAULT_PAGE_SIZE, concurrency = DEFAULT_CONCURRENCY } = {},
) {
  const first = await buildQuery({ count: 'exact' }).range(0, pageSize - 1);
  if (first.error) throw first.error;
  const firstBatch = first.data || [];
  if (firstBatch.length < pageSize) return firstBatch;

  if (Number.isFinite(first.count) && first.count > pageSize) {
    const starts = [];
    for (let from = pageSize; from < first.count; from += pageSize) starts.push(from);
    const pages = new Array(starts.length);
    let next = 0;
    const worker = async () => {
      while (next < starts.length) {
        const index = next++;
        const from = starts[index];
        const { data, error } = await buildQuery().range(from, from + pageSize - 1);
        if (error) throw error;
        pages[index] = data || [];
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, starts.length) }, worker));
    const rows = firstBatch.concat(...pages);
    // Rows added while we were paging land past the counted total; pick them up.
    if (pages[pages.length - 1]?.length === pageSize) {
      rows.push(...(await fetchRemainingSequential(buildQuery, pageSize, rows.length)));
    }
    return rows;
  }

  return firstBatch.concat(await fetchRemainingSequential(buildQuery, pageSize, pageSize));
}

async function fetchRemainingSequential(buildQuery, pageSize, start) {
  const rows = [];
  for (let from = start; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < pageSize) return rows;
  }
}
