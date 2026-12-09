import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { fetchUsdtSettings, saveUsdtSettings } from '../../lib/storeSettings';
import { USDT_NETWORKS, isValidUsdtAddress } from '../../lib/paymentMethods';

const FIELD = { TRC20: 'usdtAdminTrc20', BEP20: 'usdtAdminBep20' };
const PLACEHOLDER = { TRC20: 'T…', BEP20: '0x…' };

/** Manual USDT: on/off and the store's receiving addresses. Requests are approved under Recharges. */
export default function AdminUsdtSettings({ t = {}, onNotify, onSaved }) {
  const [form, setForm] = useState(null);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState({});

  useEffect(() => {
    let alive = true;
    fetchUsdtSettings().then((data) => {
      if (!alive) return;
      if (!data) { setMissing(true); setForm({ enabled: false, TRC20: '', BEP20: '' }); return; }
      setForm(data);
    });
    return () => { alive = false; };
  }, []);

  if (!form) return <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" aria-label={t.loading} />;

  const invalid = USDT_NETWORKS.filter((id) => form[id].trim() && !isValidUsdtAddress(id, form[id].trim()));
  const hasAddress = USDT_NETWORKS.some((id) => form[id].trim());

  const save = async () => {
    setTouched({ TRC20: true, BEP20: true });
    if (invalid.length) return;
    setSaving(true);
    try {
      setForm(await saveUsdtSettings(form));
      onNotify?.(t.usdtAdminSaved, 'success');
      onSaved?.();
    } catch (err) {
      onNotify?.(`${t.saveFailed}: ${err.message || ''}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="apis-form">
      {missing && <p className="apis-note apis-note--warn" role="alert">{t.usdtAdminNeedsMigration}</p>}
      <p className="apis-note">{t.usdtAdminHowTo}</p>

      <label className="apis-toggle">
        <input
          type="checkbox"
          checked={form.enabled}
          disabled={missing}
          onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
        />
        <span>
          <span className="apis-toggle__title">{t.usdtAdminEnable}</span>
          <span className="apis-toggle__help">{t.usdtAdminEnableHelp}</span>
        </span>
      </label>

      {USDT_NETWORKS.map((id) => {
        const bad = touched[id] && invalid.includes(id);
        return (
          <div key={id} className="apis-field">
            <label className="apis-label" htmlFor={`usdt-${id}`}>{t[FIELD[id]]}</label>
            <input
              id={`usdt-${id}`}
              className={`input w-full font-mono text-sm${bad ? ' is-invalid' : ''}`}
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              placeholder={PLACEHOLDER[id]}
              value={form[id]}
              disabled={missing}
              onChange={(e) => setForm((f) => ({ ...f, [id]: e.target.value.trim() }))}
              onBlur={() => setTouched((s) => ({ ...s, [id]: true }))}
              aria-invalid={bad || undefined}
            />
            {bad && <span className="apis-note apis-note--bad">{t.usdtAdminAddressInvalid}</span>}
          </div>
        );
      })}

      {form.enabled && !hasAddress && <p className="apis-note apis-note--warn">{t.usdtAdminEnableHelp}</p>}

      <div className="apis-actions">
        <button type="button" className="btn btn-primary" disabled={saving || missing} onClick={save}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
          {saving ? t.saving : t.save}
        </button>
      </div>
    </div>
  );
}
