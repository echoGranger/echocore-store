import { describe, expect, it } from 'vitest';
import { fetchAllSupabaseRows } from './supabaseQuery';

function fakeTable(total, { countable = true } = {}) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: i }));
  const calls = [];
  const build = (selectOptions) => ({
    range(from, to) {
      calls.push(from);
      const result = { data: rows.slice(from, to + 1), error: null };
      if (countable && selectOptions?.count === 'exact') result.count = total;
      return Promise.resolve(result);
    },
  });
  return { build, calls };
}

describe('fetchAllSupabaseRows', () => {
  it('returns a short first page without more requests', async () => {
    const { build, calls } = fakeTable(5);
    expect(await fetchAllSupabaseRows(build, { pageSize: 10 })).toHaveLength(5);
    expect(calls).toEqual([0]);
  });

  it('fetches the remaining pages in order when the count is known', async () => {
    const { build, calls } = fakeTable(35);
    const rows = await fetchAllSupabaseRows(build, { pageSize: 10, concurrency: 2 });
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 35 }, (_, i) => i));
    expect([...calls].sort((a, b) => a - b)).toEqual([0, 10, 20, 30]);
  });

  it('picks up rows past the counted total', async () => {
    const { build } = fakeTable(30);
    const shifted = (opts) => {
      const query = build(opts);
      return {
        range: (from, to) => query.range(from, to).then((r) => (opts ? { ...r, count: 20 } : r)),
      };
    };
    expect(await fetchAllSupabaseRows(shifted, { pageSize: 10 })).toHaveLength(30);
  });

  it('falls back to one page at a time when the query ignores the count option', async () => {
    const { build, calls } = fakeTable(25, { countable: false });
    expect(await fetchAllSupabaseRows(build, { pageSize: 10 })).toHaveLength(25);
    expect(calls).toEqual([0, 10, 20]);
  });

  it('throws the first error', async () => {
    const build = () => ({ range: () => Promise.resolve({ data: null, error: new Error('boom') }) });
    await expect(fetchAllSupabaseRows(build)).rejects.toThrow('boom');
  });
});
