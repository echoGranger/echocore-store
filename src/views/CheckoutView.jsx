import { useEffect, useMemo, useState } from 'react';
import { Gift, Info, Loader2, Wallet } from 'lucide-react';
import TopupFlow from '../components/checkout/TopupFlow';
import { AnimatedValue, CheckoutHead, CurrencySwitch, OptionRow, PayBar, StepPanel } from '../components/checkout/CheckoutParts';
import { PAYMENT_METHOD_DEFS, hasAnyTopupReady } from '../lib/paymentMethods';
import { formatMessage } from '../lib/i18n';
import { getAdminGiftPath, getAdminDashboardPath } from '../lib/adminRoutes';
import { getFulfillmentUnavailableMessage, inspectFulfillmentAvailability } from '../lib/fulfillmentAvailability';
import { isCommerceBlockedDuringMaintenance } from '../lib/siteStatus';
import { useDisplayCurrency } from '../lib/displayCurrency';
import { useNotify } from '../hooks/useNotify';
import { getOfferDisplayName } from '../lib/offerDisplay';
import { brandUserText } from '../lib/branding';

/**
 * Cart checkout. Paid from the balance; when it's short, the same top-up flow as the wallet page
 * opens inline with the cart on top, and comes back here once the money is in.
 */
export default function CheckoutView({
  t,
  lang = 'ar',
  user,
  cart,
  games = [],
  offers = [],
  submitOrder,
  onComplete,
  currentBalance = 0,
  paymentConfig = {},
  onNotify,
  navigate,
  siteStatus = null,
  onRechargePaid,
  onRefreshPaymentConfig,
}) {
  const { notifyError } = useNotify(onNotify);
  const money = useDisplayCurrency(paymentConfig, t);
  const [isProcessing, setIsProcessing] = useState(false);
  const [topupOpen, setTopupOpen] = useState(false);
  const [stockCheck, setStockCheck] = useState({ loading: false, available: true, message: '' });
  /** Extra client guard — blocks double-tap before React re-renders disabled state */
  const clickLock = useMemo(() => ({ locked: false }), []);

  const totalNum = cart.reduce((s, i) => s + (parseFloat(i.price) || 0), 0);
  const balance = Number(currentBalance) || 0;
  const hasEnough = balance + 1e-9 >= totalNum;
  const shortBy = Math.max(0, Math.round((totalNum - balance) * 100) / 100);
  const topupReady = hasAnyTopupReady(paymentConfig);
  const maintenanceBlocked = isCommerceBlockedDuringMaintenance(siteStatus, user);

  useEffect(() => {
    onRefreshPaymentConfig?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hasEnough && topupReady && cart.length > 0) setTopupOpen(true);
  }, [hasEnough, topupReady, cart.length]);

  useEffect(() => {
    if (!hasEnough || cart.length === 0) {
      setStockCheck({ loading: false, available: true, message: '' });
      return undefined;
    }
    let cancelled = false;
    setStockCheck((prev) => ({ ...prev, loading: true }));
    inspectFulfillmentAvailability(cart.map((item) => ({ offer_id: item.id, quantity: 1 })))
      .then((result) => {
        if (cancelled) return;
        setStockCheck({
          loading: false,
          available: !!result?.available,
          message: result?.available ? '' : getFulfillmentUnavailableMessage(result, t),
        });
      })
      .catch(() => {
        if (!cancelled) setStockCheck({ loading: false, available: false, message: t.fulfillmentSupplierUnreachable });
      });
    return () => { cancelled = true; };
  }, [hasEnough, cart, t]);

  const pay = async () => {
    if (isProcessing || clickLock.locked) return;
    if (maintenanceBlocked) { notifyError(t.maintenanceCommerceBlocked); return; }
    if (!cart?.length) { notifyError(t.cartEmptyOrUnavailable || t.emptyCart); return; }
    clickLock.locked = true;
    setIsProcessing(true);
    try {
      onComplete(await submitOrder(cart, 'balance'));
    } catch (e) {
      notifyError(`${t.checkoutFailed}: ${e.message || ''}`);
    } finally {
      setIsProcessing(false);
      clickLock.locked = false;
    }
  };

  if (user?.role === 'admin') {
    return (
      <div className="max-w-xl mx-auto mt-4 sm:mt-6 px-2 animate-fade-in">
        <div className="card p-8 md:p-10 text-center border border-pink-500/20 bg-pink-500/5">
          <Gift className="w-12 h-12 mx-auto text-pink-300 mb-4" />
          <h2 className="text-2xl font-black mb-2">{t.adminCannotPurchaseTitle}</h2>
          <p className="text-sm text-[var(--text-sec)] leading-relaxed max-w-md mx-auto mb-6">{t.adminCannotPurchaseDesc}</p>
          {navigate && (
            <button
              type="button"
              onClick={() => navigate(getAdminGiftPath({ returnTo: getAdminDashboardPath('users') }))}
              className="btn btn-primary"
            >
              {t.adminGiftProduct}
            </button>
          )}
        </div>
      </div>
    );
  }

  const summary = (
    <section className="ck-card ck-receipt" aria-label={t.orderSummary}>
      {cart.map((item, index) => (
        <div key={`${item.id}:${index}`} className="ck-receipt__row">
          <span className="truncate">{brandUserText(getOfferDisplayName(item, lang, { games, relatedOffers: offers }))}</span>
          <span><bdi>{money.big(item.price)}</bdi></span>
        </div>
      ))}
      <div className="ck-receipt__total">
        <span>{t.orderTotal}</span>
        <AnimatedValue value={money.big(totalNum)} className="ck-receipt__big" />
      </div>
    </section>
  );

  const head = (
    <CheckoutHead kicker={t.checkout} title={t.orderSummary} onBack={() => navigate('/cart')} backLabel={`${t.back} ${t.cart}`} />
  );

  if (topupOpen && topupReady && cart.length > 0) {
    return (
      <div className="ck pb-4">
        {head}
        {hasEnough && (
          <button type="button" className="ck-btn ck-btn--primary ck-btn--block" onClick={() => setTopupOpen(false)}>
            {t.buyEnoughNow}
          </button>
        )}
        <TopupFlow
          t={t}
          lang={lang}
          user={user}
          paymentConfig={paymentConfig}
          onNotify={onNotify}
          onRechargePaid={onRechargePaid}
          navigate={navigate}
          siteStatus={siteStatus}
          balance={balance}
          neededUsd={shortBy || 1}
          onDone={() => setTopupOpen(false)}
          item={(
            <>
              {summary}
              <section className="ck-card">
                <OptionRow
                  method={PAYMENT_METHOD_DEFS.balance}
                  title={t.buyPayFromBalance}
                  desc={formatMessage(t.buyBalanceShort, { balance: money.big(balance), amount: money.big(shortBy) })}
                  warn
                  selected={false}
                  disabled
                  onSelect={() => {}}
                />
                <p className="ck-hint">{t.buyTopupExplain}</p>
              </section>
            </>
          )}
        />
      </div>
    );
  }

  const blocked = isProcessing || cart.length === 0 || !hasEnough || stockCheck.loading || !stockCheck.available;

  return (
    <StepPanel stepKey="cart-review" direction={1}>
      <div className="ck pb-4">
        {head}
        {summary}

        <section className="ck-card">
          <div className="ck-row" style={{ justifyContent: 'space-between' }}>
            <h2 className="ck-h">{t.buyStepPay}</h2>
            <CurrencySwitch money={money} t={t} />
          </div>
          <div className="ck-options" role="radiogroup" aria-label={t.buyStepPay}>
            <OptionRow
              method={PAYMENT_METHOD_DEFS.balance}
              title={t.buyPayFromBalance}
              desc={hasEnough
                ? formatMessage(t.buyBalanceAfter, { amount: money.big(balance - totalNum) })
                : formatMessage(t.buyBalanceShort, { balance: money.big(balance), amount: money.big(shortBy) })}
              warn={!hasEnough}
              side={money.big(balance)}
              selected={hasEnough}
              disabled={!hasEnough}
              onSelect={() => {}}
            />
          </div>
          {!hasEnough && !topupReady && <p className="ck-hint is-warn">{t.topupUnavailable}</p>}
          {!hasEnough && topupReady && (
            <button type="button" className="ck-btn ck-btn--ghost ck-btn--block" onClick={() => setTopupOpen(true)}>
              <Wallet className="w-4 h-4" aria-hidden="true" />
              {t.recharge}
            </button>
          )}
        </section>

        {hasEnough && !stockCheck.loading && !stockCheck.available && (
          <div className="ck-warn" role="alert"><Info className="w-4 h-4" aria-hidden="true" /><span>{stockCheck.message || t.fulfillmentOutOfStock}</span></div>
        )}

        <PayBar money={money} t={t} amountUsd={totalNum}>
          <button type="button" className="ck-btn ck-btn--primary ck-btn--block" disabled={blocked} onClick={pay}>
            {isProcessing || stockCheck.loading ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
            {isProcessing ? t.processing : formatMessage(t.buyPayNow, { amount: money.big(totalNum) })}
          </button>
        </PayBar>
      </div>
    </StepPanel>
  );
}
