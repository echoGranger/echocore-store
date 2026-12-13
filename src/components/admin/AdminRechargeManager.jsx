import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Loader2,
  CheckCircle,
  XCircle,
  RefreshCw,
  HandCoins,
  FileText,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  History,
} from 'lucide-react';
import { Spinner } from '../routing/PageLoader';
import CopyButton from '../ui/CopyButton';
import AdminProofReceipt from './AdminProofReceipt';
import Modal from '../ui/Modal';
import ConfirmDialog from '../ui/ConfirmDialog';
import AdminManualBalanceCredit from './AdminManualBalanceCredit';
import AdminCustomerBalances from './AdminCustomerBalances';
import { formatMessage, formatMoney as formatMoneyI18n, formatDateTime } from '../../lib/i18n';
import {
  fetchAdminRechargeRequests,
  approveRechargeRequest,
  rejectRechargeRequest,
  expireStalePendingRecharges,
} from '../../lib/recharge';
import {
  canGrantExpiredSamBalance,
  getAdminRechargeDisplayStatus,
  getAdminRechargeStatusTone,
  isSamApiAwaitingPayment,
  needsLegacyManualReview,
} from '../../lib/adminRecharge';
import { isInvoiceReadyForRecharge } from '../../lib/invoices';
import { INVOICE_KIND } from '../../lib/invoiceBuilder';
import { getAdminUserWalletFlowPath } from '../../lib/adminRoutes';
import { getProfileUsername } from '../../lib/username';
import { getOrderPaymentMethodLabel, isManualApprovalMethod } from '../../lib/paymentMethods';
import UsdtTxnLink from './UsdtTxnLink';

const PAGE_SIZE = 25;

const FILTER_OPTIONS = [
  { id: 'all', labelKey: 'adminRechargeFilterAll' },
  { id: 'approved', labelKey: 'adminRechargeFilterApproved' },
  { id: 'payment_sent', labelKey: 'adminRechargeFilterAwaiting' },
  { id: 'pending', labelKey: 'adminRechargeFilterNew' },
  { id: 'rejected', labelKey: 'adminRechargeFilterRejected' },
  { id: 'cancelled', labelKey: 'adminRechargeFilterCancelled' },
];

const STATUS_LABEL_KEYS = {
  pending: 'adminRechargeStatusPending',
  payment_sent: 'adminRechargeStatusPaymentSent',
  approved: 'adminRechargeStatusApproved',
  rejected: 'adminRechargeStatusRejected',
  cancelled: 'adminRechargeStatusCancelled',
  sam_awaiting: 'adminRechargeStatusSamAwaiting',
};

function formatRechargeDate(value, lang) {
  if (!value) return '—';
  return formatDateTime(value, lang, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatMoney(value) {
  return formatMoneyI18n(value, { fallback: '—' });
}

function formatSyp(value) {
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return '—';
  return `${Math.round(n).toLocaleString('en-US')} SYP`;
}

function isSypPayCurrency(req) {
  return String(req?.pay_currency || '').toUpperCase() === 'SYP';
}

function sypPaidAmount(req) {
  const usd = parseFloat(req?.amount);
  const rate = parseFloat(req?.syp_per_usd_snapshot);
  if (!Number.isFinite(usd) || !Number.isFinite(rate) || rate <= 0) return null;
  return usd * rate;
}

function getPaymentMethodLabel(method, t) {
  return getOrderPaymentMethodLabel(method, t);
}

function RechargeStatusBadge({ displayStatus, t }) {
  const tone = getAdminRechargeStatusTone(displayStatus);
  const labelKey = STATUS_LABEL_KEYS[displayStatus];
  return (
    <span className={`admin-order-status admin-order-status--${tone}`}>
      {labelKey ? t[labelKey] : displayStatus}
    </span>
  );
}

/** Receipt row inside the expanded request details. */
function ProofReceipt({ path, t }) {
  return (
    <div className="py-2 border-b border-[var(--border)]/60">
      <div className="text-[11px] text-[var(--text-muted)] mb-1.5">{t.adminRechargeReceipt}</div>
      <AdminProofReceipt path={path} t={t} />
    </div>
  );
}

function DetailRow({ label, value, mono = false, dir }) {
  if (value == null || value === '') return null;
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-[var(--border)]/60 last:border-0">
      <span className="text-[11px] text-[var(--text-muted)] shrink-0">{label}</span>
      <span
        className={`text-xs text-end break-all ${mono ? 'font-mono text-[var(--text-sec)]' : 'font-semibold'}`}
        dir={dir}
      >
        {value}
      </span>
    </div>
  );
}

export default function AdminRechargeManager({
  t = {},
  lang = 'ar',
  onApproved,
  onNotify,
  paymentConfig = {},
}) {
  const navigate = useNavigate();
  const onNotifyRef = useRef(onNotify);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  }, [onNotify]);

  const notifyError = useCallback((message) => {
    onNotifyRef.current?.(message, 'error');
  }, []);

  const notifySuccess = useCallback((message) => {
    onNotifyRef.current?.(message, 'success');
  }, []);

  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [requests, setRequests] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [creditPreset, setCreditPreset] = useState(null);
  const [creditOpen, setCreditOpen] = useState(false);
  const [balancesRefreshKey, setBalancesRefreshKey] = useState(0);
  const [grantConfirmTarget, setGrantConfirmTarget] = useState(null);
  const [view, setView] = useState('log');
  const loadInFlightRef = useRef(false);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE) || 1);
  const safePage = Math.min(page, totalPages - 1);

  const load = useCallback(async (status = filter, pageIndex = safePage) => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    setLoading(true);
    try {
      try {
        await expireStalePendingRecharges(20);
      } catch (expireErr) {
        console.warn('expire_stale_pending_recharges:', expireErr);
      }

      const data = await fetchAdminRechargeRequests(status, {
        limit: PAGE_SIZE,
        offset: pageIndex * PAGE_SIZE,
      });
      setRequests(Array.isArray(data.rows) ? data.rows : []);
      setTotal(Number(data.total) || 0);
      setExpandedId(null);
    } catch (err) {
      notifyError(err.message);
      setRequests([]);
      setTotal(0);
    } finally {
      setLoading(false);
      loadInFlightRef.current = false;
    }
  }, [filter, safePage, notifyError]);

  useEffect(() => {
    load(filter, safePage);
  }, [load, filter, safePage]);

  useEffect(() => {
    if (page > 0 && page >= totalPages) {
      setPage(Math.max(0, totalPages - 1));
    }
  }, [page, totalPages]);

  const setFilterAndReset = (id) => {
    setFilter(id);
    setPage(0);
  };

  const toggleExpanded = (id) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  const handleApprove = async (requestId) => {
    setProcessingId(requestId);
    try {
      const result = await approveRechargeRequest(requestId);
      notifySuccess(
        `${t.rechargeApproved} +${formatMoney(result.amount)}`,
      );
      onApproved?.(result);
      setBalancesRefreshKey((key) => key + 1);
      await load(filter, safePage);
    } catch (err) {
      notifyError(String(err?.message || '').includes('txn_ref_already_approved')
        ? t.adminRechargeTxnAlreadyApproved
        : err.message);
    } finally {
      setProcessingId(null);
    }
  };

  const handleReject = async (requestId) => {
    setProcessingId(requestId);
    try {
      await rejectRechargeRequest(requestId, null);
      notifySuccess(t.rechargeRejected);
      await load(filter, safePage);
    } catch (err) {
      notifyError(err.message);
    } finally {
      setProcessingId(null);
    }
  };

  const openRecoveryCredit = (req) => {
    setCreditPreset({
      user: {
        id: req.user_id,
        name: req.user_name,
        username: req.username,
        email: req.user_email,
        balance: req.user_balance,
      },
      amount: req.amount,
      requestId: req.id,
      defaultReason: t.adminManualCreditReason_shamcashExpiredRecovery,
    });
    setGrantConfirmTarget(null);
    setCreditOpen(true);
  };

  const openCreditForUser = (user) => {
    setCreditPreset({
      user,
      amount: null,
      requestId: null,
    });
    setCreditOpen(true);
  };

  const closeCredit = () => {
    setCreditOpen(false);
    setCreditPreset(null);
  };

  const openWalletFlow = (req) => {
    const key = req.username || getProfileUsername(req) || req.user_id;
    if (!key) return;
    navigate(getAdminUserWalletFlowPath(key));
  };

  const rangeStart = total === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const rangeEnd = Math.min(total, (safePage + 1) * PAGE_SIZE);

  const renderActions = (req) => {
    const manual = needsLegacyManualReview(req, paymentConfig);
    const samAwaiting = isSamApiAwaitingPayment(req);
    const recoverable = canGrantExpiredSamBalance(req);
    const busy = processingId === req.id;
    const invoiceReady = isInvoiceReadyForRecharge(req, { isAdmin: true });

    const invoiceButton = invoiceReady ? (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          navigate(`/invoice/${INVOICE_KIND.RECHARGE}/${req.id}`);
        }}
        className="action-chip gap-1 text-xs !py-1.5"
        title={t.viewInvoice}
      >
        <FileText className="w-3.5 h-3.5" />
        {t.viewInvoice}
      </button>
    ) : null;

    return (
      <div
        className="flex flex-wrap gap-1.5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => openWalletFlow(req)}
          className="action-chip gap-1 text-xs !py-1.5"
          title={t.adminTrackPurchases}
        >
          <History className="w-3.5 h-3.5" />
          {t.adminTrackPurchases}
        </button>
        {manual ? (
          <>
            <button
              type="button"
              onClick={() => handleApprove(req.id)}
              disabled={busy}
              className="action-chip gap-1 text-xs !py-1.5"
              title={t.approveRecharge}
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle className="w-3.5 h-3.5" />}
              {t.approveRecharge}
            </button>
            <button
              type="button"
              onClick={() => handleReject(req.id)}
              disabled={busy}
              className="action-chip gap-1 text-xs !py-1.5 text-red-400 border-red-500/30 hover:bg-red-500/10"
              title={t.rejectRecharge}
            >
              <XCircle className="w-3.5 h-3.5" />
              {t.rejectRecharge}
            </button>
            {invoiceButton}
          </>
        ) : samAwaiting ? (
          <>
            <span className="text-[10px] text-[var(--text-muted)] leading-snug self-center max-w-[12rem]">
              {t.adminRechargeSamAwaitingHint}
            </span>
            {invoiceButton}
          </>
        ) : recoverable ? (
          <>
            <button
              type="button"
              onClick={() => setGrantConfirmTarget(req)}
              className="action-chip gap-1 text-xs !py-1.5"
              title={t.adminManualCreditGrant}
            >
              <HandCoins className="w-3.5 h-3.5" />
              {t.adminManualCreditGrant}
            </button>
            {invoiceButton}
          </>
        ) : (
          invoiceButton
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 min-w-0">
      <Modal open={creditOpen} onClose={closeCredit} size="lg" panelClassName="p-3 sm:p-4">
        <AdminManualBalanceCredit
          t={t}
          lang={lang}
          onNotify={onNotify}
          presetUser={creditPreset?.user || null}
          presetAmount={creditPreset?.amount ?? null}
          presetRequestId={creditPreset?.requestId || null}
          presetReason={creditPreset?.defaultReason || ''}
          onCredited={() => {
            closeCredit();
            setBalancesRefreshKey((key) => key + 1);
            load(filter, safePage);
          }}
        />
      </Modal>

      <div className="flex items-center gap-2">
        <div className="admin-segmented flex-1" role="tablist">
          {[
            { id: 'log', label: t.rechargeQueue },
            { id: 'balances', label: t.adminCustomerBalancesTitle },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              onClick={() => setView(tab.id)}
              className={`admin-segmented__btn${view === tab.id ? ' is-active' : ''}`}
            >
              <span className="truncate">{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => { setCreditPreset(null); setCreditOpen(true); }}
          className="btn btn-secondary p-2.5 shrink-0"
          title={t.adminPendingBalanceTools}
          aria-label={t.adminPendingBalanceTools}
        >
          <HandCoins className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {view === 'log' && (
      <section className="card overflow-hidden min-w-0">
        <div className="p-3 sm:p-5 border-b border-[var(--border)] space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>{t.adminRechargesTotalLabel}</span>
            <span className="flex items-center gap-2">
              <span className="font-mono font-black text-[var(--accent)] text-sm">
                {formatMessage(t.adminRechargeCount || '{count}', { count: total })}
              </span>
              <button
                type="button"
                onClick={() => load(filter, safePage)}
                className="sam-send__icon-btn"
                title={t.refresh}
                aria-label={t.refresh}
              >
                <RefreshCw className={`w-4 h-4${loading ? ' animate-spin' : ''}`} />
              </button>
            </span>
          </div>
          <div className="flex flex-nowrap sm:flex-wrap gap-2 overflow-x-auto pb-0.5 -mx-0.5 px-0.5">
            {FILTER_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setFilterAndReset(option.id)}
                className={`action-chip text-xs shrink-0 ${
                  filter === option.id
                    ? 'border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/10'
                    : ''
                }`}
              >
                {t[option.labelKey]}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center">
            <Spinner size="lg" className="mx-auto text-[var(--accent)]" />
          </div>
        ) : requests.length === 0 ? (
          <div className="p-10 text-center text-[var(--text-sec)] text-sm">
            {t.noRechargeRequests}
          </div>
        ) : (
          <>
            <div className="divide-y divide-[var(--border)]">
              {requests.map((req) => {
                const displayStatus = getAdminRechargeDisplayStatus(req);
                const expanded = expandedId === req.id;
                const amount = formatMoney(req.amount);
                const balanceAfter = req.balance_after != null ? formatMoney(req.balance_after) : null;
                const balanceBefore = req.balance_before != null ? formatMoney(req.balance_before) : null;
                const payIsSyp = isSypPayCurrency(req);
                const sypPaid = payIsSyp ? sypPaidAmount(req) : null;
                const currencyLabel = req.pay_currency
                  ? String(req.pay_currency).toUpperCase()
                  : null;

                return (
                  <div key={req.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(req.id)}
                      aria-expanded={expanded}
                      className="w-full text-start p-3 sm:p-4 hover:bg-[var(--accent)]/[0.04] transition-colors"
                    >
                      <div className="flex items-start gap-2.5 sm:gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-sm truncate">
                              {req.user_name || t.adminUsersUnnamed}
                            </span>
                            {req.username && (
                              <span className="text-[10px] font-mono text-[var(--text-muted)]" dir="ltr">
                                @{req.username}
                              </span>
                            )}
                            <RechargeStatusBadge displayStatus={displayStatus} t={t} />
                          </div>
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                            <span className="font-mono font-black text-[var(--accent)] text-base">
                              {amount}
                            </span>
                            <span className="text-xs text-[var(--text-sec)]">
                              {getPaymentMethodLabel(req.payment_method, t)}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {formatRechargeDate(req.created_at, lang)}
                            </span>
                          </div>
                          {balanceAfter && (
                            <div className="text-[11px] font-mono text-emerald-400/90">
                              {t.adminRechargeBalanceAfter}: {balanceAfter}
                            </div>
                          )}
                          {(req.payment_txn_ref || req.payment_proof_path) && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[var(--text-sec)]" dir="ltr">
                              {req.payment_txn_ref && <span>{req.payment_txn_ref}</span>}
                              {req.txn_ref_conflict && (
                                <span className="font-sans font-bold text-red-300">⚠ {t.adminRechargeTxnConflictShort}</span>
                              )}
                              {req.payment_proof_path && <span aria-label={t.adminRechargeReceipt}>🧾</span>}
                            </div>
                          )}
                          {!expanded && (
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {t.adminRechargeExpandHint}
                            </div>
                          )}
                        </div>
                        <ChevronDown
                          className={`w-5 h-5 text-[var(--text-muted)] shrink-0 mt-0.5 transition-transform ${
                            expanded ? 'rotate-180' : ''
                          }`}
                          aria-hidden
                        />
                      </div>
                    </button>

                    {expanded && (
                      <div className="px-3 sm:px-4 pb-4 space-y-3 bg-[var(--bg-primary)]/35 border-t border-[var(--border)]/70">
                        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]/60 p-3 mt-3">
                          <DetailRow
                            label={t.adminRechargeBalanceBefore}
                            value={balanceBefore}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeAmount}
                            value={amount}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargePayCurrency}
                            value={currencyLabel}
                            dir="ltr"
                          />
                          {payIsSyp && sypPaid != null && (
                            <DetailRow
                              label={t.adminRechargeSypPaid}
                              value={formatSyp(sypPaid)}
                              mono
                              dir="ltr"
                            />
                          )}
                          {payIsSyp && req.syp_per_usd_snapshot != null && (
                            <DetailRow
                              label={t.adminRechargeSypRate}
                              value={String(req.syp_per_usd_snapshot)}
                              mono
                              dir="ltr"
                            />
                          )}
                          <DetailRow
                            label={t.adminRechargeBalanceAfter}
                            value={balanceAfter}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeCurrentBalance}
                            value={req.user_balance != null ? formatMoney(req.user_balance) : null}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeReference}
                            value={req.reference || null}
                            mono
                            dir="ltr"
                          />
                          {req.payment_txn_ref && (
                            <div className="flex items-center justify-between gap-3 py-1.5 border-b border-[var(--border)]/60">
                              <span className="text-[11px] text-[var(--text-muted)] shrink-0">{t.adminRechargeTxnRef}</span>
                              <span className="flex items-center gap-2 min-w-0">
                                <span className="text-xs font-mono text-[var(--text-sec)] break-all" dir="ltr">{req.payment_txn_ref}</span>
                                <CopyButton value={req.payment_txn_ref} label={t.copyCode || 'Copy'} copiedLabel={t.copied || 'Copied'} />
                              </span>
                            </div>
                          )}
                          <UsdtTxnLink req={req} t={t} />
                          {req.payment_proof_path && <ProofReceipt path={req.payment_proof_path} t={t} />}
                          <DetailRow
                            label={t.paymentMethod}
                            value={getPaymentMethodLabel(req.payment_method, t)}
                          />
                          <DetailRow
                            label={t.email}
                            value={req.user_email || null}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeDate}
                            value={formatRechargeDate(req.created_at, lang)}
                          />
                          <DetailRow
                            label={t.adminRechargeReviewedAt}
                            value={req.reviewed_at ? formatRechargeDate(req.reviewed_at, lang) : null}
                          />
                          <DetailRow
                            label={t.adminRechargeUpdatedAt}
                            value={req.updated_at ? formatRechargeDate(req.updated_at, lang) : null}
                          />
                          <DetailRow
                            label={t.adminRechargeSamInvoice}
                            value={req.sam_invoice_id || null}
                            mono
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeSamStatus}
                            value={req.sam_invoice_status || null}
                            dir="ltr"
                          />
                          <DetailRow
                            label={t.adminRechargeSamExpires}
                            value={req.sam_invoice_expires_at
                              ? formatRechargeDate(req.sam_invoice_expires_at, lang)
                              : null}
                          />
                          <DetailRow
                            label={t.adminRechargeAdminNote}
                            value={req.admin_note || null}
                          />
                          <DetailRow
                            label={t.adminRechargeRequestId}
                            value={req.id}
                            mono
                            dir="ltr"
                          />
                        </div>
                        {req.txn_ref_conflict && (
                          <div className="rounded-xl border border-red-400/40 bg-red-500/10 px-3 py-2.5 text-xs text-red-200 leading-relaxed" role="alert">
                            {t.adminRechargeTxnConflict}
                          </div>
                        )}
                        {req.status === 'payment_sent' && isManualApprovalMethod(req.payment_method) && (
                          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-100 leading-relaxed">
                            {req.payment_method === 'USDT'
                              ? t.adminRechargeVerifyUsdtHint
                              : formatMessage(t.adminRechargeVerifyHint, { reference: req.reference || '' })}
                          </div>
                        )}
                        {renderActions(req)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="p-3 sm:p-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--text-muted)]">
                {formatMessage(t.adminCustomerBalancesPageRange || '{from}–{to} of {total}', {
                  from: rangeStart,
                  to: rangeEnd,
                  total,
                })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 0 || loading}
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
                  disabled={safePage >= totalPages - 1 || loading}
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
      )}

      {view === 'balances' && (
        <AdminCustomerBalances
          t={t}
          onNotify={onNotify}
          refreshKey={balancesRefreshKey}
          onSelectForCredit={openCreditForUser}
        />
      )}

      <ConfirmDialog
        open={!!grantConfirmTarget}
        title={t.adminManualCreditGrantConfirmTitle}
        message={grantConfirmTarget ? formatMessage(t.adminManualCreditGrantConfirmBody, {
          amount: formatMoney(grantConfirmTarget.amount || 0),
          user: grantConfirmTarget.user_name || t.adminUsersUnnamed,
        }) : ''}
        confirmLabel={t.adminManualCreditGrantConfirmAction}
        cancelLabel={t.cancel}
        variant="primary"
        onConfirm={() => grantConfirmTarget && openRecoveryCredit(grantConfirmTarget)}
        onCancel={() => setGrantConfirmTarget(null)}
      />


    </div>
  );
}
