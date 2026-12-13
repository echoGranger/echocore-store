import { describe, expect, it } from 'vitest';
import { buildAdminTodo, LOW_SUPPLIER_BALANCE_USD } from './adminTodo';

const NOW = new Date('2026-12-13T12:00:00Z').getTime();
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();

describe('buildAdminTodo', () => {
  it('is empty when nothing needs attention', () => {
    expect(buildAdminTodo({ orders: [], g2bulkBalance: 50, now: NOW })).toEqual([]);
  });

  it('counts waiting orders and only recent failures', () => {
    const orders = [
      { status: 'completed', fulfillment_status: 'awaiting_supplier_funds', created_at: hoursAgo(1) },
      { status: 'completed', fulfillment_status: 'awaiting_delivery', created_at: hoursAgo(2) },
      { status: 'completed', fulfillment_status: 'awaiting_delivery', created_at: hoursAgo(3) },
      { status: 'failed', created_at: hoursAgo(5) },
      { status: 'failed', created_at: hoursAgo(24 * 10) },
      { status: 'completed', fulfillment_status: 'fulfilled', created_at: hoursAgo(1) },
    ];
    const items = buildAdminTodo({ orders, g2bulkBalance: 100, now: NOW });
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId.awaitingFunds.count).toBe(1);
    expect(byId.awaitingDelivery.count).toBe(2);
    expect(byId.failed.count).toBe(1);
    expect(byId.failed.status).toBe('failed');
  });

  it('flags a low supplier balance first, and ignores an unknown balance', () => {
    const low = buildAdminTodo({ g2bulkBalance: LOW_SUPPLIER_BALANCE_USD - 1, pendingRecharges: 2, now: NOW });
    expect(low[0].id).toBe('lowG2bulk');
    expect(low[1]).toMatchObject({ id: 'recharges', count: 2, tab: 'recharges' });
    expect(buildAdminTodo({ g2bulkBalance: null, now: NOW })).toEqual([]);
  });

  it('adds unread alerts last', () => {
    const items = buildAdminTodo({ unreadAlerts: 7, pendingRecharges: 1, now: NOW });
    expect(items.at(-1)).toMatchObject({ id: 'alerts', count: 7, tab: 'inbox' });
  });
});
