import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  BadgeCheck,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import ConfirmDialog from '../ui/ConfirmDialog';
import Modal from '../ui/Modal';
import AdminUserDetail from './AdminUserDetail';
import {
  adminNotifyUser,
  adminUnverifyUser,
  adminVerifyUser,
  fetchAdminUsers,
  isUserRowBanned,
  isUserRowVerified,
} from '../../lib/adminModeration';
import {
  getAdminDashboardPath,
  getAdminOrdersPath,
  getAdminUserPath,
  resolveAdminUserRouteParamFromPath,
} from '../../lib/adminRoutes';
import { getProfileUsername } from '../../lib/username';
import { formatMessage, formatMoney } from '../../lib/i18n';
import { getProfileAdminLabel, getProfileDisplayName, profileNamesDiffer } from '../../lib/username';
import { useNotify } from '../../hooks/useNotify';

const PAGE_SIZE = 10;

const STATUS_FILTERS = [
  { id: 'all', labelKey: 'adminUsersFilterAll' },
  { id: 'verified', labelKey: 'adminUsersFilterVerified' },
  { id: 'unverified', labelKey: 'adminUsersFilterUnverified' },
  { id: 'banned', labelKey: 'adminUsersFilterBanned' },
  { id: 'active', labelKey: 'adminUsersFilterActive' },
];

const BALANCE_FILTERS = [
  { id: 'all', labelKey: 'adminCustomerBalancesFilterAll' },
  { id: 'positive', labelKey: 'adminCustomerBalancesFilterPositive' },
  { id: 'zero', labelKey: 'adminCustomerBalancesFilterZero' },
];

/** Order-by presets (maps to admin_list_users p_order_by). */
const ORDER_OPTIONS = [
  { id: 'created_at', labelKey: 'adminUsersOrderNewest' },
  { id: 'balance', labelKey: 'adminUsersOrderTopWallet' },
  { id: 'total_spent', labelKey: 'adminUsersOrderBestCustomer' },
  { id: 'order_count', labelKey: 'adminUsersOrderMostOrders' },
  { id: 'name', labelKey: 'adminUsersOrderName' },
  { id: 'username', labelKey: 'adminUsersOrderUsername' },
];

function userInitials(row) {
  const label = getProfileDisplayName(row) || row?.username || row?.email || '?';
  const parts = String(label).trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(label).slice(0, 2).toUpperCase();
}

export default function AdminUsersManager({
  t = {},
  lang = 'ar',
  onNotify,
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const routeUserParam = resolveAdminUserRouteParamFromPath(location.pathname);
  const { notifyError, notifySuccess } = useNotify(onNotify);

  const [usersLoading, setUsersLoading] = useState(true);
  const [users, setUsers] = useState([]);
  const [totalUsers, setTotalUsers] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [balanceFilter, setBalanceFilter] = useState('all');
  const [orderBy, setOrderBy] = useState('created_at');

  const [messageTarget, setMessageTarget] = useState(null);
  const [messageKind, setMessageKind] = useState('announcement');
  const [messageTitle, setMessageTitle] = useState('');
  const [messageBody, setMessageBody] = useState('');
  const [messageSending, setMessageSending] = useState(false);

  const [verifyTarget, setVerifyTarget] = useState(null);
  const [verifyLoading, setVerifyLoading] = useState(false);

  const totalPages = Math.max(1, Math.ceil(totalUsers / PAGE_SIZE) || 1);
  const safePage = Math.min(page, totalPages - 1);

  const loadUsers = useCallback(async (
    query = search,
    pageIndex = safePage,
    status = statusFilter,
    bal = balanceFilter,
    order = orderBy,
  ) => {
    setUsersLoading(true);
    try {
      const { rows, total } = await fetchAdminUsers(
        query,
        PAGE_SIZE,
        pageIndex * PAGE_SIZE,
        {
          orderBy: order,
          balanceFilter: bal,
          statusFilter: status,
        },
      );
      setUsers(Array.isArray(rows) ? rows : []);
      setTotalUsers(Number(total) || 0);
    } catch (err) {
      notifyError(err.message);
      setUsers([]);
      setTotalUsers(0);
    } finally {
      setUsersLoading(false);
    }
  }, [notifyError, search, safePage, statusFilter, balanceFilter, orderBy]);

  useEffect(() => {
    if (!routeUserParam) {
      loadUsers(search, safePage, statusFilter, balanceFilter, orderBy);
    }
  }, [routeUserParam, loadUsers, search, safePage, statusFilter, balanceFilter, orderBy]);

  useEffect(() => {
    if (page > 0 && page >= totalPages) {
      setPage(Math.max(0, totalPages - 1));
    }
  }, [page, totalPages]);

  const handleSearch = (event) => {
    event.preventDefault();
    setPage(0);
    setSearch(searchInput.trim());
  };

  const setStatus = (id) => {
    setStatusFilter(id);
    setPage(0);
  };

  const setBalance = (id) => {
    setBalanceFilter(id);
    setPage(0);
  };

  const setOrder = (id) => {
    setOrderBy(id);
    setPage(0);
  };

  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setStatusFilter('all');
    setBalanceFilter('all');
    setOrderBy('created_at');
    setPage(0);
  };

  const rangeStart = totalUsers === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const rangeEnd = Math.min(totalUsers, (safePage + 1) * PAGE_SIZE);
  const hasActiveFilters = search
    || statusFilter !== 'all'
    || balanceFilter !== 'all'
    || orderBy !== 'created_at';

  const handleVerifyConfirm = async () => {
    if (!verifyTarget?.id) return;
    setVerifyLoading(true);
    try {
      if (isUserRowVerified(verifyTarget)) {
        await adminUnverifyUser(verifyTarget.id);
        notifySuccess(formatMessage(t.adminUnverifySuccess, { name: verifyTarget.name || verifyTarget.email }));
      } else {
        await adminVerifyUser(verifyTarget.id);
        notifySuccess(formatMessage(t.adminVerifySuccess, { name: verifyTarget.name || verifyTarget.email }));
      }
      setVerifyTarget(null);
      await loadUsers();
    } catch (err) {
      notifyError(err.message);
    } finally {
      setVerifyLoading(false);
    }
  };

  const handleDirectMessage = async (event) => {
    event.preventDefault();
    if (!messageTarget?.id || !messageTitle.trim() || !messageBody.trim()) {
      notifyError(t.adminBroadcastRequired);
      return;
    }
    setMessageSending(true);
    try {
      await adminNotifyUser(messageTarget.id, {
        kind: messageKind,
        title: messageTitle.trim(),
        body: messageBody.trim(),
      });
      notifySuccess(formatMessage(t.adminUserMessageSent, { name: messageTarget.name || messageTarget.email }));
      setMessageTarget(null);
      setMessageTitle('');
      setMessageBody('');
    } catch (err) {
      notifyError(err.message);
    } finally {
      setMessageSending(false);
    }
  };

  const broadcastKindLabel = useMemo(() => ({
    announcement: t.adminBroadcastKindAnnouncement,
    warning: t.adminBroadcastKindWarning,
    maintenance: t.adminBroadcastKindMaintenance,
  }), [t]);

  if (routeUserParam) {
    return (
      <AdminUserDetail
        t={t}
        lang={lang}
        userRouteParam={routeUserParam}
        onBack={() => navigate(getAdminDashboardPath('users'))}
        onNotify={onNotify}
        onOpenOrders={(username) => navigate(getAdminOrdersPath({ username }))}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section className="card overflow-hidden">
        <div className="p-3 sm:p-4 border-b border-[var(--border)] space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>{t.adminUsersTotalLabel}</span>
            <span className="font-mono font-black text-[var(--accent)] text-sm">
              {formatMessage(t.adminUsersCount || '{count}', { count: totalUsers })}
            </span>
          </div>
          <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
            <div className="input flex items-center gap-2 flex-1 min-w-[10rem] !py-0 !px-2.5">
              <Search className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] pointer-events-none" aria-hidden />
              <input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                className="flex-1 min-w-0 bg-transparent border-0 outline-none shadow-none py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                placeholder={t.adminUsersSearchPlaceholder}
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">{t.adminUsersOrderBy}</span>
              <select
                value={orderBy}
                onChange={(e) => setOrder(e.target.value)}
                className="input !py-2 text-xs min-w-[9rem]"
              >
                {ORDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {t[opt.labelKey] || opt.id}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="action-chip !h-9 text-xs gap-1.5">
              <Search className="w-3.5 h-3.5" />
              {t.adminUsersSearch}
            </button>
            <button
              type="button"
              onClick={() => loadUsers(search, safePage, statusFilter, balanceFilter, orderBy)}
              className="action-chip !h-9 text-xs gap-1.5"
              title={t.refresh}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            {hasActiveFilters && (
              <button type="button" onClick={clearFilters} className="action-chip !h-9 text-xs">
                {t.clearSearch}
              </button>
            )}
          </form>
          <div className="flex flex-wrap gap-1.5 admin-chip-row">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatus(f.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                  statusFilter === f.id
                    ? 'border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/10'
                    : 'border-[var(--border)] text-[var(--text-sec)] hover:text-[var(--text)]'
                }`}
              >
                {t[f.labelKey] || f.id}
              </button>
            ))}
            <span className="w-px self-stretch bg-[var(--border)] mx-0.5 hidden sm:block" aria-hidden />
            {BALANCE_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setBalance(f.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                  balanceFilter === f.id
                    ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                    : 'border-[var(--border)] text-[var(--text-sec)] hover:text-[var(--text)]'
                }`}
              >
                {t[f.labelKey] || f.id}
              </button>
            ))}
          </div>
        </div>

        {usersLoading ? (
          <div className="p-8 text-center">
            <Loader2 className="w-5 h-5 animate-spin mx-auto text-[var(--accent)]" />
          </div>
        ) : users.length === 0 ? (
          <p className="text-sm text-[var(--text-sec)] text-center py-8">{t.adminUsersEmpty}</p>
        ) : (
          <>
            <div className="divide-y divide-[var(--border)]">
              {users.map((row) => {
                const banned = isUserRowBanned(row);
                const verified = isUserRowVerified(row);
                const bal = parseFloat(row.balance || 0);
                const spent = parseFloat(row.total_spent || 0);
                const ordersN = Number(row.order_count || 0);
                return (
                  <div
                    key={row.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate(getAdminUserPath(getProfileUsername(row) || row.id))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        navigate(getAdminUserPath(getProfileUsername(row) || row.id));
                      }
                    }}
                    className="admin-user-row admin-user-row--compact flex items-center gap-2.5 px-3 sm:px-4 py-2.5"
                  >
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                        banned
                          ? 'bg-red-500/15 text-red-300'
                          : verified
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-[var(--accent)]/12 text-[var(--accent)]'
                      }`}
                      aria-hidden
                    >
                      {userInitials(row)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs font-semibold text-[var(--accent)] truncate">
                          {getProfileAdminLabel(row, t.adminUsersUnnamed)}
                        </span>
                        {verified && (
                          <span className="admin-user-badge admin-user-badge--verified shrink-0">
                            {t.adminUserVerifiedShort || t.adminUserVerified}
                          </span>
                        )}
                        {banned && (
                          <span className="admin-user-badge admin-user-badge--banned shrink-0">
                            {t.adminUserBannedBadge}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate" dir="ltr">
                        {row.email}
                        {profileNamesDiffer(row) ? ` · ${getProfileDisplayName(row)}` : ''}
                      </div>
                    </div>
                    <div className="hidden sm:flex items-center gap-3 text-[11px] font-mono text-[var(--text-sec)] shrink-0 tabular-nums">
                      <span title={t.balance} className="text-emerald-400/90">{formatMoney(bal)}</span>
                      <span title={t.adminUsersColSpent} className="text-[var(--text-muted)]">
                        {t.adminUsersColSpentShort}: ${spent.toFixed(0)}
                      </span>
                      <span title={t.adminUsersColOrders} className="text-[var(--text-muted)]">
                        {ordersN} {t.adminUsersColOrdersShort}
                      </span>
                    </div>
                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => setVerifyTarget(row)}
                        className="p-1.5 rounded-lg border border-[var(--border)] text-[var(--text-sec)] hover:text-[var(--accent)] hover:border-[var(--accent)]/40 transition-colors"
                        title={verified ? t.adminUnverifyUser : t.adminVerifyUser}
                      >
                        <BadgeCheck className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMessageTarget(row);
                          setMessageKind('announcement');
                          setMessageTitle('');
                          setMessageBody('');
                        }}
                        className="p-1.5 rounded-lg border border-[var(--border)] text-[var(--text-sec)] hover:text-[var(--accent)] hover:border-[var(--accent)]/40 transition-colors"
                        title={t.adminUserMessage}
                      >
                        <Bell className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-3 sm:p-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--text-muted)]">
                {formatMessage(t.adminCustomerBalancesPageRange || '{from}–{to} of {total}', {
                  from: rangeStart,
                  to: rangeEnd,
                  total: totalUsers,
                })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 0 || usersLoading}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="action-chip gap-1 text-xs disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                  {t.prev || 'Prev'}
                </button>
                <span className="text-xs font-mono text-[var(--text-sec)] min-w-[4.5rem] text-center">
                  {safePage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1 || usersLoading}
                  onClick={() => setPage((p) => p + 1)}
                  className="action-chip gap-1 text-xs disabled:opacity-40"
                >
                  {t.next || 'Next'}
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <ConfirmDialog
        open={!!verifyTarget}
        title={isUserRowVerified(verifyTarget) ? t.adminUnverifyConfirmTitle : t.adminVerifyConfirmTitle}
        message={formatMessage(isUserRowVerified(verifyTarget) ? t.adminUnverifyConfirmMessage : t.adminVerifyConfirmMessage, { name: verifyTarget?.name || verifyTarget?.email || '' })}
        confirmLabel={isUserRowVerified(verifyTarget) ? t.adminUnverifyUser : t.adminVerifyUser}
        cancelLabel={t.cancel}
        loading={verifyLoading}
        onConfirm={handleVerifyConfirm}
        onCancel={() => !verifyLoading && setVerifyTarget(null)}
      />

      <Modal
        open={!!messageTarget}
        onClose={messageSending ? undefined : () => setMessageTarget(null)}
        closeOnBackdrop={!messageSending}
        closeOnEscape={!messageSending}
        size="md"
        panelClassName="p-5"
        scrollable={false}
        ariaLabelledBy="admin-direct-message-title"
      >
        <form onSubmit={handleDirectMessage} className="space-y-3">
          <h3 id="admin-direct-message-title" className="text-lg font-bold">{formatMessage(t.adminUserMessageTitle, { name: messageTarget?.name || messageTarget?.email })}</h3>
          <div className="inbox-filter-bar">
            {['announcement', 'warning'].map((kind) => (
              <button key={kind} type="button" onClick={() => setMessageKind(kind)} className={`inbox-filter-chip ${messageKind === kind ? 'inbox-filter-chip--active' : ''}`}>{broadcastKindLabel[kind]}</button>
            ))}
          </div>
          <input value={messageTitle} onChange={(e) => setMessageTitle(e.target.value)} className="input w-full" placeholder={t.adminBroadcastTitlePlaceholder} maxLength={120} />
          <textarea value={messageBody} onChange={(e) => setMessageBody(e.target.value)} className="input w-full min-h-[120px]" placeholder={t.adminBroadcastBodyPlaceholder} maxLength={2000} />
          <div className="flex gap-2">
            <button type="submit" disabled={messageSending} className="btn btn-primary flex-1">{messageSending ? t.sending : t.adminUserMessageSend}</button>
            <button type="button" disabled={messageSending} onClick={() => setMessageTarget(null)} className="btn btn-secondary flex-1">{t.cancel}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}