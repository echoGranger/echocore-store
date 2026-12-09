import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Wallet,
  Loader2,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  Save,
} from 'lucide-react';
import { Spinner } from '../routing/PageLoader';
import { fetchStoreSettings, saveStoreSettings } from '../../lib/storeSettings';
import { fetchSamApiSettings, saveSamApiSettings } from '../../lib/samApi';
import AdminManualBalanceCredit from './AdminManualBalanceCredit';

export default function AdminPaymentsSettings({ t = {}, lang = 'ar', onSaved, onNotify }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [samForm, setSamForm] = useState({
    sam_api_enabled: false,
    sam_wallet_mode: 'manual',
    sam_shamcash_wallet_identifier: '',
    sam_syriatel_wallet_identifier: '',
    sam_invoice_currency: 'USD',
    sam_syp_per_usd: 135,
    sam_api_key: '',
    sam_api_key_set: false,
    sam_api_key_masked: '',
    webhookUrl: '',
  });

  const [form, setForm] = useState({
    shamcash_enabled: true,
    shamcash_merchant_name: 'ECHOCORE Store',
    shamcash_qr_image_url: '',
    shamcash_pay_code: '',
    shamcash_manual_fallback: false,
    syriatel_enabled: false,
    syriatel_qr_image_url: '',
    syriatel_pay_code: '',
  });

  const isApiMode = samForm.sam_wallet_mode === 'api';

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [data, samData] = await Promise.all([
        fetchStoreSettings(),
        fetchSamApiSettings(),
      ]);

      setForm({
        shamcash_enabled: data.shamcash_enabled ?? true,
        shamcash_merchant_name: data.shamcash_merchant_name || 'ECHOCORE Store',
        shamcash_qr_image_url: data.shamcash_qr_image_url || '',
        shamcash_pay_code: data.shamcash_pay_code || '',
        shamcash_manual_fallback: data.shamcash_manual_fallback === true,
        syriatel_enabled: data.syriatel_enabled ?? false,
        syriatel_qr_image_url: data.syriatel_qr_image_url || '',
        syriatel_pay_code: data.syriatel_pay_code || '',
      });

      setSamForm({
        sam_api_enabled: samData.sam_api_enabled ?? false,
        sam_wallet_mode: samData.sam_wallet_mode || 'manual',
        sam_shamcash_wallet_identifier: samData.sam_shamcash_wallet_identifier || '',
        sam_syriatel_wallet_identifier: samData.sam_syriatel_wallet_identifier || '',
        sam_invoice_currency: samData.sam_invoice_currency || 'USD',
        sam_syp_per_usd: samData.sam_syp_per_usd ?? 135,
        sam_api_key: '',
        sam_api_key_set: !!samData.sam_api_key_set,
        sam_api_key_masked: samData.sam_api_key_masked || '',
        webhookUrl: samData.webhookUrl || '',
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (loading || !location.state?.focusSypRate) return undefined;

    const timer = window.setTimeout(() => {
      const field = document.getElementById('sam-syp-rate-field');
      field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = field?.querySelector('input');
      input?.focus({ preventScroll: true });
      navigate(location.pathname, { replace: true, state: null });
    }, 280);

    return () => window.clearTimeout(timer);
  }, [loading, location.pathname, location.state, navigate]);

  const handleSaveAll = async (regenerateWebhookSecret = false) => {
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await saveStoreSettings({
        shamcash_enabled: form.shamcash_enabled,
        shamcash_merchant_name: form.shamcash_merchant_name,
        shamcash_qr_image_url: form.shamcash_qr_image_url,
        shamcash_pay_code: form.shamcash_pay_code,
        shamcash_manual_fallback: form.shamcash_manual_fallback,
        syriatel_enabled: form.syriatel_enabled,
        syriatel_qr_image_url: form.syriatel_qr_image_url,
        syriatel_pay_code: form.syriatel_pay_code,
        mastercard_enabled: false,
      });

      const settings = await saveSamApiSettings({
        enabled: isApiMode ? samForm.sam_api_enabled : false,
        walletMode: samForm.sam_wallet_mode,
        shamcashWalletIdentifier: samForm.sam_shamcash_wallet_identifier,
        syriatelWalletIdentifier: samForm.sam_syriatel_wallet_identifier,
        invoiceCurrency: 'USD', // order invoices are USD only
        sypPerUsd: samForm.sam_syp_per_usd,
        apiKey: samForm.sam_api_key?.trim() ? samForm.sam_api_key : undefined,
        regenerateWebhookSecret,
      });

      setSamForm((prev) => ({
        ...prev,
        sam_api_key: '',
        sam_api_enabled: settings.sam_api_enabled ?? prev.sam_api_enabled,
        sam_wallet_mode: settings.sam_wallet_mode || prev.sam_wallet_mode,
        sam_shamcash_wallet_identifier: settings.sam_shamcash_wallet_identifier || prev.sam_shamcash_wallet_identifier,
        sam_syriatel_wallet_identifier: settings.sam_syriatel_wallet_identifier || prev.sam_syriatel_wallet_identifier,
        sam_invoice_currency: settings.sam_invoice_currency || prev.sam_invoice_currency,
        sam_syp_per_usd: settings.sam_syp_per_usd ?? prev.sam_syp_per_usd,
        sam_api_key_set: !!settings.sam_api_key_set,
        sam_api_key_masked: settings.sam_api_key_masked || prev.sam_api_key_masked,
        webhookUrl: settings.webhookUrl || prev.webhookUrl,
      }));

      setSuccess(t.paymentSettingsSaved);
      onSaved?.();
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) {
      setError(err.message || t.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="card p-10 text-center text-[var(--text-sec)]">
        <Spinner size="lg" className="mx-auto text-[var(--accent)]" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="card p-5 sm:p-6 border-[var(--accent)]/20">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl font-black flex items-center gap-2">
              <Wallet className="w-5 h-5 text-[var(--accent)]" />
              {t.paymentsTab}
            </h2>
            <p className="text-sm text-[var(--text-sec)] mt-1 max-w-2xl">
              {t.paymentsScreenHelp}
            </p>
          </div>
        </div>

        <div className="mb-6 p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border)] space-y-3">
          <label className="text-xs text-[var(--text-muted)] block">{t.samWalletModeLabel}</label>
          <div className="flex flex-wrap gap-2">
            {['manual', 'api'].map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setSamForm((p) => ({ ...p, sam_wallet_mode: mode }))}
                className={`action-chip text-sm ${samForm.sam_wallet_mode === mode ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10' : ''}`}
              >
                {mode === 'manual' ? t.samWalletModeManual : t.samWalletModeApi}
              </button>
            ))}
          </div>
          {isApiMode && (
            <p className="text-xs text-[var(--text-sec)] leading-relaxed">
              {t.apisPaymentsSamHint}
            </p>
          )}
        </div>

        <div className="mb-4">
          <label className="text-xs text-[var(--text-muted)] block mb-1.5">{t.merchantDisplayNameCustomer}</label>
          <input
            type="text"
            value={form.shamcash_merchant_name}
            onChange={(e) => setForm((p) => ({ ...p, shamcash_merchant_name: e.target.value }))}
            className="w-full bg-[var(--bg-primary)] border border-[var(--border)] focus:border-[var(--accent)] rounded-xl px-4 py-3 outline-none"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => navigate('/dashboard/apis/sam')}
            className="text-start rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] p-4 hover:border-[var(--accent)]/60 transition-colors"
          >
            <div className="font-bold text-sm">{t.shamCash} · Sam API</div>
            <p className="text-xs text-[var(--text-sec)] mt-1 leading-relaxed">{isApiMode ? t.apisPaymentsSamHint : t.paymentsSamOffHint}</p>
            <span className="inline-block mt-2 text-xs font-semibold text-[var(--accent)]">{t.apisOpenHub}</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/dashboard/apis/usdt')}
            className="text-start rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] p-4 hover:border-[var(--accent)]/60 transition-colors"
          >
            <div className="font-bold text-sm">{t.topupUsdtName}</div>
            <p className="text-xs text-[var(--text-sec)] mt-1 leading-relaxed">{t.paymentsUsdtHint}</p>
            <span className="inline-block mt-2 text-xs font-semibold text-[var(--accent)]">{t.apisOpenHub}</span>
          </button>
        </div>

        {/* Single save for both manual and API modes */}
        <div className="flex flex-wrap items-center gap-2 mt-6 pt-4 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={() => handleSaveAll(false)}
            disabled={saving}
            className="btn btn-primary action-chip gap-2 !border-0 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {t.save || t.saveSettings}
          </button>
          <button type="button" onClick={load} className="action-chip gap-2" disabled={saving}>
            <RefreshCw className="w-4 h-4" />
            {t.refresh}
          </button>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-red-400 text-sm">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            {error}
          </div>
        )}
        {success && (
          <div className="mt-4 flex items-center gap-2 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-sm">
            <CheckCircle className="w-4 h-4" />
            {success}
          </div>
        )}
      </div>

      <AdminManualBalanceCredit
        t={t}
        lang={lang}
        onNotify={onNotify}
        className="mb-6"
      />

    </div>
  );
}