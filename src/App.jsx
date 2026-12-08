import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import StoreBackground from './components/backgrounds/StoreBackground';
import { getCarouselGames, getCarouselManageableGames, sortGamesByCarousel } from './lib/carouselUtils';
import AppToast from './components/ui/AppToast';
import {
  isPasswordRecoveryPending,
  isPasswordRecoveryUrl,
  markPasswordRecoveryPending,
  consumeOAuthIntent,
  isLikelyExistingAuthUser,
  classifyAuthError,
  getAuthRedirectUrl,
} from './lib/auth';
import { supabase, resolveUserData } from './lib/supabase';
import { fetchAdminProfileSummaries } from './lib/adminModeration';
import {
  createOrderAtomic,
  confirmOrderPayment,
  rejectOrderPayment,
  expireStalePendingOrders,
} from './lib/orders';
import {
  tryAcquirePurchaseLock,
  releasePurchaseLock,
  createCheckoutToken,
  getMaxCartLines,
} from './lib/purchaseLock';
import { markOrderFulfillAllowed } from './lib/orderAccess';
import { adminGiftOrder, pollOrderFulfillment } from './lib/adminGifts';
import { mergeGamePlayerUidIntoProfile } from './lib/gamePlayerUid';
import { fulfillOrderG2bulk, syncPullSelectionCarouselFromGames } from './lib/g2bulk';
import {
  assertBalanceFulfillmentAvailable,
  assertNoOpenDuplicateTopup,
} from './lib/fulfillmentAvailability';
import { createOrderInvoice } from './lib/samApi';
import { isApiWalletMode, isManualWalletMethod } from './lib/paymentMethods';
import {
  fetchLiveCatalogForSelection,
  mergeCatalogRows,
} from './lib/liveCatalog';
import { refreshGameRegionOffers } from './lib/catalogOffers';
import { resolveOffersForCheckout } from './lib/catalogPurchase';
import {
  syncCartWithOffers,
} from './lib/cartUtils';
import { useCartState } from './hooks/useCartState';
import { useCartActions } from './hooks/useCartActions';
import { useCatalogState } from './hooks/useCatalogState';
import { applyCatalogOnlyGames, applyCatalogOnlyOffers, CATALOG_CHANGED_EVENT } from './lib/manualProducts';
import { useNotificationsState } from './hooks/useNotificationsState';
import { usePartnerStatus } from './hooks/usePartnerStatus';
import { useToastState } from './hooks/useToastState';
import { useSiteStatusPolling } from './hooks/useSiteStatusPolling';
import { useStorefrontBootstrap } from './hooks/useStorefrontBootstrap';
import { hideSplash } from './lib/splash';
import { scheduleRoutePrefetch } from './lib/prefetchRoutes';
import { routeChunkFactories } from './lib/routeChunkFactories';
import { adminPanelFactories } from './lib/adminPanelFactories';
import { mapOffersForCustomer, resolveCustomerUnitPrice } from './lib/partnerPricing';
import {
  stripOffersSecrets,
  withAdminWholesale,
  fetchMyOfferUnitPrices,
  applyUnitPriceMap,
} from './lib/offerWholesale';
import ScrollToTop from './components/routing/ScrollToTop';
import AppRoutes from './components/routing/AppRoutes';
import DocumentMeta from './components/routing/DocumentMeta';
import LangSwitchOverlay from './components/routing/LangSwitchOverlay';
import {
  ADMIN_SALE_DISCOUNTS_FOCUS_STATE,
  getAdminGiftPath,
  getAdminSaleDiscountsPath,
} from './lib/adminRoutes';
import { getOfferOrderNameSnapshot } from './lib/offerDisplay';
import { getGameOfferBuyPath, getGameOfferPath } from './lib/offerRoutes';
import { resolveStorefrontGame } from './lib/gameRegions';
import { cartRequiresPlayerUid, isCartEligibleOffer } from './lib/catalogUtils';
import { fetchAllSupabaseRows } from './lib/supabaseQuery';
import { fetchPaymentMethods } from './lib/storeSettings';
import {
  fetchSiteStatus,
  isLoginBlockedDuringMaintenance,
  isSignupBlockedDuringMaintenance,
  isCommerceBlockedDuringMaintenance,
} from './lib/siteStatus';
import MaintenanceBanner from './components/layout/MaintenanceBanner';
import { isUserBanned } from './lib/userBan';
import {
  refreshSupplierWallets,
  resetSupplierWalletsStore,
} from './lib/adminSupplierWalletsStore';
import { logAuthEvent, logClientError } from './lib/siteLogs';
import {
  filterGamesByPullSelection,
  filterOffersByPullSelection,
  filterLiveCatalog,
  normalizePullSelection,
} from './lib/pullCatalogUtils';
import { fetchSiteTheme, normalizeThemeOverrides } from './lib/theme';
import { applySiteTheme, loadActiveEvent } from './lib/storeEvents';
import { useActiveEvent } from './hooks/useActiveEvent';
import EventPreviewBar from './components/events/EventPreviewBar';
import { DEFAULT_HOME_LAYOUT, fetchHomeLayout, normalizeHomeLayout } from './lib/homeLayout';
import { fetchApprovedReviews } from './lib/customerReviews';
import {
  catalogConfigKey,
  readStorefrontCache,
  sameRows,
  writeCachedCatalog,
  writeStorefrontCache,
} from './lib/storefrontCache';

import { translations } from './data/translations';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import Header from './components/layout/Header';
import CartDrawer from './components/layout/CartDrawer';
import { setSypRate } from './lib/sypPriceHint';
import { getSypPerUsd } from './lib/rechargeCurrency';
import Footer from './components/layout/Footer';
import MobileBottomNav from './components/layout/MobileBottomNav';

import AdminOfferEditModal from './components/admin/AdminOfferEditModal';
import AdminGameEditModal from './components/admin/AdminGameEditModal';
import TelegramInvite from './components/social/TelegramInvite';
const AdminCarouselManager = lazy(() => import('./components/admin/AdminCarouselManager'));
const CarouselAddPicker = lazy(() => import('./components/admin/CarouselAddPicker'));

const LANG_SWITCH_FADE_OUT_MS = 120;
const LANG_SWITCH_LOADING_MS = 180;
const LANG_SWITCH_FADE_IN_MS = 120;

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const hasShownLoginToast = useRef(false);
  const lastSyncedUserIdRef = useRef(null);
  const loginLogDedupeRef = useRef({ key: '', at: 0 });

  const cartIconRef = useRef(null);
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  const [lang, setLang] = useState(() => {
    const saved = localStorage.getItem('echocore-lang');
    return saved === 'en' || saved === 'ar' ? saved : 'ar';
  });
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [user, setUser] = useState(null);           // { id, role, name, email? }
  const purchaseInFlightRef = useRef(false);

  const [orders, setOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [paymentConfig, setPaymentConfig] = useState({
    shamcash: true,
    binance: false,
    mastercard: false,
    shamcashMerchantName: 'ECHOCORE Store',
    shamcashConfigured: false,
    g2bulkCatalogOnly: true,
    g2bulkCatalogMode: 'sync',
  });
  const {
    games,
    setGames,
    offers,
    setOffers,
    loadingGames,
    setLoadingGames,
    fetchGames,
    fetchOffers,
  } = useCatalogState({
    isAdmin: user?.role === 'admin',
    defaultCatalogOnly: paymentConfig.g2bulkCatalogOnly,
  });
  const [homeLayout, setHomeLayout] = useState(() => {
    const cached = readStorefrontCache('homeLayout');
    return cached ? normalizeHomeLayout(cached) : DEFAULT_HOME_LAYOUT;
  });
  const [reviews, setReviews] = useState(() => readStorefrontCache('reviews') || []);
  const [siteStatus, setSiteStatus] = useState({
    maintenanceEnabled: false,
    maintenanceMessageAr: '',
    maintenanceMessageEn: '',
    maintenanceAllowAdmins: true,
    requireVerifiedAccounts: false,
  });
  const [maintenanceBannerDismissed, setMaintenanceBannerDismissed] = useState(false);
  const [flyingItems, setFlyingItems] = useState([]);
  const [adminEditOffer, setAdminEditOffer] = useState(null);
  const [adminEditGame, setAdminEditGame] = useState(null);
  const [adminCarouselOpen, setAdminCarouselOpen] = useState(false);
  const [adminCarouselPickerOpen, setAdminCarouselPickerOpen] = useState(false);
  const [langSwitching, setLangSwitching] = useState(false);
  const [overlayLang, setOverlayLang] = useState(() => {
    const saved = localStorage.getItem('echocore-lang');
    return saved === 'en' || saved === 'ar' ? saved : 'ar';
  });
  const isAdmin = user?.role === 'admin';
  const {
    partnerTier,
    setPartnerTier,
    isInfluencer,
    refreshPartnerTier,
  } = usePartnerStatus(user);
  const partnerMarkup = partnerTier?.markupPercent != null
    ? Number(partnerTier.markupPercent)
    : null;
  /** Partner unit prices from RPC (no client-side cost). Influencer codes apply on buy page only. */
  const [partnerUnitPriceMap, setPartnerUnitPriceMap] = useState(null);
  /** Offers: partner plan-B via server prices; legacy cost-based map is fallback only */
  const storefrontOffers = useMemo(() => {
    if (isAdmin) return offers;
    if (partnerUnitPriceMap && Object.keys(partnerUnitPriceMap).length > 0) {
      return applyUnitPriceMap(offers, partnerUnitPriceMap);
    }
    return mapOffersForCustomer(offers, partnerMarkup, null);
  }, [offers, partnerMarkup, isAdmin, partnerUnitPriceMap]);

  const offerIdsKey = useMemo(
    () => offers.map((o) => o.id).filter(Boolean).join(','),
    [offers],
  );

  // Partner display prices without g2bulk_cost_usd on the client
  useEffect(() => {
    if (isAdmin || partnerMarkup == null || !offerIdsKey) {
      setPartnerUnitPriceMap(null);
      return undefined;
    }
    let cancelled = false;
    const ids = offerIdsKey.split(',').filter(Boolean);
    fetchMyOfferUnitPrices(ids).then((map) => {
      if (!cancelled) setPartnerUnitPriceMap(map && Object.keys(map).length ? map : null);
    });
    return () => { cancelled = true; };
  }, [isAdmin, partnerMarkup, offerIdsKey]);

  // If admin signs in after catalog load, attach wholesale via RPC (once per catalog set)
  const wholesaleAttachedKeyRef = useRef('');
  useEffect(() => {
    if (!isAdmin || !offerIdsKey) return undefined;
    if (offers.some((o) => o.g2bulk_cost_usd != null)) {
      wholesaleAttachedKeyRef.current = offerIdsKey;
      return undefined;
    }
    if (wholesaleAttachedKeyRef.current === offerIdsKey) return undefined;
    let cancelled = false;
    withAdminWholesale(offers, { isAdmin: true }).then((next) => {
      if (cancelled) return;
      wholesaleAttachedKeyRef.current = offerIdsKey;
      if (next?.length) setOffers(next);
    });
    return () => { cancelled = true; };
  }, [isAdmin, offerIdsKey, offers, setOffers]);

  const [homePreviewAsUser, setHomePreviewAsUser] = useState(false);
  const homeShowsAdminChrome = isAdmin && !homePreviewAsUser;
  const hasSaleOffers = offers.some((offer) => {
    if (!offer?.is_sale || offer.active === false) return false;
    const original = Number.parseFloat(offer.original_price);
    const price = Number.parseFloat(offer.price);
    return Number.isFinite(original) && Number.isFinite(price) && original > price;
  });

  const t = translations[lang];
  const { notification, showToast, dismissToast } = useToastState();
  const showNotification = useCallback((msg) => showToast(msg, 'success'), [showToast]);

  useSiteStatusPolling({ setSiteStatus, setMaintenanceBannerDismissed });

  // Warm lazy route chunks during browser idle so the first navigation after
  // load is instant (it used to pay a fetch+parse round trip per session).
  // InvoiceView is excluded — it pulls the ~600KB PDF/image export vendor
  // chunk and only matters when a user actually opens an invoice.
  useEffect(() => {
    const customerFactories = Object.fromEntries(
      Object.entries(routeChunkFactories).filter(
        ([name]) => !name.startsWith('Admin') && name !== 'InvoiceView',
      ),
    );
    scheduleRoutePrefetch(customerFactories);
  }, []);

  // Admins head straight to the dashboard — warm AdminView + all 13 panels
  // (incl. the heavy AdminApisPage) as soon as the role resolves.
  useEffect(() => {
    if (user?.role !== 'admin') return undefined;
    scheduleRoutePrefetch(
      { ...routeChunkFactories, ...adminPanelFactories },
      { timeoutMs: 1500 },
    );
    return undefined;
  }, [user?.role]);

  const {
    notifications,
    unreadCount,
    notificationsLoading,
    notificationsOpen,
    handleNotificationMarkRead,
    handleNotificationsMarkAllRead,
    handleNotificationsClearAll,
    handleNotificationDismiss,
    handleNotificationNavigate,
    handleNotificationsClose,
    handleNotificationsToggle,
    handleRefreshInbox,
    handleOpenNotificationsInbox,
  } = useNotificationsState({
    user,
    lang,
    navigate,
    showToast,
    dismissToast,
    setUser,
  });

  const {
    cart,
    setCart,
    cartPriceUpdated,
    setCartPriceUpdated,
  } = useCartState({
    offers: storefrontOffers,
    loadingCatalog: loadingGames,
    onItemsRemoved: showNotification,
    removedMessage: t.cartItemsRemoved,
  });

  const [cartOpen, setCartOpen] = useState(false);
  // Keep the SYP hint rate in sync with payment config (module cache for cards)
  useEffect(() => {
    setSypRate(getSypPerUsd(paymentConfig));
  }, [paymentConfig]);
  const { addToCart, getCartTotal, removeCartItem } = useCartActions({
    cart,
    user,
    games,
    navigate,
    showToast,
    showNotification,
    t,
    cartIconRef,
    setCart,
    setCartPriceUpdated,
    setFlyingItems,
  });

  useEffect(() => {
    if (location.pathname !== '/') {
      setHomePreviewAsUser(false);
      return;
    }
    setHomePreviewAsUser(searchParams.get('preview') === 'user');
  }, [location.pathname, searchParams]);

  const handleToggleHomePreview = useCallback((asUser) => {
    const next = !!asUser;
    setHomePreviewAsUser(next);
    if (location.pathname !== '/') {
      navigate(next ? '/?preview=user' : '/');
      return;
    }
    if (next) {
      setSearchParams({ preview: 'user' }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  }, [location.pathname, navigate, setSearchParams]);

  const handlePreviewHomepage = useCallback(() => {
    navigate('/?preview=user');
  }, [navigate]);

  const handleNavigateToSaleDiscounts = useCallback(() => {
    navigate(getAdminSaleDiscountsPath(), { state: ADMIN_SALE_DISCOUNTS_FOCUS_STATE });
  }, [navigate]);

  const openGame = (game) => {
    if (!game) return;
    const storefront = resolveStorefrontGame(games, game) || game;
    navigate(`/game/${storefront.slug || storefront.id}`);
  };

  const openOffer = useCallback((offer) => {
    if (!offer) return;
    navigate(getGameOfferPath(offer, games));
  }, [games, navigate]);

  const openBuyOffer = useCallback((offer) => {
    if (!offer) return;
    if (user?.role === 'admin') {
      const game = games.find((g) => g.id === offer.game_id);
      if (game) {
        navigate(getAdminGiftPath({
          offerId: offer.id,
          returnTo: getGameOfferPath(offer, games),
        }));
      } else {
        showToast(t.adminCannotPurchase, 'error');
      }
      return;
    }
    navigate(getGameOfferBuyPath(offer, games));
  }, [games, navigate, user?.role, showToast, t.adminCannotPurchase]);

  const toggleLanguage = async () => {
    if (langSwitching) return;

    const newLang = lang === 'ar' ? 'en' : 'ar';
    setLangSwitching(true);

    await new Promise((resolve) => setTimeout(resolve, LANG_SWITCH_FADE_OUT_MS));

    setLang(newLang);
    setOverlayLang(newLang);
    localStorage.setItem('echocore-lang', newLang);
    window.scrollTo({ top: 0, behavior: 'auto' });

    await new Promise((resolve) => setTimeout(resolve, LANG_SWITCH_LOADING_MS));

    setLangSwitching(false);
    await new Promise((resolve) => setTimeout(resolve, LANG_SWITCH_FADE_IN_MS));
  };



  const fetchOrders = useCallback(async () => {
    // Client guard — server RLS must also restrict orders/profiles to admins in production.
    if (user?.role !== 'admin') {
      setOrders([]);
      return;
    }

    setLoadingOrders(true);
    try {
      // Close abandoned checkouts / stuck fulfillments before listing.
      try {
        await expireStalePendingOrders(15);
      } catch (expireErr) {
        console.warn('expire_stale_pending_orders:', expireErr);
      }

      // Paginate past PostgREST 1000-row default so profits/orders stay complete.
      let ordersData = [];
      try {
        ordersData = await fetchAllSupabaseRows(() => (
          supabase
            .from('orders')
            .select('*, order_items(*, offers(id, name_en, name_ar, game_id, g2bulk_catalogue_name, games(id, name_en, name_ar, slug, g2bulk_game_code, delivery_mode, customer_fields)))')
            .order('created_at', { ascending: false })
        ));
      } catch (richErr) {
        console.warn('Rich order fetch failed, falling back to plain items:', richErr);
        try {
          ordersData = await fetchAllSupabaseRows(() => (
            supabase
              .from('orders')
              .select('*, order_items(*)')
              .order('created_at', { ascending: false })
          ));
        } catch (plainErr) {
          console.error('Failed to load orders:', plainErr);
          setOrders([]);
          return;
        }
      }

      let ordersWithUsers = ordersData || [];
      if (ordersWithUsers.length > 0) {
        const userIds = [...new Set(ordersWithUsers.map((o) => o.user_id).filter(Boolean))];
        if (userIds.length > 0) {
          try {
            // RPC may also cap large id lists — chunk to stay under PostgREST limits.
            const CHUNK = 200;
            const profilesData = [];
            for (let i = 0; i < userIds.length; i += CHUNK) {
              const chunk = userIds.slice(i, i + CHUNK);
              const part = await fetchAdminProfileSummaries(chunk);
              profilesData.push(...(part || []));
            }
            const profileMap = Object.fromEntries(profilesData.map((p) => [p.id, p]));
            ordersWithUsers = ordersWithUsers.map((order) => ({
              ...order,
              profiles: profileMap[order.user_id] || null,
            }));
          } catch (profileErr) {
            console.error('Failed to load order customer profiles:', profileErr);
            try {
              const CHUNK = 200;
              const profilesData = [];
              for (let i = 0; i < userIds.length; i += CHUNK) {
                const chunk = userIds.slice(i, i + CHUNK);
                const part = await fetchAllSupabaseRows(() => (
                  supabase
                    .from('profiles')
                    .select('id, username, name')
                    .in('id', chunk)
                ));
                profilesData.push(...(part || []));
              }
              const profileMap = Object.fromEntries(profilesData.map((p) => [p.id, p]));
              ordersWithUsers = ordersWithUsers.map((order) => ({
                ...order,
                profiles: profileMap[order.user_id] || null,
              }));
            } catch {
              /* leave profiles null */
            }
          }
        }
      }

      setOrders(ordersWithUsers);
    } catch (err) {
      console.error('Error fetching orders:', err);
      setOrders([]);
    } finally {
      setLoadingOrders(false);
    }
  }, [user?.role]);

  const setUserSession = (userData) => {
    if (!userData?.id) return;
    lastSyncedUserIdRef.current = userData.id;
    setUser(userData);
  };

  const refreshDataAfterAuth = (role, { silent = false } = {}) => {
    // Catalog is public — already loaded on mount; refetching on login caused loading flashes and auth deadlocks.
    if (role === 'admin') {
      fetchOrders();
      // Force supplier wallet balances on every admin login (G2Bulk + Sam, independent).
      refreshSupplierWallets({ silent }).catch(() => {});
    }
  };

  // ============================================
  // REAL AUTH WITH SUPABASE
  // ============================================
  const rejectMaintenanceLogin = useCallback(async (userData) => {
    if (isLoginBlockedDuringMaintenance(siteStatus, userData)) {
      await supabase.auth.signOut();
      throw new Error(t.maintenanceLoginBlocked);
    }
    return userData;
  }, [siteStatus, t.maintenanceLoginBlocked]);

  const assertCommerceAllowed = useCallback(() => {
    if (isCommerceBlockedDuringMaintenance(siteStatus, user)) {
      throw new Error(t.maintenanceCommerceBlocked);
    }
  }, [siteStatus, user, t.maintenanceCommerceBlocked]);

  const refreshSiteStatus = useCallback(async () => {
    try {
      const status = await fetchSiteStatus();
      setSiteStatus(status);
      if (!status?.maintenanceEnabled) {
        setMaintenanceBannerDismissed(false);
      }
      return status;
    } catch {
      return null;
    }
  }, []);

  const recordLoginSuccess = useCallback(async (email, userId = null, userName = null) => {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const dedupeKey = userId || normalizedEmail;
    if (!dedupeKey) return;

    const now = Date.now();
    // SIGNED_IN + handleLoginSuccess both fire — one log per user within 30s
    const prev = loginLogDedupeRef.current;
    if (
      (prev.key === dedupeKey || prev.key === normalizedEmail || (userId && prev.key === userId))
      && now - prev.at < 30_000
    ) {
      return;
    }
    loginLogDedupeRef.current = { key: dedupeKey, at: now };

    await logAuthEvent('login_success', {
      email: normalizedEmail || email || null,
      userId: userId || null,
      userName: userName || null,
    });
  }, []);

  const recordLoginSuccessRef = useRef(recordLoginSuccess);
  useEffect(() => {
    recordLoginSuccessRef.current = recordLoginSuccess;
  }, [recordLoginSuccess]);

  const handleAuthLogin = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      await logAuthEvent('login_failed', { email });
      const code = classifyAuthError(error);
      if (code === 'email_not_confirmed') {
        const err = new Error(t.emailNotConfirmed);
        err.code = 'email_not_confirmed';
        err.email = email;
        throw err;
      }
      throw new Error(t.authError || 'Invalid credentials');
    }

    const authUser = data?.user;
    if (!authUser) {
      await logAuthEvent('login_failed', { email });
      throw new Error('Login succeeded but failed to retrieve user session');
    }

    const userData = await resolveUserData(authUser, { createIfMissing: true });
    if (!userData) {
      await logAuthEvent('login_failed', { email });
      throw new Error('Failed to load user profile');
    }

    return rejectMaintenanceLogin(userData);
  };

  // Signup helper (used by LoginView). Extra profile fields optional.
  // Username uniqueness is enforced in DB (handle_new_user + unique index).
  const handleAuthSignup = async (email, password, profile = {}) => {
    if (isSignupBlockedDuringMaintenance(siteStatus)) {
      throw new Error(t.maintenanceSignupBlocked);
    }

    const name = typeof profile === 'string'
      ? profile
      : String(profile?.name || '').trim();
    const username = typeof profile === 'object' && profile
      ? String(profile.username || '').trim().replace(/^@+/, '').toLowerCase()
      : '';
    const gender = typeof profile === 'object' && profile
      ? String(profile.gender || '').trim().toLowerCase()
      : '';
    const dateOfBirth = typeof profile === 'object' && profile
      ? String(profile.dateOfBirth || profile.date_of_birth || '').trim()
      : '';

    const meta = {};
    if (name) meta.name = name;
    if (username) meta.username = username;
    if (gender === 'male' || gender === 'female') meta.gender = gender;
    if (dateOfBirth) meta.date_of_birth = dateOfBirth;

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: meta,
        // Confirmation / magic link must land back on our site (Dashboard → Redirect URLs).
        emailRedirectTo: getAuthRedirectUrl('/login'),
      },
    });
    if (error) {
      await logAuthEvent('signup_failed', { email });
      const msg = String(error.message || '');
      if (/username_taken/i.test(msg)) throw new Error(t.usernameTaken || 'username_taken');
      if (/username_invalid/i.test(msg)) throw new Error(t.usernameInvalid || 'username_invalid');
      if (/email_domain_blocked/i.test(msg)) throw new Error(t.emailDomainBlocked || 'email_domain_blocked');
      if (/already\s*registered|already\s*exists|user already/i.test(msg)) {
        throw new Error(t.emailAlreadyRegistered);
      }
      throw error;
    }

    // Supabase may return a user with empty identities when the email is already taken
    // (email enumeration protection) instead of a hard error.
    if (
      data?.user
      && Array.isArray(data.user.identities)
      && data.user.identities.length === 0
    ) {
      await logAuthEvent('signup_failed', { email });
      throw new Error(t.emailAlreadyRegistered);
    }

    // Patch non-username fields if session exists (username set by handle_new_user trigger)
    if (data.user) {
      const patch = {
        id: data.user.id,
        role: 'user',
        name: name || email.split('@')[0],
        balance: 0,
      };
      if (gender === 'male' || gender === 'female') patch.gender = gender;
      if (dateOfBirth) patch.date_of_birth = dateOfBirth;

      // Only patch when we already have a session (RLS allows own profile).
      // Unconfirmed users often have no JWT — skip client upsert; trigger handles profile.
      if (data.session) {
        const upsertRes = await supabase.from('profiles').upsert(patch, { onConflict: 'id' });
        if (upsertRes.error && /gender|date_of_birth|column/i.test(upsertRes.error.message || '')) {
          await supabase.from('profiles').upsert({
            id: data.user.id,
            role: 'user',
            name: name || email.split('@')[0],
            balance: 0,
          }, { onConflict: 'id' });
        }
      }

      // Email confirmation disabled → session now → log in immediately
      if (data.session) {
        const userData = await resolveUserData(data.user, { createIfMissing: true });
        if (!userData) {
          throw new Error(t.profileLoadFailed);
        }
        await logAuthEvent('signup_success', {
          email,
          userId: data.user.id,
          userName: name || userData.name || username || null,
        });
        await rejectMaintenanceLogin(userData);
        return { success: true, autoLogin: true, userData };
      }

      // Email confirmation required — stay on confirm screen (code and/or link)
      await logAuthEvent('signup_success', {
        email,
        userId: data.user.id,
        userName: name || username || email.split('@')[0],
      });
      return {
        success: true,
        needsEmailConfirm: true,
        email,
        message: t.confirmEmailSent,
      };
    }

    await logAuthEvent('signup_success', { email, userName: name || username || null });
    return {
      success: true,
      needsEmailConfirm: true,
      email,
      message: t.confirmEmailSent,
    };
  };

  const runWithPurchaseGuard = async (userId, fn) => {
    // Unique token per attempt — bots/double-clicks get blocked; same token may retry
    const checkoutToken = createCheckoutToken();
    if (purchaseInFlightRef.current) {
      throw new Error(t.purchaseInProgress);
    }
    if (!tryAcquirePurchaseLock(userId, checkoutToken)) {
      throw new Error(t.purchaseInProgress);
    }
    purchaseInFlightRef.current = true;
    try {
      return await fn(checkoutToken);
    } finally {
      purchaseInFlightRef.current = false;
      releasePurchaseLock(userId);
    }
  };

  // ============================================
  // REAL ORDER — saves to Supabase
  // Supports paying with external methods or 'balance'
  // Uses atomic RPC (create_order_atomic) for server-side
  // balance deduction and price verification.
  // ============================================
  const submitOrder = async (currentCart, paymentMethod) => {
    if (!user?.id) throw new Error('Not logged in');
    if (user?.role === 'admin') throw new Error(t.adminCannotPurchase);
    assertCommerceAllowed();

    try {
    return await runWithPurchaseGuard(user.id, async (checkoutToken) => {

    const preparedCart = await resolveCheckoutOffers(currentCart);
    // Prefer storefront offers (partner unit prices applied; no client cost)
    const priceCatalog = storefrontOffers.length ? storefrontOffers : offers;
    const { items: syncedCart, removedCount } = syncCartWithOffers(
      preparedCart,
      priceCatalog.length ? priceCatalog : preparedCart,
    );
    if (syncedCart.length === 0) {
      throw new Error(t.cartEmptyOrUnavailable);
    }
    if (removedCount > 0) {
      setCart(syncedCart);
      throw new Error(t.cartItemsRemoved);
    }
    // Cart multi-buy: vouchers / redeem codes only (UID packs need Buy Now)
    if (cartRequiresPlayerUid(syncedCart, games)
      || syncedCart.some((line) => !isCartEligibleOffer(line, games))) {
      throw new Error(t.cartUidCheckoutBlocked);
    }
    if (syncedCart.length > getMaxCartLines()) {
      throw new Error(t.cartMaxItems || t.cartEmptyOrUnavailable);
    }
    setCart(syncedCart);

    // Same pack added N times → one line with quantity N, so the supplier
    // sells N distinct codes in one purchase (separate lines got one code).
    const items = [];
    for (const item of syncedCart) {
      const fromMap = partnerUnitPriceMap?.[item.id] || partnerUnitPriceMap?.[String(item.id)];
      const unit = fromMap?.unitPrice != null
        ? Number(fromMap.unitPrice)
        : (item._partnerPriced
          ? Number(item.price)
          : resolveCustomerUnitPrice(item, { partnerMarkupPercent: partnerMarkup }));
      const existing = items.find((row) => row.offer_id === item.id && row.price === unit);
      if (existing) {
        existing.quantity += 1;
      } else {
        items.push({
          offer_id: item.id,
          name_snapshot: getOfferOrderNameSnapshot(item, lang, games, priceCatalog),
          price: unit,
          quantity: 1,
        });
      }
    }
    const total = items.reduce((sum, row) => sum + row.price * row.quantity, 0);
    if (!Number.isFinite(total) || total <= 0) {
      throw new Error(t.cartEmptyOrUnavailable);
    }

    if (paymentMethod === 'balance') {
      await assertNoOpenDuplicateTopup(user.id, items, t);
      await assertBalanceFulfillmentAvailable(items, t);
    }

    const data = await createOrderAtomic({
      userId: user.id,
      total,
      paymentMethod,
      items,
      idempotencyKey: checkoutToken,
      t,
    });

    if (paymentMethod === 'balance' && data?.newBalance != null) {
      setUser(prev => prev ? { ...prev, balance: data.newBalance } : prev);
    }

    // Clear cart only after successful order create (balance paid or pending wallet)
    if (data?.orderId) {
      setCart([]);
    }

    if (data.status === 'pending_payment' || data.status === 'payment_sent') {
      const pending = {
        orderId: data.orderId,
        status: data.status,
        reference: data.reference || null,
      };

      if (
        isManualWalletMethod(paymentMethod)
        && isApiWalletMode(paymentConfig)
        && data.status === 'pending_payment'
      ) {
        const invoice = await createOrderInvoice({
          orderId: data.orderId,
          paymentMethod,
        });
        return { ...pending, invoice };
      }

      return pending;
    }

    if (data.status === 'completed' && data.orderId) {
      tryFulfillOrder(data.orderId);
    }

    return { orderId: data.orderId, status: data.status || 'completed' };
    });
    } catch (err) {
      // Critical purchase failures → admin Dev Logs (expand for full console dump)
      const msg = err?.message || String(err || '');
      const soft = /in progress|قيد التنفيذ|cart empty|empty or unavailable|UID|uid/i.test(msg);
      if (!soft) {
        logClientError('purchase_failed', {
          severity: 'danger',
          error: err,
          metadata: {
            paymentMethod,
            userId: user?.id,
            userName: user?.name || user?.username || null,
          },
        });
      }
      throw err;
    }
  };

  const handleRechargeApproved = (result) => {
    if (result?.userId === user?.id && result?.newBalance != null) {
      setUser((prev) => (prev ? { ...prev, balance: result.newBalance } : prev));
    }
  };

  const handleAdminGiftOrder = async (params) => {
    const result = await adminGiftOrder(params);
    if (!result?.orderId) return result;

    let fulfillmentError = null;
    try {
      await fulfillOrderG2bulk(result.orderId);
    } catch (err) {
      fulfillmentError = err;
    }

    const polled = await pollOrderFulfillment(result.orderId);
    if (user?.role === 'admin') fetchOrders();

    return {
      ...result,
      fulfillment: {
        status: polled.status,
        codes: polled.codes,
        timedOut: polled.timedOut,
        error: fulfillmentError?.message
          || polled.order?.g2bulk_metadata?.last_error
          || null,
      },
    };
  };

  const handleDevBalanceCredited = (result) => {
    if (result?.userId === user?.id && result?.newBalance != null) {
      setUser((prev) => (prev ? { ...prev, balance: result.newBalance } : prev));
    }
  };

  // ============================================
  // INSTANT PURCHASE (Buy Now) — with player UID info
  // Uses atomic RPC for server-side balance + price verification.
  // ============================================
  const submitPurchase = async (offer, paymentMethod, playerInfo = {}) => {
    if (!user?.id) throw new Error('Not logged in');
    if (user?.role === 'admin') throw new Error(t.adminCannotPurchase);
    if (!offer) throw new Error('No offer');
    assertCommerceAllowed();

    return runWithPurchaseGuard(user.id, async (checkoutToken) => {

    const [resolvedOffer] = await resolveCheckoutOffers([offer]);
    offer = resolvedOffer || offer;

    const influencerCode = playerInfo?.influencer_code || null;
    const influencerBuyerMarkup = partnerMarkup == null
      && playerInfo?.influencer_buyer_markup != null
      ? Number(playerInfo.influencer_buyer_markup)
      : null;

    // Prefer server unit prices (no client cost). Fallback to legacy cost-based math.
    let amount;
    if (partnerMarkup != null) {
      const fromMap = partnerUnitPriceMap?.[offer.id] || partnerUnitPriceMap?.[String(offer.id)];
      if (fromMap?.unitPrice != null) {
        amount = Number(fromMap.unitPrice);
      } else if (offer._partnerPriced) {
        amount = Number(offer.price);
      } else {
        amount = resolveCustomerUnitPrice(offer, { partnerMarkupPercent: partnerMarkup });
      }
    } else if (influencerCode) {
      const map = await fetchMyOfferUnitPrices([offer.id], influencerCode);
      const row = map?.[offer.id] || map?.[String(offer.id)];
      amount = row?.unitPrice != null
        ? Number(row.unitPrice)
        : resolveCustomerUnitPrice(offer, {
          influencerBuyerMarkupPercent: influencerBuyerMarkup,
        });
    } else {
      amount = Number(offer._publicPrice ?? offer.price);
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(t.cartEmptyOrUnavailable || 'Invalid price');
    }
    const {
      player_uid = null,
      player_server = null,
      player_charname = null,
      customer_inputs = null,
    } = playerInfo;

    const items = [{
      offer_id: offer.id,
      name_snapshot: getOfferOrderNameSnapshot(offer, lang, games, offers),
      price: amount,
      quantity: 1,
      player_uid: player_uid || null,
      player_server: player_server || null,
      player_charname: player_charname || null,
      ...(customer_inputs && Object.keys(customer_inputs).length ? { customer_inputs } : {}),
    }];

    if (paymentMethod === 'balance') {
      await assertNoOpenDuplicateTopup(user.id, items, t);
      await assertBalanceFulfillmentAvailable(items, t);
    }

    const data = await createOrderAtomic({
      userId: user.id,
      total: amount,
      paymentMethod,
      items,
      playerUid: player_uid || null,
      playerServer: player_server || null,
      idempotencyKey: checkoutToken,
      influencerCode: partnerMarkup == null ? influencerCode : null,
      t,
    });

    if (player_uid) {
      const purchaseGame = games.find((g) => g.id === offer.game_id);
      if (purchaseGame) {
        setUser((prev) => (prev
          ? mergeGamePlayerUidIntoProfile(prev, purchaseGame, playerInfo)
          : prev));
      }
    }

    if (paymentMethod === 'balance' && data?.newBalance != null) {
      setUser(prev => prev ? { ...prev, balance: data.newBalance } : prev);
    }

    if (data.status === 'pending_payment' || data.status === 'payment_sent') {
      const pending = {
        orderId: data.orderId,
        status: data.status,
        reference: data.reference || null,
      };

      if (
        isManualWalletMethod(paymentMethod)
        && isApiWalletMode(paymentConfig)
        && data.status === 'pending_payment'
      ) {
        const invoice = await createOrderInvoice({
          orderId: data.orderId,
          paymentMethod,
        });
        return { ...pending, invoice };
      }

      return pending;
    }

    if (data.status === 'completed' && data.orderId) {
      tryFulfillOrder(data.orderId);
    }

    return { orderId: data.orderId, status: data.status || 'completed' };
    });
  };

  const tryFulfillOrder = async (orderId, { pollOnly = false } = {}) => {
    try {
      const first = await fulfillOrderG2bulk(orderId, { pollOnly });
      // After first contact, if supplier id is known, only poll — never re-purchase.
      const supplierKnown = !!(first?.g2bulkOrderId || pollOnly);
      // Top-ups median ~3 min (G2Bulk); edge poll is ~40s — keep re-syncing quietly.
      // Webhook is primary; these retries cover missed callbacks / slow games.
      if (first?.pending || first?.fulfillmentStatus === 'fulfilling') {
        for (const delayMs of [10_000, 20_000, 30_000, 45_000, 60_000, 90_000]) {
          await new Promise((r) => setTimeout(r, delayMs));
          try {
            const next = await fulfillOrderG2bulk(orderId, {
              pollOnly: supplierKnown || !!first?.g2bulkOrderId,
            });
            if (next?.fulfillmentStatus === 'fulfilled' || next?.skipped) return;
            if (next?.fulfillmentStatus === 'failed' && !next?.pending) break;
          } catch {
            /* keep trying */
          }
        }
      }
    } catch (e) {
      console.error('G2Bulk fulfillment:', e);
      if (user?.id) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('balance')
          .eq('id', user.id)
          .maybeSingle();
        if (profile?.balance != null) {
          setUser((prev) => (prev ? { ...prev, balance: parseFloat(profile.balance) || 0 } : prev));
        }
      }
      // Only toast hard failures — pending supplier work is not a failure
      const msg = e?.message || '';
      if (!/still processing|pending|in progress/i.test(msg)) {
        showToast(msg || t.fulfillmentSupplierUnreachable, 'error');
      }
    }
  };

  const handleApproveOrder = async (orderId) => {
    if (isApiWalletMode(paymentConfig)) {
      throw new Error(t.manualOrderApprovalDisabled);
    }
    const result = await confirmOrderPayment(orderId);
    await fetchOrders();
    if (result?.status === 'completed') {
      await tryFulfillOrder(orderId);
    }
    return result;
  };

  const handleRejectOrder = async (orderId) => {
    const result = await rejectOrderPayment(orderId);
    await fetchOrders();
    return result;
  };

  // ============================================
  // ADMIN — Real DB product management
  // ============================================
  const buildOfferPayload = (source, {
    pricingMode,
    margin,
    includeGameId = false,
    includeSaleImageCustom = false,
  }) => ({
    ...(includeGameId ? { game_id: source.game_id } : {}),
    name_en: source.name_en,
    name_ar: source.name_ar || source.name_en,
    price: parseFloat(source.price),
    pricing_mode: pricingMode,
    pricing_margin_percent: margin,
    region: source.region || null,
    description_en: source.description_en || '',
    description_ar: source.description_ar || '',
    instructions_en: source.instructions_en || '',
    instructions_ar: source.instructions_ar || '',
    sale_image_url: source.sale_image_url || null,
    ...(includeSaleImageCustom ? { sale_image_custom: !!source.sale_image_url } : {}),
    is_sale: !!source.is_sale,
    original_price: source.is_sale ? (parseFloat(source.original_price) || null) : null,
    g2bulk_type: source.g2bulk_type || null,
    g2bulk_catalogue_name: source.g2bulk_catalogue_name?.trim() || null,
    g2bulk_product_id: source.g2bulk_product_id ? parseInt(source.g2bulk_product_id, 10) : null,
    g2bulk_cost_usd: source.g2bulk_cost_usd ? parseFloat(source.g2bulk_cost_usd) : null,
  });

  const createProduct = async (productData) => {
    const pricingMode = productData.pricing_mode || (productData.is_sale ? 'fixed' : 'auto');
    const margin = pricingMode === 'margin'
      ? (parseFloat(productData.pricing_margin_percent) || null)
      : null;
    const payload = buildOfferPayload(productData, { pricingMode, margin, includeGameId: true });

    // Explicit safe column list: offers is column-locked for REST (cost columns
    // are RPC-only). `.select()` would expand to * and 401.
    const { data, error } = await supabase
      .from('offers')
      .insert(payload)
      .select('id, game_id, name_en, name_ar, price, amount, region, description_en, description_ar, active, sale_image_url, is_sale, original_price, image_url, image_custom, sale_image_custom, created_at, g2bulk_type, g2bulk_catalogue_name, g2bulk_product_id, catalog_source, g2bulk_catalogue_id, g2bulk_synced_at, pricing_mode, instructions_en, instructions_ar')
      .single();

    if (error) {
      console.error('Create offer error:', error);
      const msg = error.message || JSON.stringify(error);
      if (/pricing_mode|pricing_margin|column .* does not exist|schema cache/i.test(msg)) {
        throw new Error(t.pricingDbMigrationRequired
          || 'Database missing pricing columns. Run scripts/offer-pricing-modes-migration.sql in Supabase, then retry.');
      }
      throw new Error(`Failed to add offer: ${msg}. Make sure your profile has role='admin' and RLS policies allow inserts for admins on 'offers' table.`);
    }

    // Returning row omits secret columns after hide-cost migration — keep form values for admin UI
    const merged = {
      ...stripOffersSecrets([data])[0],
      g2bulk_cost_usd: payload.g2bulk_cost_usd,
      pricing_margin_percent: payload.pricing_margin_percent,
      pricing_mode: data?.pricing_mode ?? payload.pricing_mode,
    };
    setOffers((prev) => [merged, ...prev]);
    showNotification(t.offerAddedSuccess || 'Offer added successfully');
    return merged;
  };

  const rejectDisabledDeletion = (label) => {
    const message = t.g2bulkDeletionDisabled || `Deleting ${label} is disabled. Use the G2Bulk selection menu to deselect items from the store.`;
    showToast(message, 'warning');
    throw new Error(message);
  };

  const deleteProduct = async () => rejectDisabledDeletion('products');

  const deleteGame = async () => rejectDisabledDeletion('games');

  const updateProduct = async (productData) => {
    const { id, ...payload } = productData;
    if (!id) {
      return createProduct(productData);
    }
    const pricingMode = payload.pricing_mode || (payload.is_sale ? 'fixed' : 'auto');
    const marginRaw = payload.pricing_margin_percent;
    const margin = pricingMode === 'margin'
      ? (marginRaw === '' || marginRaw == null ? null : parseFloat(marginRaw))
      : null;

    if (pricingMode === 'margin' && (!Number.isFinite(margin) || margin < 0)) {
      throw new Error(t.pricingMarginRequired || 'Enter a margin percent for this pack.');
    }

    const updateRow = buildOfferPayload(payload, {
      pricingMode,
      margin,
      includeSaleImageCustom: true,
    });

    // Explicit safe column list: offers is column-locked for REST (cost columns
    // are RPC-only). `.select()` would expand to * and 401.
    const { data, error } = await supabase
      .from('offers')
      .update(updateRow)
      .eq('id', id)
      .select('id, game_id, name_en, name_ar, price, amount, region, description_en, description_ar, active, sale_image_url, is_sale, original_price, image_url, image_custom, sale_image_custom, created_at, g2bulk_type, g2bulk_catalogue_name, g2bulk_product_id, catalog_source, g2bulk_catalogue_id, g2bulk_synced_at, pricing_mode, instructions_en, instructions_ar')
      .single();

    if (error) {
      console.error('Update offer error:', error);
      const msg = error.message || '';
      if (/pricing_mode|pricing_margin|column .* does not exist|schema cache/i.test(msg)) {
        throw new Error(t.pricingDbMigrationRequired
          || 'Database missing pricing columns. Run scripts/offer-pricing-modes-migration.sql in Supabase, then retry.');
      }
      throw new Error(msg || t.failedToSaveOffer || 'Failed to update offer. Check admin RLS policies.');
    }

    if (!data) {
      throw new Error(t.failedToSaveOffer || 'Update returned no row — check admin permissions.');
    }

    // Secret columns are not returned to the client after hide-cost migration
    const merged = {
      ...stripOffersSecrets([data])[0],
      pricing_mode: data.pricing_mode ?? updateRow.pricing_mode,
      pricing_margin_percent: updateRow.pricing_margin_percent,
      g2bulk_cost_usd: updateRow.g2bulk_cost_usd,
      price: data.price ?? updateRow.price,
    };
    setOffers((prev) => prev.map((p) => (p.id === id ? { ...p, ...merged } : p)));
    return merged;
  };

  /** Merge a DB-saved offer row into local catalog state (pricing fields included). */
  const mergeOfferFromDb = useCallback((saved) => {
    if (!saved?.id) return;
    setOffers((prev) => prev.map((p) => (
      p.id === saved.id
        ? {
          ...p,
          ...saved,
          pricing_mode: saved.pricing_mode ?? p.pricing_mode,
          pricing_margin_percent: saved.pricing_margin_percent ?? p.pricing_margin_percent,
          price: saved.price ?? p.price,
        }
        : p
    )));
  }, [setOffers]);

  const mergeOffersFromDb = useCallback((rows = []) => {
    if (!rows.length) return;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    setOffers((prev) => prev.map((p) => {
      const saved = byId[p.id];
      if (!saved) return p;
      return {
        ...p,
        ...saved,
        pricing_mode: saved.pricing_mode ?? p.pricing_mode,
        pricing_margin_percent: saved.pricing_margin_percent ?? p.pricing_margin_percent,
        price: saved.price ?? p.price,
      };
    }));
  }, [setOffers]);

  const saveGame = async (gameData) => {
    // Manual game create is disabled — catalog comes from G2Bulk sync only
    if (!gameData?.id) {
      throw new Error(t.adminGamesFromG2bulkOnly || 'Games are added only via G2Bulk catalog sync.');
    }
    return updateGame(gameData);
  };

  const saveProduct = async (productData) => {
    // Always return the DB row so callers can merge pricing fields
    if (!productData?.id) return createProduct(productData);
    return updateProduct(productData);
  };

  const updateGame = async (gameData) => {
    const { id, ...payload } = gameData;

    // Admin-set cover/logo stay locked across G2Bulk catalog sync
    const patch = {
      name_en: payload.name_en,
      name_ar: payload.name_ar || payload.name_en,
      slug: payload.slug,
      points_name: payload.points_name || 'Points',
      logo_url: payload.logo_url || null,
      image_url: payload.image_url || null,
      redemption_method: payload.redemption_method || 'both',
      servers: payload.servers || [],
      description_en: payload.description_en || '',
      description_ar: payload.description_ar || '',
      carousel_focus_x: payload.carousel_focus_x ?? 50,
      carousel_focus_y: payload.carousel_focus_y ?? 50,
      carousel_badge_en: payload.carousel_badge_en || null,
      carousel_badge_ar: payload.carousel_badge_ar || null,
      g2bulk_game_code: payload.g2bulk_game_code?.trim() || null,
    };
    if (Object.prototype.hasOwnProperty.call(payload, 'image_url') || Object.prototype.hasOwnProperty.call(payload, 'image_custom')) {
      patch.image_custom = payload.image_custom !== false && !!payload.image_url;
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'logo_url') || Object.prototype.hasOwnProperty.call(payload, 'logo_custom')) {
      patch.logo_custom = payload.logo_custom !== false && !!payload.logo_url;
    }

    const { data, error } = await supabase
      .from('games')
      .update(patch)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.error('Update game error:', error);
      throw new Error(`Failed to update game: ${error.message}`);
    }

    setGames(prev => sortGamesByCarousel(prev.map(g => g.id === id ? data : g)));
  };

  const reorderCarouselGames = async (updates) => {
    for (const item of updates) {
      const { error } = await supabase
        .from('games')
        .update({
          carousel_order: item.carousel_order,
          show_in_carousel: item.show_in_carousel,
        })
        .eq('id', item.id);

      if (error) {
        const msg = error.message || '';
        if (msg.includes('carousel_order') || msg.includes('show_in_carousel')) {
          throw new Error('Run add_carousel_order.sql in Supabase SQL Editor first.');
        }
        throw new Error(msg || 'Failed to update carousel order.');
      }
    }

    let nextGames = [];
    setGames((prev) => {
      const updated = prev.map((g) => {
        const u = updates.find((x) => x.id === g.id);
        return u ? { ...g, carousel_order: u.carousel_order, show_in_carousel: u.show_in_carousel } : g;
      });
      nextGames = sortGamesByCarousel(updated);
      return nextGames;
    });

    // Pair dashboard G2Bulk carousel ticks with homepage carousel (incl. redeem)
    try {
      await syncPullSelectionCarouselFromGames(nextGames);
    } catch (syncErr) {
      console.warn('carousel pull-selection sync:', syncErr);
    }
  };

  const addGameToCarousel = async (game) => {
    if (!game?.id) return;
    const carouselGames = getCarouselGames(games);
    if (carouselGames.some((g) => g.id === game.id)) return;

    const updates = [
      ...carouselGames.map((g, index) => ({
        id: g.id,
        carousel_order: index,
        show_in_carousel: true,
      })),
      {
        id: game.id,
        carousel_order: carouselGames.length,
        show_in_carousel: true,
      },
    ];

    try {
      await reorderCarouselGames(updates);
      setAdminCarouselPickerOpen(false);
      showNotification(t.carouselUpdated || 'Carousel updated');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const goToAddStoreGames = () => {
    setAdminCarouselPickerOpen(false);
    setAdminCarouselOpen(false);
    navigate('/dashboard/products');
  };

  const moveCarouselGame = async (gameId, direction) => {
    const carouselGames = getCarouselGames(games);
    const index = carouselGames.findIndex((g) => g.id === gameId);
    if (index < 0) return;

    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= carouselGames.length) return;

    const reordered = [...carouselGames];
    [reordered[index], reordered[newIndex]] = [reordered[newIndex], reordered[index]];

    const updates = reordered.map((g, i) => ({
      id: g.id,
      carousel_order: i,
      show_in_carousel: true,
    }));

    games
      .filter((g) => g.show_in_carousel === false)
      .forEach((g, i) => {
        updates.push({
          id: g.id,
          carousel_order: reordered.length + i,
          show_in_carousel: false,
        });
      });

    try {
      await reorderCarouselGames(updates);
      showNotification(t.carouselUpdated || 'Carousel order saved');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ============================================
  // AUTH STATE LISTENER (real Supabase)
  // ============================================
  useEffect(() => {
    // Defer async Supabase calls out of onAuthStateChange to avoid auth deadlocks.
    // See: https://supabase.com/docs/guides/troubleshooting/why-is-my-supabase-api-call-not-returning-PGzXw0
    const scheduleUserSync = (session, { createIfMissing = false, force = false } = {}) => {
      if (!session?.user) return;
      if (!force && lastSyncedUserIdRef.current === session.user.id) return;

      setTimeout(async () => {
        try {
          const userData = await resolveUserData(session.user, { createIfMissing });
          if (!userData) return;
          setUserSession(userData);
          refreshDataAfterAuth(userData.role, { silent: true });
        } catch (err) {
          console.error('Failed to sync user session:', err);
        }
      }, 0);
    };

    // After Google OAuth: if user started on signup with an existing Gmail, tell them.
    // Intent is set in LoginView before redirect (sessionStorage).
    const notifyOAuthLoginResult = (authUser) => {
      if (!authUser || hasShownLoginToast.current) return;
      const oauthIntent = consumeOAuthIntent();
      if (!oauthIntent) return; // password login / session restore — other paths show toasts

      hasShownLoginToast.current = true;
      const loginLang = localStorage.getItem('echocore-lang') === 'en' ? 'en' : 'ar';
      const tt = translations[loginLang] || {};
      if (oauthIntent === 'signup' && isLikelyExistingAuthUser(authUser)) {
        showToast(tt.googleAccountAlreadyRegistered || tt.loginSuccess, 'warning');
      } else {
        showNotification(tt.loginSuccess || 'Welcome back!');
      }
    };

    // IMPORTANT: Handle Supabase email confirmation / signup redirect tokens
    // They come as #access_token=...&type=signup in the URL hash
    const handleAuthHash = async () => {
      if (isPasswordRecoveryUrl() || isPasswordRecoveryPending()) {
        markPasswordRecoveryPending();
        navigateRef.current('/login?recovery=1', { replace: true });
        return;
      }

      const hash = window.location.hash;
      if (!hash.includes('access_token')) return;

      const hashParams = new URLSearchParams(hash.replace(/^#/, ''));
      const authType = hashParams.get('type');

      if (authType === 'recovery') {
        markPasswordRecoveryPending();
        navigateRef.current('/login?recovery=1', { replace: true });
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) return;

      if (isPasswordRecoveryPending()) {
        navigateRef.current('/login?recovery=1', { replace: true });
        return;
      }

      const userData = await resolveUserData(session.user, { createIfMissing: true });
      if (!userData) return;

      setUserSession(userData);
      window.history.replaceState({}, '', '/login');
      navigateRef.current('/', { replace: true });

      notifyOAuthLoginResult(session.user);

      void recordLoginSuccessRef.current(userData.email, userData.id, userData.name);
      refreshDataAfterAuth(userData.role);
    };

    handleAuthHash();

    // Initial session check — completely silent (no toast, no forced navigation to home)
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user) {
        const userData = await resolveUserData(session.user);
        if (userData) {
          setUserSession(userData);
          refreshDataAfterAuth(userData.role, { silent: true });
        }
      }
      setLoadingAuth(false);
    });

    // Listen for auth changes — sync user only; no navigate/toast on tab focus.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        lastSyncedUserIdRef.current = null;
        setUser(null);
        hasShownLoginToast.current = false;
        return;
      }
      if (event === 'SIGNED_IN' && session?.user) {
        const { email, id, user_metadata: meta } = session.user;
        const displayName = meta?.name || meta?.full_name || null;
        // Password login already logs via handleLoginSuccess — only log OAuth / magic-link here
        const oauthIntent = (() => {
          try {
            return sessionStorage.getItem('echocore-oauth-intent');
          } catch {
            return null;
          }
        })();
        if (oauthIntent) {
          setTimeout(() => {
            void recordLoginSuccessRef.current(email, id, displayName);
          }, 200);
        }
        // PKCE Google return often has no hash token — handle toast here
        notifyOAuthLoginResult(session.user);
      }
      if (event === 'PASSWORD_RECOVERY') {
        markPasswordRecoveryPending();
        navigateRef.current('/login?recovery=1', { replace: true });
      }
      if (!session?.user) return;
      scheduleUserSync(session, { force: event === 'USER_UPDATED' });
    });

    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshPaymentConfig = async () => {
    const config = await fetchPaymentMethods();
    setPaymentConfig(config);
  };

  // The saved site theme, with the running event's look layered on top (never saved).
  const refreshSiteTheme = async (overrides) => {
    if (overrides) {
      applySiteTheme(normalizeThemeOverrides(overrides));
      return;
    }
    const [theme] = await Promise.all([fetchSiteTheme(), loadActiveEvent()]);
    if (theme == null) return;
    applySiteTheme(normalizeThemeOverrides(theme));
  };

  const refreshHomeLayout = async (layout) => {
    if (layout) {
      const normalized = normalizeHomeLayout(layout);
      setHomeLayout(normalized);
      writeStorefrontCache('homeLayout', normalized);
      return;
    }
    const nextLayout = await fetchHomeLayout();
    if (nextLayout) {
      setHomeLayout((prev) => (sameRows([prev], [nextLayout]) ? prev : nextLayout));
      writeStorefrontCache('homeLayout', nextLayout);
    }
  };

  const refreshReviews = async () => {
    const nextReviews = await fetchApprovedReviews();
    setReviews((prev) => (sameRows(prev, nextReviews) ? prev : nextReviews));
    writeStorefrontCache('reviews', nextReviews);
  };

  const loadLiveCatalog = async (pullSelection = null) => {
    setLoadingGames(true);
    try {
      const pull = normalizePullSelection(pullSelection || {});
      const catalog = await fetchLiveCatalogForSelection(pull);
      const filtered = filterLiveCatalog(catalog, pull);
      setGames(filtered.games || []);
      setOffers(stripOffersSecrets(filtered.offers || []));
    } catch (err) {
      console.error('Live catalog load failed:', err);
      setGames([]);
      setOffers([]);
    } finally {
      setLoadingGames(false);
    }
  };

  const loadSyncedCatalog = async (catalogOnly, pullSelection = null) => {
    const pull = normalizePullSelection(pullSelection || {});
    const [gamesData, offersData] = await Promise.all([
      fetchAllSupabaseRows((selectOptions) => {
        let pageQuery = supabase
          .from('games')
          .select('*', selectOptions)
          .eq('active', true);
        if (catalogOnly) {
          pageQuery = applyCatalogOnlyGames(pageQuery);
        }
        return pageQuery.order('created_at', { ascending: true });
      }),
      fetchAllSupabaseRows((selectOptions) => {
        let pageQuery = supabase
          .from('public_offers')
          .select('*', selectOptions)
          .eq('active', true);
        if (catalogOnly) {
          pageQuery = applyCatalogOnlyOffers(pageQuery);
        }
        return pageQuery.order('created_at', { ascending: true });
      }),
    ]);

    const filteredGames = filterGamesByPullSelection(gamesData || [], pull);
    const filteredOffers = filterOffersByPullSelection(offersData || [], filteredGames, pull);
    const sortedGames = sortGamesByCarousel(filteredGames);
    const cleaned = stripOffersSecrets(filteredOffers);
    // Cache the PUBLIC rows (before any admin wholesale overlay) for instant repeat visits.
    writeCachedCatalog({
      games: sortedGames,
      offers: cleaned,
      configKey: catalogConfigKey({
        g2bulkCatalogMode: 'sync',
        g2bulkCatalogOnly: catalogOnly,
        g2bulkPullSelection: pullSelection,
      }),
    });
    // Skip the state update when a background revalidate found nothing new (no re-render churn).
    setGames((prev) => (sameRows(prev, sortedGames) ? prev : sortedGames));
    const withCost = await withAdminWholesale(cleaned, { isAdmin: user?.role === 'admin' });
    setOffers((prev) => (sameRows(prev, withCost) ? prev : withCost));
  };

  // The dashboard's manual-product editor saves straight to the database and announces the rows.
  useEffect(() => {
    const onCatalogChanged = (event) => {
      const { games: changedGames = [], offers: changedOffers = [] } = event.detail || {};
      if (changedGames.length) setGames((prev) => mergeCatalogRows(prev, changedGames));
      if (changedOffers.length) setOffers((prev) => mergeCatalogRows(prev, stripOffersSecrets(changedOffers)));
    };
    window.addEventListener(CATALOG_CHANGED_EVENT, onCatalogChanged);
    return () => window.removeEventListener(CATALOG_CHANGED_EVENT, onCatalogChanged);
  }, [setGames, setOffers]);

  const handleLiveCatalogUpdate = useCallback(({ parent, games: variantGames = [], offers: groupOffers = [] }) => {
    setGames((prev) => mergeCatalogRows(prev, [parent, ...variantGames].filter(Boolean)));
    setOffers((prev) => mergeCatalogRows(prev, groupOffers));
  }, [setGames, setOffers]);

  const handleRegionCatalogRefresh = useCallback(async (variant, storefrontGame) => {
    const result = await refreshGameRegionOffers({
      variant,
      storefrontGame,
      catalogMode: paymentConfig.g2bulkCatalogMode || 'sync',
    });
    if (!result) return;
    if (result.games) {
      setGames((prev) => mergeCatalogRows(prev, result.games));
    }
    if (result.offers) {
      setOffers((prev) => mergeCatalogRows(prev, result.offers));
    }
  }, [paymentConfig.g2bulkCatalogMode, setGames, setOffers]);

  const resolveCheckoutOffers = async (items = []) => resolveOffersForCheckout(items, {
    onOffersMerged: (merge) => setOffers(merge),
    unavailableMessage: t.livePackNotSynced,
  });

  const refreshCatalog = async (catalogOnly) => {
    const config = await fetchPaymentMethods();
    setPaymentConfig(config);
    const pull = config.g2bulkPullSelection || null;
    if (config.g2bulkCatalogMode === 'live') {
      await loadLiveCatalog(pull);
      return;
    }
    const onlyG2bulk = catalogOnly ?? config.g2bulkCatalogOnly;
    setLoadingGames(true);
    try {
      await loadSyncedCatalog(onlyG2bulk, pull);
    } finally {
      setLoadingGames(false);
    }
  };

  // Events start and end on the server: re-check now and then, and reload prices when the
  // running event changes (its start and end both reprice the catalog).
  const activeEvent = useActiveEvent();
  const activeEventId = activeEvent && !activeEvent._preview ? activeEvent.id : null;
  const seenEventIdRef = useRef(undefined);
  useEffect(() => {
    const check = () => {
      if (!document.hidden) loadActiveEvent().catch(() => {});
    };
    const timer = setInterval(check, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  useEffect(() => {
    if (seenEventIdRef.current === undefined) {
      seenEventIdRef.current = activeEventId;
      return;
    }
    if (seenEventIdRef.current === activeEventId) return;
    seenEventIdRef.current = activeEventId;
    refreshCatalog().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the event itself changes
  }, [activeEventId]);

  useStorefrontBootstrap({
    setPaymentConfig,
    setSiteStatus,
    setLoadingGames,
    loadLiveCatalog,
    loadSyncedCatalog,
    refreshSiteTheme,
    refreshHomeLayout,
    refreshReviews,
  });

  // Boot splash: wait for the first catalog load on the storefront; the dashboard has its own loaders.
  const splashReady = !loadingGames || location.pathname.startsWith('/dashboard');
  useEffect(() => {
    if (splashReady) hideSplash();
  }, [splashReady]);

  // Load orders when the admin dashboard becomes visible (as admin)
  useEffect(() => {
    if (location.pathname.startsWith('/dashboard') && user?.role === 'admin') {
      fetchOrders();
    }
  }, [location.pathname, user?.role, fetchOrders]);

  // Called by LoginView after successful Supabase auth
  const resolveUserAfterAuth = async (authUser) => {
    const userData = await resolveUserData(authUser, { createIfMissing: true });
    if (!userData) {
      throw new Error(t.profileLoadFailed);
    }
    return rejectMaintenanceLogin(userData);
  };

  const handleLoginSuccess = (userData, redirectTo = '/', options = {}) => {
    if (isLoginBlockedDuringMaintenance(siteStatus, userData)) {
      supabase.auth.signOut();
      showToast(t.maintenanceLoginBlocked, 'error');
      return;
    }
    void recordLoginSuccess(userData.email, userData.id, userData.name);
    setUserSession(userData);
    if (isUserBanned(userData)) {
      navigate('/banned');
      return;
    }
    const destination = typeof redirectTo === 'string' && redirectTo.startsWith('/') ? redirectTo : '/';
    navigate(destination);
    // Only show login toast once per actual login action
    if (!hasShownLoginToast.current) {
      hasShownLoginToast.current = true;
      if (options?.alreadyRegistered) {
        showToast(t.googleAccountAlreadyRegistered || t.loginSuccess, 'warning');
      } else {
        showNotification(t.loginSuccess);
      }
    }
    refreshDataAfterAuth(userData.role);
  };

  const handleLogout = async () => {
    await logAuthEvent('logout', {
      email: user?.email || null,
      userId: user?.id || null,
      userName: user?.name || null,
    });
    await supabase.auth.signOut();
    lastSyncedUserIdRef.current = null;
    resetSupplierWalletsStore();
    setUser(null);
    navigate('/');
  };

  const updateUserProfile = async (patch = {}) => {
    if (!user?.id) throw new Error('Not logged in');
    setUser((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleCheckoutComplete = async (orderResult) => {
    setCart([]);
    if (!orderResult?.orderId) {
      navigate('/');
      return;
    }

    if (orderResult.status === 'completed') {
      markOrderFulfillAllowed(orderResult.orderId);
      await tryFulfillOrder(orderResult.orderId);
      navigate(`/success?orderId=${orderResult.orderId}`);
      showNotification(`${t.successMsg} #${orderResult.orderId.slice(0, 8)}`);
      return;
    }

    navigate('/profile');
  };

  return (
    <div 
      className={`min-h-screen overflow-x-clip font-sans text-[var(--text-primary)] selection:bg-cyan-500/30 ${lang === 'ar' ? 'dir-rtl' : 'dir-ltr'}`}
      style={{ backgroundColor: 'var(--bg-primary)' }}
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
    >
      <StoreBackground />
      <div className="relative z-[1]">
      <a href="#main-content" className="skip-to-content">
        {t.skipToContent}
      </a>
      <LangSwitchOverlay t={translations[overlayLang] || t} active={langSwitching} />
      <ScrollToTop />
      <DocumentMeta t={t} lang={lang} games={games} offers={offers} />
      <Header
        t={t}
        lang={lang}
        onLangToggle={toggleLanguage}
        langSwitching={langSwitching}
        user={user}
        partnerTier={partnerTier}
        isInfluencer={isInfluencer}
        cartLength={cart.length}
        onOpenCart={() => setCartOpen(true)}
        onLogout={handleLogout}
        navigate={navigate}
        onRecharge={user?.role === 'admin' ? undefined : () => navigate('/recharge')}
        cartRef={cartIconRef}
        notifications={notifications}
        unreadCount={unreadCount}
        notificationsLoading={notificationsLoading}
        notificationsOpen={notificationsOpen}
        onNotificationsToggle={handleNotificationsToggle}
        onNotificationsClose={handleNotificationsClose}
        onNotificationMarkRead={handleNotificationMarkRead}
        onNotificationsMarkAllRead={handleNotificationsMarkAllRead}
        onNotificationsClearAll={handleNotificationsClearAll}
        onNotificationDismiss={handleNotificationDismiss}
        onNotificationNavigate={handleNotificationNavigate}
        onOpenNotificationsInbox={handleOpenNotificationsInbox}
        hasSaleOffers={hasSaleOffers}
        paymentConfig={paymentConfig}
      />

      <CartDrawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        cart={cart}
        games={games}
        offers={storefrontOffers}
        lang={lang}
        t={t}
        getCartTotal={getCartTotal}
        onRemoveItem={removeCartItem}
        onCheckout={() => {
          setCartOpen(false);
          navigate('/checkout');
        }}
      />

      <EventPreviewBar t={t} />

      <MaintenanceBanner
        t={t}
        lang={lang}
        siteStatus={siteStatus}
        user={user}
        dismissed={maintenanceBannerDismissed}
        onDismiss={() => setMaintenanceBannerDismissed(true)}
      />

      <motion.div
        animate={{ opacity: langSwitching ? 0 : 1 }}
        transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}
        className={langSwitching ? 'pointer-events-none select-none lang-switch-motion' : ''}
      >
      <main id="main-content" className="container mx-auto px-3 sm:px-4 pb-32 md:pb-24 max-w-7xl">
        <AppRoutes
          t={t}
          lang={lang}
          navigate={navigate}
          user={user}
          loadingAuth={loadingAuth}
          games={games}
          offers={storefrontOffers}
          partnerTier={partnerTier}
          onPartnerJoined={async (tier) => {
            if (tier) {
              setPartnerTier({
                id: tier.id,
                slug: tier.slug,
                nameEn: tier.nameEn,
                nameAr: tier.nameAr,
                markupPercent: Number(tier.markupPercent),
              });
            } else {
              await refreshPartnerTier(user?.id);
            }
          }}
          isInfluencer={isInfluencer}
          orders={orders}
          loadingGames={loadingGames}
          loadingOrders={loadingOrders}
          cart={cart}
          cartPriceUpdated={cartPriceUpdated}
          getCartTotal={getCartTotal}
          removeCartItem={removeCartItem}
          addToCart={addToCart}
          openGame={openGame}
          openOffer={openOffer}
          openBuyOffer={openBuyOffer}
          homeShowsAdminChrome={homeShowsAdminChrome}
          isAdmin={isAdmin}
          homePreviewAsUser={homePreviewAsUser}
          handleToggleHomePreview={handleToggleHomePreview}
          homeLayout={homeLayout}
          reviews={reviews}
          refreshReviews={refreshReviews}
          paymentConfig={paymentConfig}
          submitPurchase={submitPurchase}
          submitOrder={submitOrder}
          onOrderPaid={tryFulfillOrder}
          onFulfillOrder={tryFulfillOrder}
          handleCheckoutComplete={handleCheckoutComplete}
          showToast={showToast}
          handleAuthLogin={handleAuthLogin}
          handleAuthSignup={handleAuthSignup}
          handleLoginSuccess={handleLoginSuccess}
          resolveUserAfterAuth={resolveUserAfterAuth}
          updateProduct={updateProduct}
          mergeOfferFromDb={mergeOfferFromDb}
          mergeOffersFromDb={mergeOffersFromDb}
          updateGame={updateGame}
          deleteGame={deleteGame}
          handleLiveCatalogUpdate={handleLiveCatalogUpdate}
          handleRegionCatalogRefresh={handleRegionCatalogRefresh}
          notifications={notifications}
          unreadCount={unreadCount}
          notificationsLoading={notificationsLoading}
          handleRefreshInbox={handleRefreshInbox}
          handleNotificationMarkRead={handleNotificationMarkRead}
          handleNotificationsMarkAllRead={handleNotificationsMarkAllRead}
          handleNotificationNavigate={handleNotificationNavigate}
          handleLogout={handleLogout}
          updateUserProfile={updateUserProfile}
          createProduct={createProduct}
          deleteProduct={deleteProduct}
          saveGame={saveGame}
          fetchGames={fetchGames}
          fetchOffers={fetchOffers}
          fetchOrders={fetchOrders}
          refreshPaymentConfig={refreshPaymentConfig}
          refreshCatalog={refreshCatalog}
          refreshSiteTheme={refreshSiteTheme}
          refreshHomeLayout={refreshHomeLayout}
          handleRechargeApproved={handleRechargeApproved}
          handleApproveOrder={handleApproveOrder}
          handleRejectOrder={handleRejectOrder}
          handleFulfillOrder={tryFulfillOrder}
          handleDevBalanceCredited={handleDevBalanceCredited}
          handlePreviewHomepage={handlePreviewHomepage}
          handleAdminGiftOrder={handleAdminGiftOrder}
          setAdminEditOffer={setAdminEditOffer}
          onNavigateToSaleDiscounts={handleNavigateToSaleDiscounts}
          setAdminEditGame={setAdminEditGame}
          setAdminCarouselOpen={setAdminCarouselOpen}
          setAdminCarouselPickerOpen={setAdminCarouselPickerOpen}
          moveCarouselGame={moveCarouselGame}
          siteStatus={siteStatus}
          refreshSiteStatus={refreshSiteStatus}
        />
      </main>


      {flyingItems.map((fly) => {
        const start = fly.startRect;
        const end = fly.endRect;
        const name = lang === 'ar' ? fly.product.name_ar : fly.product.name_en;
        const price = parseFloat(fly.product.price).toFixed(2);

        return (
          <motion.div
            key={fly.id}
            className="flying-item"
            initial={{
              left: start.left,
              top: start.top,
              width: start.width,
              height: start.height,
              opacity: 0.95,
              scale: 0.95
            }}
            animate={{
              left: end.left + (end.width / 2) - 50,
              top: end.top + (end.height / 2) - 12,
              width: 100,
              height: 26,
              opacity: 0,
              scale: 0.2
            }}
            transition={{
              duration: 0.6,
              ease: [0.22, 1, 0.36, 1]
            }}
          >
            <div className="flex items-center gap-1.5 text-[var(--accent)] font-semibold text-[10px]">
              <span className="truncate max-w-[55px]">{name}</span>
              <span className="font-mono opacity-75">+${price}</span>
            </div>
          </motion.div>
        );
      })}

      <Footer lang={lang} t={t} />
      </motion.div>

      <MobileBottomNav t={t} user={user} cartCount={cart.length} />

      <TelegramInvite t={t} lang={lang} />

      {isAdmin && adminEditOffer && (
        <AdminOfferEditModal
          offer={adminEditOffer}
          games={games}
          offers={offers}
          lang={lang}
          t={t}
          onClose={() => setAdminEditOffer(null)}
          onSave={saveProduct}
          onPricingSaved={mergeOfferFromDb}
        />
      )}

      {isAdmin && adminEditGame?.id && (
        <AdminGameEditModal
          game={adminEditGame}
          games={games}
          offers={offers}
          lang={lang}
          t={t}
          onClose={() => setAdminEditGame(null)}
          onSave={saveGame}
          onDelete={deleteGame}
          onOffersPricingApplied={async (result) => {
            if (result?.offers?.length) {
              mergeOffersFromDb(result.offers);
            } else {
              await fetchOffers({ catalogOnly: paymentConfig.g2bulkCatalogOnly });
            }
          }}
        />
      )}

      {isAdmin && adminCarouselPickerOpen && (
        <Suspense fallback={null}>
          <CarouselAddPicker
            games={games}
            lang={lang}
            t={t}
            onClose={() => setAdminCarouselPickerOpen(false)}
            onPick={addGameToCarousel}
            onGoToAddGames={goToAddStoreGames}
          />
        </Suspense>
      )}

      {isAdmin && adminCarouselOpen && (
        <Suspense fallback={null}>
          <AdminCarouselManager
            games={getCarouselManageableGames(games)}
            catalogGames={games}
            lang={lang}
            t={t}
            onClose={() => setAdminCarouselOpen(false)}
            onSave={reorderCarouselGames}
            onGoToAddGames={goToAddStoreGames}
            onEditGame={(game) => {
              setAdminCarouselOpen(false);
              setAdminEditGame(game);
            }}
          />
        </Suspense>
      )}

      {notification && (
        <AppToast
          message={notification.message}
          type={notification.type}
          title={notification.title}
          body={notification.body}
          hint={notification.hint}
          onClick={notification.onClick}
        />
      )}
    </div>
      </div>
  );
}
