import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  HandCoins,
  PackageCheck,
  Send,
  ShoppingCart,
  TrendingUp,
  Wallet,
  XCircle,
  Zap,
} from 'lucide-react';
import AdminDashSection from './AdminDashSection';
import AdminSupplierWalletsCard from '../ui/AdminSupplierWalletsCard';
import AdminSamTransfer from './AdminSamTransfer';
import AdminPendingRecharges from './AdminPendingRecharges';
import {
  getAdminApisPath,
  getAdminDashboardPath,
  getAdminOrdersPath,
  getAdminPaymentsPath,
} from '../../lib/adminRoutes';
import { getSypPerUsd } from '../../lib/rechargeCurrency';
import { computeAdminProfitMetrics } from '../../lib/adminProfitMetrics';
import { buildAdminTodo } from '../../lib/adminTodo';
import { formatMessage, formatMoney } from '../../lib/i18n';

const TODO_ICON = {
  lowG2bulk: Wallet,
  awaitingFunds: AlertTriangle,
  recharges: HandCoins,
  awaitingDelivery: PackageCheck,
  failed: XCircle,
  alerts: Bell,
};

const TODO_TEXT_KEY = {
  lowG2bulk: 'adminTodoLowG2bulk',
  awaitingFunds: 'adminTodoAwaitingFunds',
  recharges: 'adminTodoRecharges',
  awaitingDelivery: 'adminTodoAwaitingDelivery',
  failed: 'adminTodoFailed',
  alerts: 'adminTodoAlerts',
};

/**
 * Dashboard home: what happened today, what needs the admin, the wallets, and the send tool.
 * Lifetime charts live on the Profits page — one link away, not stacked here.
 */
export default function AdminOverviewPanel({
  t = {},
  lang = 'ar',
  navigate,
  catalogStats,
  totalOrders,
  totalRevenue,
  orders = [],
  offers = [],
  games = [],
  loadingOrders = false,
  inboxUnreadCount = 0,
  g2bulkWallet,
  g2bulkError,
  g2bulkFetched,
  samWallets,
  samError,
  samNotConfigured,
  samFetched,
  supplierWalletsLoading,
  refreshSupplierWallets,
  paymentConfig = {},
  onNotify,
}) {
  const sypPerUsd = getSypPerUsd(paymentConfig);
  const [pendingRecharges, setPendingRecharges] = useState(0);
  const Chevron = lang === 'ar' ? ChevronLeft : ChevronRight;

  const today = useMemo(
    () => computeAdminProfitMetrics(orders, offers, { periodDays: 1, chartDays: 1, games, lang, topLimit: 1 }),
    [orders, offers, games, lang],
  );

  const todo = useMemo(() => buildAdminTodo({
    orders,
    pendingRecharges,
    unreadAlerts: inboxUnreadCount,
    g2bulkBalance: g2bulkFetched && g2bulkWallet ? g2bulkWallet.balance : null,
  }), [orders, pendingRecharges, inboxUnreadCount, g2bulkFetched, g2bulkWallet]);

  const go = (path, state) => navigate(path, state ? { state } : undefined);

  const openTodo = (item) => {
    if (item.tab === 'orders') return go(getAdminOrdersPath({ status: item.status }));
    if (item.tab === 'apis') return go(getAdminApisPath({ section: item.section }));
    return go(getAdminDashboardPath(item.tab));
  };

  const openExchangeRateSettings = () => {
    const target = getAdminPaymentsPath({ focusSypRate: true });
    go(target.pathname, target.state);
  };

  const todoText = (item) => formatMessage(t[TODO_TEXT_KEY[item.id]] || item.id, {
    count: item.count,
    amount: item.amount != null ? formatMoney(item.amount) : '',
  });

  return (
    <div className="admin-overview space-y-4 sm:space-y-6">
      <section className="admin-today" aria-label={t.adminTodayTitle}>
        <div className="admin-today__tile">
          <ShoppingCart className="admin-today__icon" aria-hidden="true" />
          <span className="admin-today__label">{t.adminTodayOrders}</span>
          <span className="admin-today__value">{loadingOrders ? '…' : today.completedOrders}</span>
        </div>
        <div className="admin-today__tile">
          <BarChart3 className="admin-today__icon" aria-hidden="true" />
          <span className="admin-today__label">{t.adminTodaySales}</span>
          <span className="admin-today__value" dir="ltr">{loadingOrders ? '…' : formatMoney(today.totalRevenue)}</span>
        </div>
        <div className="admin-today__tile admin-today__tile--profit">
          <TrendingUp className="admin-today__icon" aria-hidden="true" />
          <span className="admin-today__label">{t.adminTodayProfit}</span>
          <span className="admin-today__value" dir="ltr">{loadingOrders ? '…' : formatMoney(today.grossProfit)}</span>
        </div>
      </section>

      <section className="card admin-todo" aria-labelledby="admin-todo-title">
        <h2 id="admin-todo-title" className="admin-todo__title">{t.adminTodoTitle}</h2>
        {todo.length === 0 ? (
          <p className="admin-todo__clear">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            {loadingOrders ? t.loading : t.adminTodoAllClear}
          </p>
        ) : (
          <ul className="admin-todo__list">
            {todo.map((item) => {
              const Icon = TODO_ICON[item.id] || AlertTriangle;
              return (
                <li key={item.id}>
                  <button type="button" onClick={() => openTodo(item)} className={`admin-todo__item admin-todo__item--${item.tone}`}>
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1 min-w-0 text-start">{todoText(item)}</span>
                    <Chevron className="w-4 h-4 shrink-0 opacity-60" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <AdminPendingRecharges
        t={t}
        onNotify={onNotify}
        onOpenAll={() => go(getAdminDashboardPath('recharges'))}
        hideWhenEmpty
        onCountChange={setPendingRecharges}
      />

      <AdminSupplierWalletsCard
        t={t}
        lang={lang}
        variant="card"
        g2bulkBalance={g2bulkWallet != null ? g2bulkWallet.balance : null}
        g2bulkUsername={g2bulkWallet?.username}
        g2bulkError={g2bulkError}
        g2bulkFetched={g2bulkFetched}
        samWallets={samWallets}
        samError={samError}
        samNotConfigured={samNotConfigured}
        samFetched={samFetched}
        loading={supplierWalletsLoading}
        sypPerUsd={sypPerUsd}
        onRefresh={refreshSupplierWallets}
        onOpenDashboard={() => go(getAdminApisPath())}
        onOpenPayments={() => go(getAdminApisPath())}
        onOpenExchangeRate={openExchangeRateSettings}
        goToLabel={t.adminOverviewGoWallets}
        onGoToPage={() => go(getAdminApisPath({ section: 'sam' }))}
      />

      {!samNotConfigured && (
        <AdminDashSection title={t.adminOverviewSendTitle} icon={Send}>
          <AdminSamTransfer
            t={t}
            lang={lang}
            bare
            onError={(msg) => { if (msg) onNotify?.(msg, 'error'); }}
            onSuccess={(msg) => { if (msg) onNotify?.(msg, 'success'); }}
            // Wait out Sam's one-minute window (5 ShamCash requests) before re-reading balances.
            onTransferComplete={() => window.setTimeout(() => refreshSupplierWallets?.(), 70 * 1000)}
          />
        </AdminDashSection>
      )}

      <section className="card admin-glance" aria-labelledby="admin-glance-title">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 id="admin-glance-title" className="admin-todo__title !mb-0">{t.adminGlanceTitle}</h2>
          <button type="button" onClick={() => go(getAdminDashboardPath('profits'))} className="admin-glance__link">
            {t.adminGlanceProfits}
            <Chevron className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="admin-glance__grid">
          <button type="button" onClick={() => go(getAdminOrdersPath())} className="admin-glance__tile">
            <ShoppingCart className="admin-glance__icon" aria-hidden="true" />
            <span className="admin-glance__value">{totalOrders}</span>
            <span className="admin-glance__label">{t.totalOrders}</span>
          </button>
          <button type="button" onClick={() => go(getAdminDashboardPath('profits'))} className="admin-glance__tile">
            <BarChart3 className="admin-glance__icon" aria-hidden="true" />
            <span className="admin-glance__value" dir="ltr">${totalRevenue}</span>
            <span className="admin-glance__label">{t.totalRevenue}</span>
          </button>
          <button type="button" onClick={() => go(getAdminDashboardPath('products'))} className="admin-glance__tile">
            <Gamepad2 className="admin-glance__icon" aria-hidden="true" />
            <span className="admin-glance__value">{catalogStats.games}</span>
            <span className="admin-glance__label">{t.catalogGames}</span>
          </button>
          <button type="button" onClick={() => go(getAdminDashboardPath('products'))} className="admin-glance__tile">
            <Zap className="admin-glance__icon" aria-hidden="true" />
            <span className="admin-glance__value">{catalogStats.topupPacks + catalogStats.giftCodes}</span>
            <span className="admin-glance__label">{t.adminGlancePacks}</span>
          </button>
        </div>
      </section>
    </div>
  );
}
