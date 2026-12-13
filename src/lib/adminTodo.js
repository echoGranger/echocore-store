import {
  ORDER_STATUS_FILTER_IDS,
  getAdminOrderOutcome,
  isOrderAwaitingDelivery,
  isOrderAwaitingSupplierFunds,
} from './adminOrderFilters';

/** Failed orders older than this are history, not a to-do. */
export const RECENT_FAILED_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Warn when the G2Bulk wallet drops below this many dollars. */
export const LOW_SUPPLIER_BALANCE_USD = 10;

/**
 * What needs the admin right now, most urgent first. Each item knows where to go.
 * Pure — the overview renders it, tests cover it.
 *
 * @returns {{ id: string, count?: number, amount?: number, tone: 'danger'|'warning'|'info', tab: string, status?: string, section?: string }[]}
 */
export function buildAdminTodo({
  orders = [],
  pendingRecharges = 0,
  unreadAlerts = 0,
  g2bulkBalance = null,
  now = Date.now(),
} = {}) {
  let awaitingFunds = 0;
  let awaitingDelivery = 0;
  let recentFailed = 0;

  for (const order of orders) {
    if (isOrderAwaitingSupplierFunds(order)) {
      awaitingFunds += 1;
      continue;
    }
    if (isOrderAwaitingDelivery(order)) {
      awaitingDelivery += 1;
      continue;
    }
    if (getAdminOrderOutcome(order) === 'failed') {
      const created = new Date(order?.created_at).getTime();
      if (Number.isFinite(created) && now - created <= RECENT_FAILED_WINDOW_MS) recentFailed += 1;
    }
  }

  const items = [];
  const balance = Number(g2bulkBalance);
  if (g2bulkBalance != null && Number.isFinite(balance) && balance < LOW_SUPPLIER_BALANCE_USD) {
    items.push({ id: 'lowG2bulk', amount: balance, tone: 'danger', tab: 'apis', section: 'g2bulk' });
  }
  if (awaitingFunds > 0) {
    items.push({ id: 'awaitingFunds', count: awaitingFunds, tone: 'danger', tab: 'orders', status: ORDER_STATUS_FILTER_IDS.AWAITING_SUPPLIER_FUNDS });
  }
  if (pendingRecharges > 0) {
    items.push({ id: 'recharges', count: pendingRecharges, tone: 'warning', tab: 'recharges' });
  }
  if (awaitingDelivery > 0) {
    items.push({ id: 'awaitingDelivery', count: awaitingDelivery, tone: 'warning', tab: 'orders', status: ORDER_STATUS_FILTER_IDS.AWAITING_DELIVERY });
  }
  if (recentFailed > 0) {
    items.push({ id: 'failed', count: recentFailed, tone: 'danger', tab: 'orders', status: ORDER_STATUS_FILTER_IDS.FAILED });
  }
  if (unreadAlerts > 0) {
    items.push({ id: 'alerts', count: unreadAlerts, tone: 'info', tab: 'inbox' });
  }
  return items;
}
