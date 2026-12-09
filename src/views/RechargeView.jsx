import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import TopupFlow from '../components/checkout/TopupFlow';
import { CheckoutHead } from '../components/checkout/CheckoutParts';

/** Wallet top-up page. The flow itself is shared with the buy and cart pages (TopupFlow). */
export default function RechargeView({
  t,
  lang,
  navigate,
  user,
  currentBalance,
  paymentConfig = {},
  onNotify,
  onRechargePaid,
  onRefreshPaymentConfig,
  siteStatus = null,
}) {
  const location = useLocation();
  const returnTo = location.state?.returnTo;
  const balance = typeof currentBalance === 'number' ? currentBalance : (user?.balance || 0);

  // An admin may have changed the payment settings since the app loaded.
  useEffect(() => {
    onRefreshPaymentConfig?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="ck pb-4">
      <CheckoutHead
        title={t.rechargeTitle}
        kicker={t.topupKicker}
        onBack={() => navigate(returnTo || '/')}
        backLabel={returnTo ? t.back : t.backToHome}
      />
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
        onDone={returnTo ? () => navigate(returnTo) : undefined}
      />
    </div>
  );
}
