import { beforeEach, describe, expect, it, vi } from 'vitest';

const insert = vi.fn();
vi.mock('./supabase', () => ({
  supabase: { from: vi.fn(() => ({ insert })) },
}));

const { submitCustomerReview } = await import('./customerReviews');

describe('submitCustomerReview', () => {
  beforeEach(() => insert.mockReset());

  it('inserts a pending review without reading it back (customers cannot read pending rows)', async () => {
    insert.mockResolvedValue({ error: null });
    const row = await submitCustomerReview({ authorName: 'Ghassan', content: 'fast and trusted', rating: 5, userId: 'u1' });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0]).toMatchObject({ user_id: 'u1', status: 'pending', is_seed: false, rating: 5 });
    expect(row.status).toBe('pending');
  });

  it('retries without order_id when that column is missing', async () => {
    insert
      .mockResolvedValueOnce({ error: { code: 'PGRST204', message: 'order_id' } })
      .mockResolvedValueOnce({ error: null });
    await submitCustomerReview({ authorName: 'Ghassan', content: 'fast and trusted', userId: 'u1', orderId: 'o1' });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[1][0].order_id).toBeUndefined();
  });

  it('rejects short reviews before calling the database', async () => {
    await expect(submitCustomerReview({ authorName: 'G', content: 'ok', userId: 'u1' })).rejects.toThrow();
    expect(insert).not.toHaveBeenCalled();
  });
});
