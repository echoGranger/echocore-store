import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Clock3, ImagePlus, Info, Loader2, X } from 'lucide-react';
import SamInvoicePaymentPanel from '../SamInvoicePaymentPanel';
import CopyButton from '../ui/CopyButton';
import {
  cancelMyRechargeRequest,
  canUserRecharge,
  createRechargeRequest,
  getMyActiveRechargeRequest,
  markRechargePaymentSent,
  RECHARGE_MAX,
  RECHARGE_MIN,
  RECHARGE_PRESETS,
  validateRechargeAmount,
} from '../../lib/recharge';
import {
  getOrderPaymentMethodLabel,
  getTopupMethods,
  getUsdtNetworks,
  isApiWalletMode,
  isValidUsdtHash,
  normalizeUsdtHash,
} from '../../lib/paymentMethods';
import { createRechargeInvoice, mapSamRechargeError } from '../../lib/samApi';
import { PAYMENT_PROOF_MAX_BYTES, proofErrorKey, uploadPaymentProof } from '../../lib/paymentProof';
import { buildRechargeCompletedMessage } from '../../lib/rechargeCurrency';
import { useDisplayCurrency } from '../../lib/displayCurrency';
import { formatMessage } from '../../lib/i18n';
import { logClientError } from '../../lib/siteLogs';
import { isCommerceBlockedDuringMaintenance } from '../../lib/siteStatus';
import { useNotify } from '../../hooks/useNotify';
import { AnimatedValue, Fold, OptionRow, PayBar, Segmented, StepPanel } from './CheckoutParts';

const usdt = (value) => `${(Number.parseFloat(value) || 0).toFixed(2)} USDT`;
const cents = (value) => Math.ceil((Number(value) || 0) * 100 - 1e-6) / 100;

async function cancelQuietly(requestId) {
  if (!requestId) return;
  try {
    await cancelMyRechargeRequest(requestId);
  } catch (err) {
    console.error('Failed to cancel recharge:', err);
  }
}

/**
 * Topping up the balance — the same flow on the wallet page and inside a purchase.
 * In a purchase, pass `item` (the product summary) and `neededUsd` (what the balance is short):
 * the amount starts at exactly that, and `onDone` runs once the money is in.
 */
export default function TopupFlow({
  t = {},
  lang = 'ar',
  user,
  paymentConfig = {},
  onNotify,
  onRechargePaid,
  navigate,
  siteStatus = null,
  item = null,
  neededUsd = null,
  onDone,
  balance = 0,
}) {
  const { notifyError, notifySuccess } = useNotify(onNotify);
  const reduce = useReducedMotion();
  const money = useDisplayCurrency(paymentConfig, t);
  const inPurchase = neededUsd != null;

  const methods = useMemo(() => getTopupMethods(t, paymentConfig), [t, paymentConfig]);
  const networks = useMemo(() => getUsdtNetworks(paymentConfig), [paymentConfig]);
  const maintenanceBlocked = isCommerceBlockedDuringMaintenance(siteStatus, user);
  const allowed = canUserRecharge(user) && !maintenanceBlocked;

  const needAmount = inPurchase ? Math.min(RECHARGE_MAX, Math.max(RECHARGE_MIN, cents(neededUsd))) : null;
  const presets = useMemo(() => {
    if (!inPurchase) return RECHARGE_PRESETS;
    return [needAmount, ...RECHARGE_PRESETS.filter((a) => a > needAmount)].slice(0, 6);
  }, [inPurchase, needAmount]);

  const [method, setMethod] = useState(methods[0]?.id || 'ShamCash');
  const [amount, setAmount] = useState(inPurchase ? needAmount : 10);
  const [custom, setCustom] = useState('');
  const [stage, setStage] = useState('loading');
  const [direction, setDirection] = useState(1);
  const [active, setActive] = useState(null);
  const [processing, setProcessing] = useState(false);
  const [invoiceError, setInvoiceError] = useState('');
  const [expiredAmount, setExpiredAmount] = useState(null);
  const [completed, setCompleted] = useState(null);
  const [network, setNetwork] = useState(networks[0]?.id || 'TRC20');
  const [hash, setHash] = useState('');
  const [hashTouched, setHashTouched] = useState(false);
  const [proofFile, setProofFile] = useState(null);
  const [proofPreview, setProofPreview] = useState('');
  const [proofError, setProofError] = useState('');

  const isUsdt = method === 'USDT';
  const typedUsd = custom ? (isUsdt ? cents(custom) : money.toUsd(custom)) : null;
  const effectiveAmount = typedUsd ?? amount;
  const { valid: amountValid, value: amountValue } = validateRechargeAmount(effectiveAmount);
  const payCurrency = !isUsdt && money.currency === 'SYP' && isApiWalletMode(paymentConfig) ? 'SYP' : 'USD';
  const bigFor = (usd) => (isUsdt ? usdt(usd) : money.big(usd));

  const go = (next, dir = 1) => {
    setDirection(dir);
    setStage(next);
  };

  useEffect(() => {
    if (!methods.some((m) => m.id === method) && methods[0]) setMethod(methods[0].id);
  }, [methods, method]);

  useEffect(() => {
    if (!networks.some((n) => n.id === network) && networks[0]) setNetwork(networks[0].id);
  }, [networks, network]);

  // Receipt preview URL (revoked when replaced or on leave).
  useEffect(() => {
    if (!proofFile) {
      setProofPreview('');
      return undefined;
    }
    const url = URL.createObjectURL(proofFile);
    setProofPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [proofFile]);

  const handlePaid = useCallback((completion) => {
    const credited = completion?.creditedAmount ?? completion?.amount ?? active?.amount;
    if (completion?.newBalance != null) {
      onRechargePaid?.({ userId: completion?.userId || user?.id, newBalance: completion.newBalance, amount: credited });
    }
    setCompleted({
      requestId: completion?.requestId || active?.requestId,
      amount: credited,
      requestedAmount: completion?.requestedAmount ?? active?.amount,
      creditedAmount: credited,
      paidAmount: completion?.paidAmount,
      payCurrency: completion?.payCurrency || active?.payCurrency,
      sypPerUsd: completion?.sypPerUsd ?? active?.sypPerUsd,
      newBalance: completion?.newBalance ?? balance,
    });
    setActive(null);
    setInvoiceError('');
    go('completed');
    notifySuccess(t.rechargeSuccess);
  }, [active, balance, notifySuccess, onRechargePaid, t.rechargeSuccess, user?.id]);

  // Latest closure for the one-time resume effect below.
  const handlePaidRef = useRef(handlePaid);
  useEffect(() => { handlePaidRef.current = handlePaid; });

  // Once the money is in during a purchase, hand back to the purchase.
  useEffect(() => {
    if (stage !== 'completed' || !onDone) return undefined;
    const timer = window.setTimeout(() => onDone(completed), reduce ? 300 : 1100);
    return () => window.clearTimeout(timer);
  }, [stage, onDone, completed, reduce]);

  // Resume a top-up that is already open (same request on the wallet page and in a purchase).
  useEffect(() => {
    if (!allowed) {
      setStage('amount');
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        let existing = await getMyActiveRechargeRequest();
        if (cancelled || !existing?.requestId) return;
        const m = existing.paymentMethod;

        if (m === 'ShamCash' && isApiWalletMode(paymentConfig)) {
          if (!existing.invoice?.samInvoiceId) {
            try {
              existing = { ...existing, invoice: await createRechargeInvoice({ requestId: existing.requestId, paymentMethod: m }) };
            } catch (err) {
              await cancelQuietly(existing.requestId);
              if (!cancelled) setInvoiceError(mapSamRechargeError(err, t));
              return;
            }
          }
          if (cancelled) return;
          setMethod('ShamCash');
          setActive(existing);
          setStage('payment');
          return;
        }

        if (m === 'USDT') {
          setMethod('USDT');
          setActive(existing);
          setStage(existing.status === 'payment_sent' ? 'pending' : 'payment');
          return;
        }

        // Retired methods: a claimed payment still waits for an admin; an unpaid one can't continue.
        if (existing.status === 'payment_sent') {
          setActive(existing);
          setStage('pending');
        } else {
          await cancelQuietly(existing.requestId);
        }
      } catch (err) {
        console.error('Failed to load active recharge:', err);
      } finally {
        if (!cancelled) setStage((s) => (s === 'loading' ? 'amount' : s));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  const start = async () => {
    if (!user?.id) { notifyError(t.loginRequired); return; }
    if (maintenanceBlocked) { notifyError(t.maintenanceCommerceBlocked); return; }
    if (!amountValid) { notifyError(t.rechargeAmountRange); return; }

    setProcessing(true);
    setInvoiceError('');
    setExpiredAmount(null);
    try {
      const request = await createRechargeRequest(amountValue, method, payCurrency);
      if (method === 'ShamCash') {
        try {
          const invoice = await createRechargeInvoice({ requestId: request.requestId, paymentMethod: 'ShamCash' });
          setActive({ ...request, invoice });
          go('payment');
        } catch (err) {
          await cancelQuietly(request.requestId);
          notifyError(mapSamRechargeError(err, t));
          logClientError('recharge_invoice_failed', {
            severity: 'danger',
            error: err,
            metadata: { paymentMethod: method, requestId: request.requestId, amount: amountValue },
          });
        }
        return;
      }
      setActive(request);
      setHash('');
      setHashTouched(false);
      setProofFile(null);
      go('payment');
    } catch (err) {
      notifyError(err.message || t.rechargeFailed);
      logClientError('recharge_failed', { severity: 'danger', error: err, metadata: { paymentMethod: method, amount: amountValue } });
    } finally {
      setProcessing(false);
    }
  };

  const backToAmount = async ({ ask = false } = {}) => {
    if (ask && !window.confirm(t.rechargeCancelConfirm)) return;
    if (active?.requestId && stage === 'payment') await cancelQuietly(active.requestId);
    setActive(null);
    setInvoiceError('');
    setCompleted(null);
    go('amount', -1);
  };

  const onInvoiceExpired = () => {
    const amt = Number(active?.amount);
    if (Number.isFinite(amt) && amt > 0) {
      setAmount(amt);
      setCustom('');
      setExpiredAmount(amt);
    }
    setActive(null);
    go('amount', -1);
  };

  const chooseProof = (file) => {
    setProofError('');
    if (!file) return;
    if (!/^image\//.test(file.type)) { setProofError(t.rechargeProofImageOnly); return; }
    if (file.size > PAYMENT_PROOF_MAX_BYTES * 8) { setProofError(t.rechargeProofTooBig); return; }
    setProofFile(file);
  };

  const hashValid = isValidUsdtHash(network, hash);
  const sendUsdt = async () => {
    setHashTouched(true);
    if (!active?.requestId || !hashValid) return;
    setProcessing(true);
    setProofError('');
    try {
      let proofPath = null;
      if (proofFile) {
        try {
          proofPath = await uploadPaymentProof({ userId: user?.id, requestId: active.requestId, file: proofFile });
        } catch (err) {
          setProofError(err?.message === 'proof_too_big' ? t.rechargeProofTooBig : t.rechargeProofUploadFailed);
          return;
        }
      }
      const result = await markRechargePaymentSent(active.requestId, {
        txnRef: normalizeUsdtHash(network, hash),
        proofPath,
        network,
      });
      setActive((prev) => ({ ...prev, ...result, paymentMethod: 'USDT' }));
      go('pending');
      notifySuccess(t.rechargePendingApproval);
    } catch (err) {
      const key = proofErrorKey(err?.message);
      if (key) setProofError(t[key] || err.message);
      else notifyError(err.message || t.rechargeFailed);
    } finally {
      setProcessing(false);
    }
  };

  if (!allowed) {
    return (
      <div className="ck-state">
        <span className="ck-state__icon"><Info className="w-7 h-7" aria-hidden="true" /></span>
        <p className="ck-state__text">{maintenanceBlocked ? t.maintenanceCommerceBlocked : t.adminRechargeNotAllowed}</p>
      </div>
    );
  }

  if (stage === 'loading') {
    return (
      <div className="ck">
        {item}
        <div className="ck-skeleton" />
        <div className="ck-skeleton" style={{ height: '9rem' }} />
      </div>
    );
  }

  /* ── Money is in ── */
  if (stage === 'completed' && completed) {
    return (
      <StepPanel stepKey="completed" direction={direction}>
        {item}
        <div className="ck-state ck-state--ok" role="status">
          <motion.span
            className="ck-state__icon"
            initial={reduce ? false : { scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 420, damping: 18 }}
          >
            <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
          </motion.span>
          <span className="ck-state__title">{t.rechargeSuccess}</span>
          <p className="ck-state__text">{buildRechargeCompletedMessage({ completed, t, formatMessage })}</p>
          {inPurchase ? (
            <span className="ck-hint">{t.topupBackToOrder}</span>
          ) : (
            <div className="ck-row" style={{ width: '100%' }}>
              {completed.requestId && (
                <button type="button" className="ck-btn ck-btn--ghost ck-btn--grow" onClick={() => navigate(`/invoice/recharge/${completed.requestId}`)}>
                  {t.viewInvoice}
                </button>
              )}
              <button type="button" className="ck-btn ck-btn--primary ck-btn--grow" onClick={() => backToAmount()}>
                {t.rechargeAgain}
              </button>
            </div>
          )}
        </div>
      </StepPanel>
    );
  }

  /* ── Waiting for an admin (USDT) ── */
  if (stage === 'pending' && active) {
    const label = getOrderPaymentMethodLabel(active.paymentMethod, t);
    return (
      <StepPanel stepKey="pending" direction={direction}>
        {item}
        <div className="ck-state ck-state--wait" role="status">
          <span className="ck-state__icon"><Clock3 className="w-8 h-8" aria-hidden="true" /></span>
          <span className="ck-state__title">{t.topupPendingTitle}</span>
          <p className="ck-state__text">
            {formatMessage(t.topupPendingText, { amount: money.usd(active.amount), method: label })}
          </p>
          {inPurchase && <p className="ck-hint">{t.topupPendingOrderHint}</p>}
          <button type="button" className="ck-btn ck-btn--ghost ck-btn--sm" onClick={() => navigate('/')}>
            {t.backToHome}
          </button>
        </div>
      </StepPanel>
    );
  }

  /* ── Paying ── */
  if (stage === 'payment' && active) {
    if (active.paymentMethod === 'ShamCash') {
      return (
        <StepPanel stepKey="pay-shamcash" direction={direction}>
          {item}
          {active.invoice?.samInvoiceId ? (
            <SamInvoicePaymentPanel
              t={t}
              lang={lang}
              methodLabel={t.shamCash}
              invoice={active.invoice}
              onPaid={handlePaid}
              onExpired={onInvoiceExpired}
              onNotify={onNotify}
              autoOpenPaymentPopup
              paidRedirectKey="samInvoiceRechargeRedirecting"
              expiredDescKey="samInvoiceExpiredRechargeDesc"
              autoConfirmNoteKey="samInvoiceRechargeAutoConfirmNote"
            />
          ) : (
            <div className="ck-state">
              <span className="ck-state__icon"><AlertTriangle className="w-7 h-7" aria-hidden="true" /></span>
              <p className="ck-state__text">{invoiceError || t.samInvoiceCreateFailed}</p>
            </div>
          )}
          <button type="button" className="ck-link" onClick={() => backToAmount()}>{t.rechargeCancelRequest}</button>
        </StepPanel>
      );
    }

    const net = networks.find((n) => n.id === network) || networks[0];
    const showHashError = hashTouched && hash.trim() !== '' && !hashValid;
    return (
      <StepPanel stepKey="pay-usdt" direction={direction}>
        {item}
        <section className="ck-total">
          <span className="ck-label">{t.usdtSendExactly}</span>
          <span className="ck-total__big" dir="ltr">{usdt(active.amount)}</span>
          <span className="ck-total__rate">{t.usdtFeeNote}</span>
        </section>

        <section className="ck-card">
          <span className="ck-label">{t.usdtNetwork}</span>
          {networks.length > 1 ? (
            <Segmented
              wide
              label={t.usdtNetwork}
              value={network}
              onChange={(id) => { setNetwork(id); setHashTouched(false); }}
              options={networks.map((n) => ({ id: n.id, label: t[`usdtNetwork${n.id}`] || n.id }))}
            />
          ) : (
            <span className="ck-chip" style={{ justifySelf: 'start' }}>{t[`usdtNetwork${net?.id}`] || net?.id}</span>
          )}
          <span className="ck-label">{t.usdtAddress}</span>
          <div className="ck-address">
            <code dir="ltr">{net?.address}</code>
            <CopyButton value={net?.address} label={t.copyCode} copiedLabel={t.copied} />
          </div>
          <div className="ck-warn" role="note">
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            <span>{formatMessage(t.usdtNetworkWarn, { network: t[`usdtNetwork${net?.id}`] || net?.id })}</span>
          </div>
        </section>

        <section className="ck-card">
          <label className="ck-label" htmlFor="topup-usdt-hash">{t.usdtHashLabel}</label>
          <input
            id="topup-usdt-hash"
            className={`ck-input${showHashError ? ' is-invalid' : ''}`}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            placeholder={network === 'BEP20' ? '0x…' : 'a1b2c3…'}
            value={hash}
            onChange={(e) => { setHash(e.target.value); setProofError(''); }}
            onBlur={() => setHashTouched(true)}
            aria-invalid={showHashError || undefined}
            aria-describedby="topup-usdt-hash-hint"
          />
          <span id="topup-usdt-hash-hint" className={`ck-hint${showHashError ? ' is-error' : ''}`}>
            {showHashError ? t.usdtHashInvalid : t.usdtHashHint}
          </span>

          <span className="ck-label">{t.usdtReceiptLabel}</span>
          {proofFile ? (
            <div className="ck-file">
              {proofPreview && <img src={proofPreview} alt="" />}
              <span className="ck-hint" style={{ flex: 1 }}>{t.rechargeProofReady}</span>
              <button type="button" className="ck-back" onClick={() => setProofFile(null)} aria-label={t.rechargeProofRemove}>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <label className="ck-drop">
              <ImagePlus className="w-5 h-5" aria-hidden="true" />
              {t.rechargeProofUpload}
              <input type="file" accept="image/*" className="sr-only" onChange={(e) => { chooseProof(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
          {proofError && <p className="ck-hint is-error" role="alert">{proofError}</p>}
        </section>

        <button type="button" className="ck-link" style={{ justifySelf: 'center' }} onClick={() => backToAmount({ ask: true })}>
          {t.rechargeCancelRequest}
        </button>

        <PayBar t={t} bigText={usdt(active.amount)} smallText="">
          <button type="button" className="ck-btn ck-btn--primary ck-btn--block" disabled={processing || !hashValid} onClick={sendUsdt}>
            {processing ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
            {processing ? t.processing : t.usdtIveSent}
          </button>
        </PayBar>
      </StepPanel>
    );
  }

  /* ── Choose amount and method ── */
  const guide = isUsdt ? (t.topupGuideUsdt || []) : (t.topupGuideShamcash || []);
  return (
    <StepPanel stepKey="amount" direction={direction}>
      {item}

      {!inPurchase && (
        <div className="ck-balance">
          <span className="ck-label">{t.currentBalance}</span>
          <AnimatedValue value={money.big(balance)} className="ck-balance__value" />
        </div>
      )}

      {methods.length === 0 && (
        <div className="ck-warn" role="alert">
          <AlertTriangle className="w-4 h-4" aria-hidden="true" />
          <span>{t.topupUnavailable}</span>
        </div>
      )}
      {invoiceError && (
        <div className="ck-warn" role="alert"><AlertTriangle className="w-4 h-4" aria-hidden="true" /><span>{invoiceError}</span></div>
      )}
      {expiredAmount != null && !invoiceError && (
        <div className="ck-warn" role="status"><Clock3 className="w-4 h-4" aria-hidden="true" /><span>{t.rechargeInvoiceExpiredRetry}</span></div>
      )}

      {methods.length > 0 && (
        <>
          <section className="ck-card">
            <h2 className="ck-h">{inPurchase ? t.topupHowMuchPurchase : t.topupHowMuch}</h2>
            <div className="ck-amounts">
              {presets.map((a, index) => {
                const on = !custom && amount === a;
                const exact = inPurchase && index === 0;
                return (
                  <button
                    key={a}
                    type="button"
                    className={`ck-amount${on ? ' is-on' : ''}`}
                    aria-pressed={on}
                    onClick={() => { setAmount(a); setCustom(''); }}
                  >
                    {on && (
                      <motion.span
                        layoutId="topup-amount-glow"
                        className="ck-amount__glow"
                        transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 38 }}
                      />
                    )}
                    <span className="ck-amount__main"><bdi>{bigFor(a)}</bdi></span>
                    {exact ? (
                      <span className="ck-amount__tag">{t.topupExactNeed}</span>
                    ) : (
                      !isUsdt && money.rate && <span className="ck-amount__sub"><bdi>{money.other(a)}</bdi></span>
                    )}
                  </button>
                );
              })}
            </div>
            <input
              className="ck-input"
              inputMode="decimal"
              dir="ltr"
              aria-label={t.customAmount}
              placeholder={`${t.customAmount} (${isUsdt ? 'USDT' : (money.currency === 'SYP' ? t.currencySypUnit : t.currencyUsdShort)})`}
              value={custom}
              onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ''))}
            />
            {custom && !amountValid && (
              <span className="ck-hint is-error">
                {formatMessage(t.topupRange, { min: bigFor(RECHARGE_MIN), max: bigFor(RECHARGE_MAX) })}
              </span>
            )}
          </section>

          <section className="ck-card">
            <h2 className="ck-h">{t.topupPayWith}</h2>
            <div className="ck-options" role="radiogroup" aria-label={t.topupPayWith}>
              {methods.map((m) => (
                <OptionRow
                  key={m.id}
                  method={m}
                  title={m.name}
                  desc={m.desc}
                  selected={method === m.id}
                  onSelect={() => { setMethod(m.id); setCustom(''); }}
                />
              ))}
            </div>
            {!isUsdt && payCurrency === 'SYP' && <p className="ck-hint">{t.rechargeSypPartialCreditNote}</p>}
          </section>

          {guide.length > 0 && (
            <Fold icon={Info} title={t.topupHowItWorks}>
              <ol className="ck-steps">{guide.map((line) => <li key={line}>{line}</li>)}</ol>
            </Fold>
          )}

          <PayBar
            money={isUsdt ? null : money}
            t={t}
            bigText={amountValid ? bigFor(amountValue) : '—'}
            smallText={amountValid && !isUsdt ? money.other(amountValue) : ''}
          >
            <button type="button" className="ck-btn ck-btn--primary ck-btn--block" disabled={!amountValid || processing} onClick={start}>
              {processing ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
              {processing
                ? t.processing
                : formatMessage(inPurchase ? t.topupContinuePurchase : t.topupContinue, { amount: amountValid ? bigFor(amountValue) : '' })}
            </button>
          </PayBar>
        </>
      )}

    </StepPanel>
  );
}
