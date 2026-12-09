import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { BadgeCheck, Gift, History, Info, Loader2, Ticket, Wallet, Zap } from 'lucide-react';
import EmptyState from '../components/ui/EmptyState';
import BackButton from '../components/ui/BackButton';
import CharnameField from '../components/catalog/CharnameField';
import ServerIdField from '../components/catalog/ServerIdField';
import { ManualCustomerFields, ManualDeliveryInfo } from '../components/catalog/ManualDelivery';
import { EventComparePrice } from '../components/events/EventParts';
import TopupFlow from '../components/checkout/TopupFlow';
import {
  AnimatedValue,
  CheckoutHead,
  CurrencySwitch,
  Fold,
  ItemSummary,
  OptionRow,
  PayBar,
  Segmented,
  StepPanel,
  StepProgress,
} from '../components/checkout/CheckoutParts';
import { isVoucherGame } from '../lib/catalogUtils';
import {
  cleanCustomerInputs,
  customerFieldLabel,
  invalidCustomerFields,
  isManualGame,
  manualCheckoutErrorMessage,
  missingCustomerFields,
} from '../lib/manualProducts';
import { PAYMENT_METHOD_DEFS, hasAnyTopupReady } from '../lib/paymentMethods';
import { formatMessage } from '../lib/i18n';
import { renderRichTextLinks } from '../lib/richText';
import { getGameDisplayName, getOfferDisplayName, getOfferHowTo } from '../lib/offerDisplay';
import { getGameOfferPath, resolveOfferRoute } from '../lib/offerRoutes';
import { brandUserText } from '../lib/branding';
import { getSavedGamePlayerEntry } from '../lib/gamePlayerUid';
import { getAdminGiftPath } from '../lib/adminRoutes';
import { g2bulkCheckPlayer, g2bulkGetTopupMeta } from '../lib/g2bulk';
import { getFulfillmentUnavailableMessage, inspectFulfillmentAvailability } from '../lib/fulfillmentAvailability';
import { markOrderFulfillAllowed } from '../lib/orderAccess';
import {
  buildTopupMetaFlags,
  buildTopupMetaFromGame,
  gameShowsCharnameField,
  isCharnameComplete,
} from '../lib/gameTopupFields';
import { gameShowsServerField, resolvePlayerServerForOrder } from '../lib/gameServers';
import { couponErrorMessage, validateInfluencerCoupon } from '../lib/coupons';
import { resolveCustomerUnitPrice } from '../lib/partnerPricing';
import { fetchMyOfferUnitPrices } from '../lib/offerWholesale';
import { getGameCardImageUrl } from '../lib/gameImages';
import { presetImageUrl } from '../lib/imageUtils';
import { useDisplayCurrency } from '../lib/displayCurrency';
import { useNotify } from '../hooks/useNotify';

function isPlayerCheckValid(validation) {
  return validation?.valid === 'valid'
    || validation?.valid === true
    || validation?.valid === 'true'
    || validation?.success !== false;
}

/**
 * Buying one pack, in short steps: who it's for → how to pay → review and pay.
 * Every purchase is paid from the balance; when the balance is short, the shared top-up flow
 * opens right here (with the item on top) and comes back to the review once the money is in.
 */
export default function BuyView({
  t = {},
  lang,
  navigate,
  user,
  games = [],
  offers = [],
  currentBalance = 0,
  onPurchase,
  paymentConfig = {},
  onNotify,
  loadingCatalog = false,
  partnerTier = null,
  onRechargePaid,
  siteStatus = null,
}) {
  const { notifyError } = useNotify(onNotify);
  const { gameSlug, offerSlug } = useParams();
  const reduce = useReducedMotion();
  const money = useDisplayCurrency(paymentConfig, t);

  const { offer, game } = resolveOfferRoute(offers, games, { gameSlug, offerSlug });

  const [playerUid, setPlayerUid] = useState('');
  const [playerServer, setPlayerServer] = useState('');
  const [playerCharname, setPlayerCharname] = useState('');
  const [customerInputs, setCustomerInputs] = useState({});
  const [topupMeta, setTopupMeta] = useState(() => buildTopupMetaFromGame(null));
  const [redemptionChoice, setRedemptionChoice] = useState('uid');
  const [isProcessing, setIsProcessing] = useState(false);
  const [step, setStep] = useState(null);
  const [direction, setDirection] = useState(1);
  const [detailsTouched, setDetailsTouched] = useState(false);
  const [checkingPlayer, setCheckingPlayer] = useState(false);
  const [playerError, setPlayerError] = useState('');
  const [verified, setVerified] = useState(null); // { key, name }
  const [topupOpen, setTopupOpen] = useState(false);

  const [couponInput, setCouponInput] = useState('');
  const [couponApplying, setCouponApplying] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState(null);
  const [couponError, setCouponError] = useState('');

  const catalogLoading = loadingCatalog || (!offer && offers.length === 0);
  const isValidOffer = !!(offer && game);
  const needsUid = isValidOffer && (game.redemption_method === 'uid' || game.redemption_method === 'both');
  const needsCode = isValidOffer && (game.redemption_method === 'redeem_code' || game.redemption_method === 'both');
  const isBoth = isValidOffer && game.redemption_method === 'both';
  const isManual = isValidOffer && isManualGame(game);
  const isVoucherOnly = isValidOffer && isVoucherGame(game) && !isManual;
  const showUidForm = needsUid && (!isBoth || redemptionChoice === 'uid') && !isVoucherOnly && !isManual;
  const needsServerField = showUidForm && gameShowsServerField(game, topupMeta);
  const needsCharnameField = showUidForm && gameShowsCharnameField(game, topupMeta);
  const hasDetailsStep = isValidOffer && (showUidForm || isManual || isBoth);

  const steps = hasDetailsStep ? ['details', 'pay', 'review'] : ['pay', 'review'];
  const currentStep = step && steps.includes(step) ? step : steps[0];
  const stepIndex = steps.indexOf(currentStep);

  /* ── Price (partner tier / influencer coupon / public) ── */
  const partnerMarkup = partnerTier?.markupPercent != null ? Number(partnerTier.markupPercent) : null;
  const publicPrice = offer ? parseFloat(offer._publicPrice ?? offer.price) : 0;
  const [influencerUnitPrice, setInfluencerUnitPrice] = useState(null);

  useEffect(() => {
    if (!offer?.id || partnerMarkup != null || !appliedCoupon?.code) {
      setInfluencerUnitPrice(null);
      return undefined;
    }
    let cancelled = false;
    fetchMyOfferUnitPrices([offer.id], appliedCoupon.code).then((map) => {
      if (cancelled) return;
      const row = map?.[offer.id] || map?.[String(offer.id)];
      const unit = Number(row?.unitPrice ?? row?.unit_price);
      setInfluencerUnitPrice(Number.isFinite(unit) && unit > 0 ? unit : null);
    });
    return () => { cancelled = true; };
  }, [offer?.id, partnerMarkup, appliedCoupon?.code]);

  const price = (() => {
    if (!offer) return 0;
    if (partnerMarkup != null) {
      if (offer._partnerPriced && Number.isFinite(Number(offer.price))) return Number(offer.price);
      return resolveCustomerUnitPrice(offer, { partnerMarkupPercent: partnerMarkup });
    }
    if (appliedCoupon && influencerUnitPrice != null) return influencerUnitPrice;
    if (appliedCoupon) {
      return resolveCustomerUnitPrice(offer, { influencerBuyerMarkupPercent: appliedCoupon.buyerMarkupPercent });
    }
    return Number.isFinite(publicPrice) ? publicPrice : 0;
  })();
  const balance = Number(currentBalance) || 0;
  const hasEnough = balance + 1e-9 >= price;
  const shortBy = Math.max(0, Math.round((price - balance) * 100) / 100);
  const showCouponField = isValidOffer && user?.role !== 'admin' && partnerMarkup == null;
  const topupReady = hasAnyTopupReady(paymentConfig);

  /* ── Player details ── */
  const savedGamePlayer = isValidOffer && showUidForm && game
    ? getSavedGamePlayerEntry(user?.game_player_uids, game)
    : { uid: '', server: '', charname: '' };
  // The saved id is only suggested, never pre-filled: a top-up sent to the wrong player can't be undone.
  const showSavedUidSuggestion = !!savedGamePlayer.uid
    && (playerUid.trim() !== savedGamePlayer.uid
      || (!!savedGamePlayer.server && playerServer.trim() !== savedGamePlayer.server));
  const applySavedGamePlayer = () => {
    setPlayerUid(savedGamePlayer.uid);
    if (savedGamePlayer.server) setPlayerServer(savedGamePlayer.server);
    if (savedGamePlayer.charname) setPlayerCharname(savedGamePlayer.charname);
    setPlayerError('');
  };

  useEffect(() => {
    const code = game?.g2bulk_game_code;
    if (!isValidOffer || !showUidForm || !code) {
      setTopupMeta(buildTopupMetaFromGame(showUidForm ? game : null));
      return undefined;
    }
    // Seed from synced DB requirements immediately (works offline / before live fetch).
    const seeded = buildTopupMetaFromGame(game);
    let cancelled = false;
    setTopupMeta({ ...seeded, loading: true });
    g2bulkGetTopupMeta(code)
      .then((payload) => {
        if (cancelled) return;
        const fields = Array.isArray(payload?.fields) ? payload.fields : [];
        const servers = Array.isArray(payload?.servers) ? payload.servers : [];
        const effectiveFields = fields.length > 0 ? fields : seeded.fields;
        const effectiveServers = fields.length > 0 ? servers : (servers.length > 0 ? servers : seeded.servers);
        const flags = effectiveFields.length > 0
          ? buildTopupMetaFlags(effectiveFields)
          : {
            requiresServer: payload?.requiresServer ?? seeded.requiresServer,
            requiresCharname: payload?.requiresCharname ?? seeded.requiresCharname,
          };
        setTopupMeta({
          loading: false,
          fields: effectiveFields,
          servers: effectiveServers,
          notes: payload?.notes || seeded.notes || '',
          ...flags,
        });
      })
      .catch(() => {
        // Keep DB-synced requirements on live failure — do not wipe to empty.
        if (!cancelled) setTopupMeta({ ...seeded, loading: false });
      });
    return () => { cancelled = true; };
  }, [isValidOffer, showUidForm, game]);

  const resolvedPlayerServer = needsServerField ? resolvePlayerServerForOrder(game, playerServer, topupMeta) : null;
  const resolvedPlayerCharname = needsCharnameField ? playerCharname.trim() || null : null;
  const playerKey = `${playerUid.trim()}|${resolvedPlayerServer || ''}|${resolvedPlayerCharname || ''}`;
  const verifiedName = verified?.key === playerKey ? verified.name : null;

  const missingManualFields = isManual ? missingCustomerFields(game.customer_fields, customerInputs) : [];
  const invalidManualFields = isManual ? invalidCustomerFields(game.customer_fields, customerInputs) : [];
  const isUidComplete = !showUidForm || playerUid.trim().length > 2;
  const isServerComplete = !needsServerField || !!resolvedPlayerServer;
  const isCharnameFieldComplete = isCharnameComplete(topupMeta, playerCharname, game);
  const isManualComplete = missingManualFields.length === 0 && invalidManualFields.length === 0;
  const detailsComplete = isUidComplete && isServerComplete && isCharnameFieldComplete && isManualComplete;

  /* ── Stock / supplier check before charging ── */
  const [stockCheck, setStockCheck] = useState({ loading: false, available: true, message: '', reason: null });
  const stockCheckWanted = isValidOffer && !isManual && hasEnough && isUidComplete && currentStep !== 'details';
  useEffect(() => {
    if (!stockCheckWanted || !offer?.id) {
      setStockCheck({ loading: false, available: true, message: '', reason: null });
      return undefined;
    }
    let cancelled = false;
    setStockCheck((prev) => ({ ...prev, loading: true }));
    inspectFulfillmentAvailability([{ offer_id: offer.id, quantity: 1, player_uid: showUidForm ? playerUid.trim() || null : null }])
      .then((result) => {
        if (cancelled) return;
        setStockCheck({
          loading: false,
          available: !!result?.available,
          reason: result?.reason || null,
          message: result?.available ? '' : getFulfillmentUnavailableMessage(result, t),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[fulfillment] check failed', err);
        setStockCheck({ loading: false, available: false, reason: 'supplier_unreachable', message: t.fulfillmentSupplierUnreachable });
      });
    return () => { cancelled = true; };
  }, [stockCheckWanted, offer?.id, playerUid, showUidForm, t]);

  // Short on balance at the pay step: open the top-up right there (it stays open until it finishes).
  useEffect(() => {
    if (currentStep === 'pay' && !hasEnough && topupReady) setTopupOpen(true);
  }, [currentStep, hasEnough, topupReady]);

  const offerName = offer ? getOfferDisplayName(offer, lang, { game, games, relatedOffers: offers }) : '';

  if (catalogLoading) {
    return (
      <div className="ck" aria-busy="true">
        <div className="ck-skeleton" style={{ height: '3rem' }} />
        <div className="ck-skeleton" style={{ height: '5rem' }} />
        <div className="ck-skeleton" style={{ height: '9rem' }} />
      </div>
    );
  }

  if (!isValidOffer) {
    return (
      <div className="max-w-md mx-auto py-16 px-2">
        <BackButton onClick={() => navigate(-1)} t={t} className="mb-6 transition-colors" />
        <EmptyState
          title={t.offerNotFound}
          action={<button type="button" onClick={() => navigate('/')} className="btn btn-secondary mt-5">{t.home}</button>}
        />
      </div>
    );
  }

  if (user?.role === 'admin') {
    const giftPath = getAdminGiftPath({ offerId: offer.id, returnTo: getGameOfferPath(offer, games) });
    return (
      <div className="max-w-xl mx-auto mt-6 px-2 animate-fade-in">
        <BackButton onClick={() => navigate(`/game/${game.slug || game.id}`)} t={t} className="mb-4" />
        <div className="card p-8 text-center border border-pink-500/20 bg-pink-500/5">
          <Gift className="w-12 h-12 mx-auto text-pink-300 mb-4" />
          <h1 className="text-2xl font-black mb-2">{t.adminCannotPurchaseTitle}</h1>
          <p className="text-sm text-[var(--text-sec)] leading-relaxed max-w-md mx-auto">{t.adminCannotPurchaseDesc}</p>
          <button type="button" onClick={() => navigate(giftPath)} className="btn btn-primary mt-6">{t.giftOffer}</button>
        </div>
      </div>
    );
  }

  const gameName = getGameDisplayName(game, lang);
  const regionLabel = game?.region_label || offer?.region || null;
  const image = getGameCardImageUrl(game);
  const { text: offerInstructions, steps: howToSteps } = getOfferHowTo(offer, game, lang);
  const titles = { details: t.buyStepWho, pay: t.buyStepPay, review: t.buyStepReview };

  const goTo = (next) => {
    setDirection(steps.indexOf(next) >= stepIndex ? 1 : -1);
    setStep(next);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  };
  const goBack = () => (stepIndex > 0 ? goTo(steps[stepIndex - 1]) : navigate(-1));

  const checkPlayer = async () => {
    if (!showUidForm || !playerUid.trim()) return true;
    if (verified?.key === playerKey) return true;
    setCheckingPlayer(true);
    setPlayerError('');
    try {
      const validation = await g2bulkCheckPlayer({
        game: game?.g2bulk_game_code || game?.slug || game?.id || '',
        userId: playerUid.trim(),
        serverId: resolvedPlayerServer || undefined,
        charname: resolvedPlayerCharname || undefined,
      });
      if (!isPlayerCheckValid(validation)) {
        setPlayerError(brandUserText(validation?.message || validation?.error || t.playerValidationFailed));
        return false;
      }
      setVerified({ key: playerKey, name: validation?.name ? brandUserText(String(validation.name)) : '' });
      return true;
    } catch {
      setPlayerError(brandUserText(t.playerValidationFailed));
      return false;
    } finally {
      setCheckingPlayer(false);
    }
  };

  const submitDetails = async () => {
    setDetailsTouched(true);
    if (!detailsComplete) return;
    if (await checkPlayer()) goTo('pay');
  };

  const applyCoupon = async () => {
    setCouponError('');
    setCouponApplying(true);
    try {
      setAppliedCoupon(await validateInfluencerCoupon(couponInput.trim()));
    } catch (err) {
      setAppliedCoupon(null);
      setCouponError(couponErrorMessage(err?.message || 'coupon_invalid', t));
    } finally {
      setCouponApplying(false);
    }
  };

  const pay = async () => {
    if (!user?.id || !detailsComplete || !hasEnough || isProcessing) return;
    if (!(await checkPlayer())) { goTo(hasDetailsStep ? 'details' : steps[0]); return; }
    setIsProcessing(true);
    try {
      const result = await onPurchase(offer, 'balance', {
        player_uid: showUidForm ? playerUid.trim() || null : null,
        player_server: resolvedPlayerServer,
        player_charname: resolvedPlayerCharname,
        influencer_code: appliedCoupon?.code || null,
        influencer_buyer_markup: appliedCoupon?.buyerMarkupPercent ?? null,
        customer_inputs: isManual ? cleanCustomerInputs(game.customer_fields, customerInputs) : null,
      });
      if (result?.orderId) {
        markOrderFulfillAllowed(result.orderId);
        navigate(`/success?orderId=${result.orderId}`);
      }
    } catch (e) {
      notifyError(manualCheckoutErrorMessage(e, t) || brandUserText(`${t.error}: ${e.message || ''}`));
    } finally {
      setIsProcessing(false);
    }
  };

  const item = (small = false) => (
    <ItemSummary
      small={small}
      image={image ? presetImageUrl(image, 'thumb') : null}
      name={offerName}
      gameName={gameName}
      region={regionLabel}
      price={money.big(price)}
      comparePrice={appliedCoupon && publicPrice > price + 0.0001 ? money.big(publicPrice) : null}
    />
  );

  const header = (
    <>
      <CheckoutHead
        kicker={formatMessage(t.buyStepOf, { n: stepIndex + 1, total: steps.length })}
        title={titles[currentStep]}
        onBack={goBack}
        backLabel={t.back}
      />
      <StepProgress step={stepIndex + 1} total={steps.length} />
    </>
  );

  const couponFold = showCouponField ? (
    <Fold icon={Ticket} title={appliedCoupon ? formatMessage(t.couponAppliedOk, { code: appliedCoupon.code, markup: appliedCoupon.buyerMarkupPercent }) : t.couponHaveReferral}>
      {appliedCoupon ? (
        <button
          type="button"
          className="ck-btn ck-btn--ghost ck-btn--sm"
          onClick={() => { setAppliedCoupon(null); setCouponInput(''); setCouponError(''); }}
        >
          {t.couponClear}
        </button>
      ) : (
        <div className="ck-row">
          <input
            className="ck-input"
            dir="ltr"
            aria-label={t.couponHaveReferral}
            placeholder={t.couponRedeemPlaceholder}
            value={couponInput}
            disabled={couponApplying}
            onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
            onKeyDown={(e) => { if (e.key === 'Enter' && couponInput.trim()) { e.preventDefault(); applyCoupon(); } }}
          />
          <button type="button" className="ck-btn ck-btn--ghost" disabled={couponApplying || !couponInput.trim()} onClick={applyCoupon}>
            {couponApplying ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            {couponApplying ? t.couponChecking : t.couponApplyBtn}
          </button>
        </div>
      )}
      {couponError && <p className="ck-hint is-error mt-2">{couponError}</p>}
    </Fold>
  ) : null;

  /* ── Step 1: who it's for ── */
  if (currentStep === 'details') {
    const uidInvalid = detailsTouched && !isUidComplete;
    return (
      <StepPanel stepKey="details" direction={direction}>
        {header}
        {item()}

        {isManual ? (
          <section className="ck-card">
            <ManualDeliveryInfo game={game} lang={lang} t={t} />
            <ManualCustomerFields
              game={game}
              lang={lang}
              t={t}
              values={customerInputs}
              onChange={setCustomerInputs}
              invalidKeys={new Set(invalidManualFields.map((field) => field.key))}
            />
            {detailsTouched && (missingManualFields.length > 0 || invalidManualFields.length > 0) && (
              <p className="ck-hint is-error">
                {t.manualInputInvalid}: {[...missingManualFields, ...invalidManualFields].map((f) => customerFieldLabel(f, lang)).join('، ')}
              </p>
            )}
          </section>
        ) : (
          <section className="ck-card">
            {isBoth && (
              <>
                <span className="ck-label">{t.chooseRedemptionMethod}</span>
                <Segmented
                  wide
                  label={t.chooseRedemptionMethod}
                  value={redemptionChoice}
                  onChange={(id) => {
                    setRedemptionChoice(id);
                    if (id === 'redeem_code') { setPlayerUid(''); setPlayerServer(''); setPlayerCharname(''); }
                  }}
                  options={[{ id: 'uid', label: t.useUid }, { id: 'redeem_code', label: t.useRedeemCode }]}
                />
              </>
            )}

            {showUidForm && (
              <>
                <label className="ck-label" htmlFor="buy-player-uid">{t.playerUidLabel}</label>
                <input
                  id="buy-player-uid"
                  className={`ck-input ck-input--id${uidInvalid || playerError ? ' is-invalid' : ''}`}
                  dir="ltr"
                  autoComplete="off"
                  placeholder={t.buyUidPlaceholder}
                  value={playerUid}
                  onChange={(e) => { setPlayerUid(e.target.value); setPlayerError(''); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitDetails(); } }}
                  aria-invalid={uidInvalid || !!playerError || undefined}
                  aria-describedby="buy-player-uid-hint"
                />
                <span id="buy-player-uid-hint" className={`ck-hint${uidInvalid || playerError ? ' is-error' : ''}`} role={playerError ? 'alert' : undefined}>
                  {playerError || (uidInvalid ? t.validUidRequired : t.buyUidHint)}
                </span>
                {verifiedName && (
                  <motion.span
                    className="ck-note"
                    initial={reduce ? false : { opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                  >
                    <BadgeCheck className="w-4 h-4" aria-hidden="true" />
                    <span>{formatMessage(t.buyPlayerVerified, { name: verifiedName })}</span>
                  </motion.span>
                )}
                {showSavedUidSuggestion && (
                  <div className="ck-row" style={{ flexWrap: 'wrap' }}>
                    <span className="ck-hint">{t.gameUidSuggestionLabel}</span>
                    <button
                      type="button"
                      className="ck-chip ck-chip--btn"
                      onClick={applySavedGamePlayer}
                      aria-label={formatMessage(t.gameUidSuggestionUse, { id: savedGamePlayer.uid })}
                    >
                      <History className="w-3.5 h-3.5" aria-hidden="true" />
                      <span dir="ltr" className="tabular-nums">
                        {savedGamePlayer.server ? `${savedGamePlayer.uid} (${savedGamePlayer.server})` : savedGamePlayer.uid}
                      </span>
                    </button>
                  </div>
                )}
                {needsServerField && (
                  <ServerIdField
                    game={game}
                    topupMeta={topupMeta}
                    value={playerServer}
                    onChange={(v) => { setPlayerServer(v); setPlayerError(''); }}
                    t={t}
                    required
                    inputClassName="ck-input"
                    selectClassName="ck-input"
                  />
                )}
                {needsCharnameField && (
                  <CharnameField
                    game={game}
                    topupMeta={topupMeta}
                    value={playerCharname}
                    onChange={(v) => { setPlayerCharname(v); setPlayerError(''); }}
                    t={t}
                    required
                    inputClassName="ck-input"
                  />
                )}
              </>
            )}

            {needsCode && !showUidForm && (
              <p className="ck-note"><Ticket className="w-4 h-4" aria-hidden="true" /><span>{t.redeemCodeInGameNote}</span></p>
            )}
          </section>
        )}

        {(offerInstructions || howToSteps.length > 0) && (
          <Fold icon={Info} title={t.howToApply}>
            {offerInstructions ? (
              <div className="whitespace-pre-wrap text-[13px] text-[var(--text-sec)] leading-relaxed">{renderRichTextLinks(offerInstructions)}</div>
            ) : (
              <ol className="ck-steps">{howToSteps.map((s) => <li key={s}>{s}</li>)}</ol>
            )}
          </Fold>
        )}

        <PayBar money={money} t={t} amountUsd={price}>
          <button type="button" className="ck-btn ck-btn--primary ck-btn--block" onClick={submitDetails} disabled={checkingPlayer}>
            {checkingPlayer ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
            {checkingPlayer ? t.buyCheckingPlayer : t.buyNext}
          </button>
        </PayBar>
      </StepPanel>
    );
  }

  /* ── Step 2: how to pay ── */
  if (currentStep === 'pay') {
    if (topupOpen && topupReady) {
      return (
        <StepPanel stepKey="pay-topup" direction={direction}>
          {header}
          {hasEnough && (
            <button type="button" className="ck-btn ck-btn--primary ck-btn--block" onClick={() => { setTopupOpen(false); goTo('review'); }}>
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
            onDone={() => { setTopupOpen(false); goTo('review'); }}
            item={(
              <>
                {item(true)}
                <section className="ck-card">
                  <OptionRow
                    method={PAYMENT_METHOD_DEFS.balance}
                    title={t.buyPayFromBalance}
                    desc={formatMessage(t.buyBalanceShort, { balance: money.big(balance), amount: money.big(shortBy) })}
                    warn
                    selected={false}
                    onSelect={() => {}}
                    disabled
                  />
                  <p className="ck-hint">{t.buyTopupExplain}</p>
                </section>
                {couponFold}
              </>
            )}
          />
        </StepPanel>
      );
    }

    return (
      <StepPanel stepKey="pay" direction={direction}>
        {header}
        <section className="ck-total">
          <span className="ck-label">{t.total}</span>
          <AnimatedValue value={money.big(price)} className="ck-total__big" />
          {money.other(price) && <span className="ck-total__small"><bdi>≈ {money.other(price)}</bdi></span>}
          <EventComparePrice offer={offer} price={price} t={t} className="text-sm justify-center" />
          {money.rate && <span className="ck-total__rate">{formatMessage(t.currencyRateLine, { rate: money.rate })}</span>}
          <CurrencySwitch money={money} t={t} />
        </section>

        <section className="ck-card">
          <h2 className="ck-h">{t.buyStepPay}</h2>
          <div className="ck-options" role="radiogroup" aria-label={t.buyStepPay}>
            <OptionRow
              method={PAYMENT_METHOD_DEFS.balance}
              title={t.buyPayFromBalance}
              desc={hasEnough
                ? formatMessage(t.buyBalanceAfter, { amount: money.big(balance - price) })
                : formatMessage(t.buyBalanceShort, { balance: money.big(balance), amount: money.big(shortBy) })}
              warn={!hasEnough}
              side={money.big(balance)}
              selected={hasEnough}
              disabled={!hasEnough}
              onSelect={() => {}}
            />
          </div>
          {!hasEnough && !topupReady && <p className="ck-hint is-warn">{t.topupUnavailable}</p>}
        </section>

        {couponFold}

        {hasEnough && !stockCheck.loading && !stockCheck.available && (
          <div className="ck-warn" role="alert"><Info className="w-4 h-4" aria-hidden="true" /><span>{stockCheck.message || t.fulfillmentOutOfStock}</span></div>
        )}

        <PayBar money={money} t={t} amountUsd={price}>
          <button type="button" className="ck-btn ck-btn--primary ck-btn--block" disabled={!hasEnough} onClick={() => goTo('review')}>
            <Wallet className="w-5 h-5" aria-hidden="true" />
            {t.buyNext}
          </button>
        </PayBar>
      </StepPanel>
    );
  }

  /* ── Step 3: review and pay ── */
  const recipientRows = [];
  if (showUidForm) {
    recipientRows.push([t.playerUidLabel, (
      <span key="uid">
        <bdi dir="ltr" className="tabular-nums">{playerUid.trim()}</bdi>
        {verifiedName ? <span className="ck-hint"> · {verifiedName}</span> : null}
      </span>
    )]);
    if (resolvedPlayerServer) recipientRows.push([t.buyServerLabel, <bdi key="srv" dir="ltr">{resolvedPlayerServer}</bdi>]);
    if (resolvedPlayerCharname) recipientRows.push([t.buyCharnameLabel, <bdi key="chr">{resolvedPlayerCharname}</bdi>]);
  }
  if (isManual) {
    Object.entries(cleanCustomerInputs(game.customer_fields, customerInputs) || {}).forEach(([key, value]) => {
      const field = (game.customer_fields || []).find((f) => f.key === key);
      recipientRows.push([field ? customerFieldLabel(field, lang) : key, <bdi key={key}>{String(value)}</bdi>]);
    });
  }
  const deliveryNote = isManual ? t.manualDeliveryBadge : (isVoucherOnly ? t.voucherFulfillmentNote : t.instantDeliveryNote);
  const blocked = !hasEnough || stockCheck.loading || !stockCheck.available;

  return (
    <StepPanel stepKey="review" direction={direction}>
      {header}
      {item()}

      <section className="ck-card ck-receipt">
        {recipientRows.map(([label, value], i) => (
          <div className="ck-receipt__row" key={`${label}-${i}`}>
            <span>{label}</span>
            <span>
              {value}
              {hasDetailsStep && i === 0 && (
                <button type="button" className="ck-link ms-2" onClick={() => goTo('details')}>{t.buyEdit}</button>
              )}
            </span>
          </div>
        ))}
        <div className="ck-receipt__row">
          <span>{t.buyPayWithLabel}</span>
          <span>{t.buyPayFromBalance}</span>
        </div>
        <div className="ck-receipt__row">
          <span>{t.buyBalanceAfterLabel}</span>
          <span><bdi>{money.big(Math.max(0, balance - price))}</bdi></span>
        </div>
        {appliedCoupon && (
          <div className="ck-receipt__row">
            <span>{t.couponHaveReferral}</span>
            <span dir="ltr">{appliedCoupon.code}</span>
          </div>
        )}
        <div className="ck-receipt__total">
          <span>{t.total}</span>
          <AnimatedValue value={money.big(price)} className="ck-receipt__big" />
        </div>
        <p className="ck-note">
          {isVoucherOnly ? <Zap className="w-4 h-4" aria-hidden="true" /> : <BadgeCheck className="w-4 h-4" aria-hidden="true" />}
          <span>{deliveryNote}</span>
        </p>
      </section>

      {!stockCheck.loading && !stockCheck.available && (
        <div className="ck-warn" role="alert"><Info className="w-4 h-4" aria-hidden="true" /><span>{stockCheck.message || t.fulfillmentOutOfStock}</span></div>
      )}

      <PayBar money={money} t={t} amountUsd={price}>
        <button type="button" className="ck-btn ck-btn--primary ck-btn--block" disabled={blocked || isProcessing} onClick={pay}>
          {isProcessing || stockCheck.loading ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
          {isProcessing ? t.processing : formatMessage(t.buyPayNow, { amount: money.big(price) })}
        </button>
      </PayBar>
    </StepPanel>
  );
}
