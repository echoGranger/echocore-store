import { useCallback, useEffect, useState } from 'react';
import { Loader2, ShieldCheck, Wrench } from 'lucide-react';
import ConfirmDialog from '../ui/ConfirmDialog';
import { adminSaveMaintenanceSettings, adminSaveSiteModerationSettings } from '../../lib/adminModeration';
import { fetchSiteStatus } from '../../lib/siteStatus';
import { useNotify } from '../../hooks/useNotify';

/**
 * Store-wide switches (Settings → Store): the verified-account rule and maintenance mode.
 * They used to sit at the bottom of the Users page, where nobody looked for them.
 */
export default function AdminStoreSettings({ t = {}, onNotify, onSiteStatusChanged }) {
  const { notifyError, notifySuccess } = useNotify(onNotify);
  const [loading, setLoading] = useState(true);

  const [requireVerified, setRequireVerified] = useState(false);
  const [rulesSaving, setRulesSaving] = useState(false);

  const [mEnabled, setMEnabled] = useState(false);
  const [mMessageAr, setMMessageAr] = useState('');
  const [mMessageEn, setMMessageEn] = useState('');
  const [mAllowAdmins, setMAllowAdmins] = useState(true);
  const [mBroadcast, setMBroadcast] = useState(false);
  const [mSaving, setMSaving] = useState(false);
  const [mConfirmOpen, setMConfirmOpen] = useState(false);
  const [showEffects, setShowEffects] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const status = await fetchSiteStatus();
      setRequireVerified(!!status.requireVerifiedAccounts);
      setMEnabled(!!status.maintenanceEnabled);
      setMMessageAr(status.maintenanceMessageAr || '');
      setMMessageEn(status.maintenanceMessageEn || '');
      setMAllowAdmins(status.maintenanceAllowAdmins !== false);
    } catch (err) {
      notifyError(err.message);
    } finally {
      setLoading(false);
    }
  }, [notifyError]);

  useEffect(() => {
    load();
  }, [load]);

  const saveRules = async () => {
    setRulesSaving(true);
    try {
      await adminSaveSiteModerationSettings({ requireVerified });
      notifySuccess(t.adminSiteSettingsSaved);
    } catch (err) {
      notifyError(err.message);
    } finally {
      setRulesSaving(false);
    }
  };

  const saveMaintenance = async () => {
    setMSaving(true);
    try {
      await adminSaveMaintenanceSettings({
        enabled: mEnabled,
        messageAr: mMessageAr,
        messageEn: mMessageEn,
        allowAdmins: mAllowAdmins,
        broadcastNotice: mEnabled && mBroadcast,
      });
      notifySuccess(mEnabled ? t.adminMaintenanceSavedOn : t.adminMaintenanceSavedOff);
      setMBroadcast(false);
      setMConfirmOpen(false);
      await onSiteStatusChanged?.();
    } catch (err) {
      notifyError(err.message);
    } finally {
      setMSaving(false);
    }
  };

  // Confirm only when turning ON (avoid accidental lockout of shoppers).
  const requestSaveMaintenance = () => {
    if (mEnabled) {
      setMConfirmOpen(true);
      return;
    }
    void saveMaintenance();
  };

  if (loading) {
    return (
      <div className="card p-10 text-center">
        <Loader2 className="w-5 h-5 animate-spin mx-auto text-[var(--accent)]" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="card p-4 sm:p-6 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0" />
          <h2 className="font-bold">{t.adminSiteSettingsTitle}</h2>
        </div>
        <label className="admin-switch-row">
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{t.adminRequireVerifiedAccounts}</span>
            <span className="block text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">{t.adminRequireVerifiedAccountsHelp}</span>
          </span>
          <input
            type="checkbox"
            checked={requireVerified}
            onChange={(event) => setRequireVerified(event.target.checked)}
            className="admin-switch"
          />
        </label>
        <button type="button" onClick={saveRules} disabled={rulesSaving} className="btn btn-primary text-sm">
          {rulesSaving ? t.sending : t.save}
        </button>
      </section>

      <section className="card p-4 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Wrench className="w-4 h-4 text-amber-400 shrink-0" />
          <h2 className="font-bold">{t.adminMaintenanceTitle}</h2>
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
              mEnabled
                ? 'border-amber-400/50 text-amber-200 bg-amber-500/15'
                : 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
            }`}
          >
            {mEnabled ? t.adminMaintenanceStatusOn : t.adminMaintenanceStatusOff}
          </span>
        </div>
        <p className="text-xs text-[var(--text-sec)] leading-relaxed">
          {t.adminMaintenanceDescSoft}{' '}
          <button
            type="button"
            onClick={() => setShowEffects((v) => !v)}
            className="text-[var(--accent)] hover:underline"
            aria-expanded={showEffects}
          >
            {showEffects ? t.showLess : t.showMorePlain}
          </button>
        </p>
        {showEffects && (
          <ul className="text-xs text-[var(--text-muted)] space-y-1 list-disc ps-4 leading-relaxed">
            <li>{t.adminMaintenanceEffectBanner}</li>
            <li>{t.adminMaintenanceEffectLogin}</li>
            <li>{t.adminMaintenanceEffectSignup}</li>
            <li>{t.adminMaintenanceEffectCommerce}</li>
            <li>{t.adminMaintenanceEffectBrowse}</li>
            <li>{t.adminMaintenanceEffectAdmin}</li>
          </ul>
        )}

        <label className="admin-switch-row">
          <span className="text-sm font-semibold">{t.adminMaintenanceEnabled}</span>
          <input type="checkbox" checked={mEnabled} onChange={(e) => setMEnabled(e.target.checked)} className="admin-switch" />
        </label>

        {mEnabled && (
          <div className="space-y-3">
            <label className="admin-switch-row">
              <span className="min-w-0">
                <span className="block text-sm">{t.adminMaintenanceAllowAdmins}</span>
                <span className="block text-[11px] text-[var(--text-muted)] mt-0.5 leading-relaxed">{t.adminMaintenanceAllowAdminsHelp}</span>
              </span>
              <input type="checkbox" checked={mAllowAdmins} onChange={(e) => setMAllowAdmins(e.target.checked)} className="admin-switch" />
            </label>
            <textarea value={mMessageAr} onChange={(e) => setMMessageAr(e.target.value)} className="input w-full min-h-[80px]" placeholder={t.adminMaintenanceMessageAr} maxLength={500} />
            <textarea value={mMessageEn} onChange={(e) => setMMessageEn(e.target.value)} className="input w-full min-h-[80px]" placeholder={t.adminMaintenanceMessageEn} maxLength={500} dir="ltr" />
            <label className="admin-switch-row">
              <span className="min-w-0">
                <span className="block text-sm">{t.adminMaintenanceBroadcast}</span>
                <span className="block text-[11px] text-[var(--text-muted)] mt-0.5">{t.adminMaintenanceBroadcastHelp}</span>
              </span>
              <input type="checkbox" checked={mBroadcast} onChange={(e) => setMBroadcast(e.target.checked)} className="admin-switch" />
            </label>
          </div>
        )}

        <button type="button" onClick={requestSaveMaintenance} disabled={mSaving} className="btn btn-primary text-sm">
          {mSaving ? t.sending : t.adminSaveMaintenance}
        </button>
      </section>

      <ConfirmDialog
        open={mConfirmOpen}
        title={t.adminMaintenanceConfirmTitle}
        message={t.adminMaintenanceConfirmMessage}
        confirmLabel={t.adminSaveMaintenance}
        cancelLabel={t.cancel}
        loading={mSaving}
        onConfirm={saveMaintenance}
        onCancel={() => !mSaving && setMConfirmOpen(false)}
      />
    </div>
  );
}
