import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Bell, ChevronDown, CircleDollarSign, ImageIcon, Wallet, Zap } from 'lucide-react';
import AdminG2BulkSettings from './AdminG2BulkSettings';
import AdminIgdbSettings from './AdminIgdbSettings';
import AdminSamApiPanel from './AdminSamApiPanel';
import AdminTelegramSettings from './AdminTelegramSettings';
import AdminUsdtSettings from './AdminUsdtSettings';
import { fetchG2bulkSettings } from '../../lib/g2bulk';
import { fetchIgdbSettings } from '../../lib/igdb';
import { fetchSamApiSettings } from '../../lib/samApi';
import { fetchTelegramAlertsSettings } from '../../lib/telegramAlerts';
import { fetchUsdtSettings } from '../../lib/storeSettings';
import { formatMessage } from '../../lib/i18n';
import {
  getAdminApisPath,
  isValidAdminApisSection,
  resolveAdminApisSectionFromPath,
} from '../../lib/adminRoutes';
import './apisBoard.css';

const read = (result, pick) => (result.status === 'fulfilled' && result.value ? pick(result.value) : null);

function formatWhen(iso, lang) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return '';
  }
}

/** Admin › APIs — every connection as a status card; open one to set it up in place. */
export default function AdminApisPage({
  t = {},
  lang = 'ar',
  onCatalogSynced,
  onPaymentSettingsSaved,
  onNotify,
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const openId = resolveAdminApisSectionFromPath(location.pathname);
  const [status, setStatus] = useState(null);

  const refreshStatus = useCallback(async () => {
    const [g2, sam, usdt, tg, igdb] = await Promise.allSettled([
      fetchG2bulkSettings(),
      fetchSamApiSettings(),
      fetchUsdtSettings(),
      fetchTelegramAlertsSettings(),
      fetchIgdbSettings(),
    ]);
    // A failed read is "unknown" (—), never "not set up".
    setStatus({
      g2bulk: read(g2, (v) => ({ ok: !!v.g2bulk_api_key_set, lastSync: v.g2bulk_last_sync_at || null })),
      sam: read(sam, (v) => ({ ok: !!v.sam_api_key_set, mode: v.sam_wallet_mode || 'manual' })),
      usdt: read(usdt, (v) => ({
        ok: v.enabled && !!(v.TRC20 || v.BEP20),
        enabled: v.enabled,
        networks: [v.TRC20, v.BEP20].filter(Boolean).length,
      })),
      telegram: read(tg, (v) => ({ ok: !!v.telegram_bot_token_set && v.telegram_alerts_enabled !== false })),
      igdb: read(igdb, (v) => ({ ok: !!v.configured })),
    });
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  // Legacy location.state.apisSection → path so refresh keeps the section
  useEffect(() => {
    const legacy = location.state?.apisSection;
    if (!legacy || !isValidAdminApisSection(legacy)) return;
    navigate(getAdminApisPath({ section: legacy }), {
      replace: true,
      state: location.state?.focusSypRate ? { focusSypRate: true } : null,
    });
  }, [location.state, navigate]);

  // Focus SYP rate when deep-linked from payments
  useEffect(() => {
    if (!location.state?.focusSypRate || openId !== 'sam') return undefined;
    const timer = window.setTimeout(() => {
      const field = document.getElementById('sam-syp-rate-field');
      field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      field?.querySelector('input')?.focus({ preventScroll: true });
      navigate(location.pathname, { replace: true, state: null });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [location.pathname, location.state, navigate, openId]);

  const toggle = (id) => navigate(getAdminApisPath({ section: openId === id ? '' : id }), { replace: true });
  const notifyAndRefresh = (msg, type) => {
    onNotify?.(msg, type);
    if (type === 'success') refreshStatus();
  };

  const services = [
    {
      id: 'g2bulk',
      icon: Zap,
      title: t.apisG2bulkTitle,
      desc: t.apisG2Desc,
      meta: (s) => (s.lastSync ? formatMessage(t.apisLastSync, { when: formatWhen(s.lastSync, lang) }) : ''),
      body: (
        <AdminG2BulkSettings
          t={t}
          lang={lang}
          embedded
          onCatalogSynced={() => { onCatalogSynced?.(); refreshStatus(); }}
        />
      ),
    },
    {
      id: 'sam',
      icon: Wallet,
      title: t.apisSamTitle,
      desc: t.apisSamDesc,
      meta: (s) => (s.mode === 'api' ? t.apisModeApi : t.apisModeManual),
      warn: (s) => s.ok && s.mode !== 'api',
      body: (
        <AdminSamApiPanel
          t={t}
          lang={lang}
          embedded
          onNotify={onNotify}
          onSaved={() => { onPaymentSettingsSaved?.(); refreshStatus(); }}
        />
      ),
    },
    {
      id: 'usdt',
      icon: CircleDollarSign,
      title: t.topupUsdtName,
      desc: t.apisUsdtDesc,
      meta: (s) => (s.networks ? formatMessage(t.apisUsdtNetworks, { n: s.networks }) : ''),
      off: (s) => !s.enabled,
      body: (
        <AdminUsdtSettings
          t={t}
          onNotify={notifyAndRefresh}
          onSaved={() => onPaymentSettingsSaved?.()}
        />
      ),
    },
    {
      id: 'telegram',
      icon: Bell,
      title: t.apisTelegramTitle,
      desc: t.apisTelegramDesc,
      body: <AdminTelegramSettings t={t} embedded />,
    },
    {
      id: 'igdb',
      icon: ImageIcon,
      title: t.apisIgdbTitle,
      desc: t.apisIgdbDesc,
      off: (s) => !s.ok,
      body: <AdminIgdbSettings t={t} embedded onNotify={notifyAndRefresh} />,
    },
  ];

  const statusOf = (svc) => {
    if (!status) return { tone: 'muted', label: t.apisStatusChecking };
    const s = status[svc.id];
    if (!s) return { tone: 'muted', label: '—' };
    if (svc.warn?.(s)) return { tone: 'warn', label: svc.meta(s) };
    if (s.ok) return { tone: 'ok', label: t.apisStatusConnected };
    if (svc.off?.(s)) return { tone: 'muted', label: t.apisStatusOff };
    return { tone: 'bad', label: t.apisStatusNotSet };
  };

  const ready = status ? services.filter((svc) => status[svc.id]?.ok).length : 0;
  const spring = reduce ? { duration: 0 } : { type: 'spring', stiffness: 260, damping: 30 };

  return (
    <div className="apis-board" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <header className="apis-board__hero">
        <div className="min-w-0">
          <h2 className="apis-board__title">{t.apisBoardTitle}</h2>
          <p className="apis-board__lead">{t.apisBoardLead}</p>
        </div>
        <div className="apis-board__meter" aria-live="polite">
          <span>{status ? formatMessage(t.apisReadyCount, { ready, total: services.length }) : t.apisStatusChecking}</span>
          <span className="apis-board__bar">
            <motion.span
              className="apis-board__fill block"
              initial={{ scaleX: 0 }}
              animate={{ scaleX: services.length ? ready / services.length : 0 }}
              transition={spring}
            />
          </span>
        </div>
      </header>

      <div className="apis-grid">
        {services.map((svc, index) => {
          const { id, icon: Icon } = svc;
          const st = statusOf(svc);
          const open = openId === id;
          const meta = status?.[id] && svc.meta ? svc.meta(status[id]) : '';
          return (
            <motion.section
              key={id}
              id={`admin-api-${id}`}
              layout={!reduce}
              className={`apis-card${open ? ' is-open' : ''}`}
              initial={reduce ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...spring, delay: reduce ? 0 : index * 0.04 }}
            >
              <button type="button" className="apis-card__head" onClick={() => toggle(id)} aria-expanded={open}>
                <span className="apis-card__icon"><Icon className="w-5 h-5" aria-hidden="true" /></span>
                <span className="apis-card__text">
                  <span className="apis-card__title">{svc.title}</span>
                  <span className="apis-card__desc">{svc.desc}</span>
                  {meta && st.tone !== 'warn' && <span className="apis-card__meta">{meta}</span>}
                </span>
                <span className={`apis-status apis-status--${st.tone}`}>
                  <span className="apis-status__dot" aria-hidden="true" />
                  {st.label}
                </span>
                <ChevronDown className="apis-card__chev w-4 h-4" aria-hidden="true" />
              </button>
              <AnimatePresence initial={false}>
                {open && (
                  <motion.div
                    key="body"
                    className="apis-card__body"
                    initial={reduce ? false : { opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={reduce ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
                  >
                    {svc.body}
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.section>
          );
        })}
      </div>
    </div>
  );
}
