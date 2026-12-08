import { useEffect, useMemo, useState } from 'react';
import { Loader2, Percent, Plus, Trash2, Save, Pencil, AlertTriangle, Search, X } from 'lucide-react';
import ConfirmDialog from '../ui/ConfirmDialog';
import { getDisplayGameForOffer } from '../../lib/gameRegions';
import { getOfferDisplayName } from '../../lib/offerDisplay';
import { getSalePriceLossInfo } from '../../lib/offerCost';
import {
  buildRemoveSalePayload,
  buildSaleDiscountPayload,
  formatCatalogBasePrice,
  getOfferDiscount,
  getSaleOffers,
  validateSaleDiscountInputs,
} from '../../lib/saleOffers';
import { formatMessage, formatMoney } from '../../lib/i18n';

const EMPTY_FORM = {
  offerId: '',
  originalPrice: '',
  salePrice: '',
};

export default function AdminSaleDiscountsManager({
  t = {},
  lang = 'ar',
  games = [],
  offers = [],
  updateProduct,
  onNotify,
  presetEditOfferId = null,
  onPresetEditConsumed,
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingOfferId, setEditingOfferId] = useState(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const [lossConfirmOpen, setLossConfirmOpen] = useState(false);

  const gamesById = useMemo(
    () => new Map(games.map((g) => [g.id, g])),
    [games],
  );

  const activeOffers = useMemo(
    () => offers.filter((offer) => offer.active !== false),
    [offers],
  );

  const saleOffers = useMemo(() => getSaleOffers(offers), [offers]);

  const pickerEntries = useMemo(() => {
    const isAr = lang === 'ar';
    return activeOffers
      .filter((offer) => !offer.is_sale || offer.id === editingOfferId)
      .map((offer) => {
        const game = gamesById.get(offer.game_id);
        const gameName = game ? (isAr ? (game.name_ar || game.name_en) : (game.name_en || game.name_ar)) : '';
        const offerName = isAr ? (offer.name_ar || offer.name_en) : (offer.name_en || offer.name_ar);
        const priceNum = Number.parseFloat(offer.price);
        const priceLabel = Number.isFinite(priceNum) ? ` — ${formatMoney(priceNum)}` : '';
        const label = `${gameName ? `${gameName} — ` : ''}${offerName}${priceLabel}`;
        return {
          offer,
          label,
          searchText: `${gameName} ${offerName} ${offer.region || ''}`.toLowerCase(),
        };
      });
  }, [activeOffers, editingOfferId, gamesById, lang]);

  const filteredPickerEntries = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const list = q
      ? pickerEntries.filter((entry) => entry.searchText.includes(q))
      : pickerEntries;
    return list.slice(0, 60);
  }, [pickerEntries, pickerQuery]);

  const selectedOffer = useMemo(
    () => activeOffers.find((row) => row.id === form.offerId) || null,
    [activeOffers, form.offerId],
  );

  const selectedOfferLabel = useMemo(() => {
    if (!selectedOffer) return '';
    return pickerEntries.find((e) => e.offer.id === selectedOffer.id)?.label
      || (lang === 'ar' ? (selectedOffer.name_ar || selectedOffer.name_en) : (selectedOffer.name_en || selectedOffer.name_ar));
  }, [selectedOffer, pickerEntries, lang]);

  const previewDiscount = useMemo(() => {
    const result = validateSaleDiscountInputs(form.salePrice, form.originalPrice);
    if (!result.valid) return null;
    return Math.round((1 - result.sale / result.original) * 100);
  }, [form.originalPrice, form.salePrice]);

  const lossInfo = useMemo(
    () => getSalePriceLossInfo(selectedOffer, form.salePrice),
    [selectedOffer, form.salePrice],
  );

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingOfferId(null);
    setPickerQuery('');
  };

  const handleOfferSelect = (offerId) => {
    const offer = activeOffers.find((row) => row.id === offerId);
    if (!offer) {
      setForm((prev) => ({ ...prev, offerId: '' }));
      return;
    }

    if (offer.is_sale && offer.id === editingOfferId) {
      setForm({
        offerId: offer.id,
        originalPrice: offer.original_price ?? '',
        salePrice: offer.price ?? '',
      });
      return;
    }

    setForm({
      offerId: offer.id,
      originalPrice: formatCatalogBasePrice(offer),
      salePrice: '',
    });
  };

  const startEdit = (offer) => {
    setEditingOfferId(offer.id);
    setForm({
      offerId: offer.id,
      originalPrice: offer.original_price ?? '',
      salePrice: offer.price ?? '',
    });
  };

  useEffect(() => {
    if (!presetEditOfferId) return;
    const offer = offers.find((row) => row.id === presetEditOfferId && row.is_sale);
    if (!offer) {
      onPresetEditConsumed?.();
      return;
    }
    startEdit(offer);
    onPresetEditConsumed?.();
  }, [presetEditOfferId, offers, onPresetEditConsumed]);

  const executeSave = async () => {
    const offer = activeOffers.find((row) => row.id === form.offerId);
    if (!offer) {
      onNotify?.(t.adminSaleDiscountPickOffer, 'error');
      return;
    }

    const validation = validateSaleDiscountInputs(form.salePrice, form.originalPrice);
    if (!validation.valid) {
      onNotify?.(t[validation.errorKey] || t.adminSaleDiscountInvalidSalePrice, 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = buildSaleDiscountPayload(offer, {
        salePrice: validation.sale,
        originalPrice: validation.original,
      });
      await updateProduct(payload);
      onNotify?.(t.adminSaleDiscountSaved, 'success');
      resetForm();
    } catch (err) {
      onNotify?.(err.message || t.adminSaleDiscountSaveFailed, 'error');
    } finally {
      setSaving(false);
      setLossConfirmOpen(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!selectedOffer) {
      onNotify?.(t.adminSaleDiscountPickOffer, 'error');
      return;
    }

    const validation = validateSaleDiscountInputs(form.salePrice, form.originalPrice);
    if (!validation.valid) {
      onNotify?.(t[validation.errorKey] || t.adminSaleDiscountInvalidSalePrice, 'error');
      return;
    }

    if (lossInfo.isLoss) {
      setLossConfirmOpen(true);
      return;
    }

    await executeSave();
  };

  const handleRemove = async (offer) => {
    setRemovingId(offer.id);
    try {
      await updateProduct(buildRemoveSalePayload(offer));
      onNotify?.(t.adminSaleDiscountRemoved, 'success');
      if (editingOfferId === offer.id) resetForm();
    } catch (err) {
      onNotify?.(err.message || t.adminSaleDiscountRemoveFailed, 'error');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div id="admin-sale-discounts" className="card p-4 sm:p-6 space-y-6 scroll-mt-24">
      <div>
        <h3 className="text-lg sm:text-xl font-bold flex items-center gap-2">
          <Percent className="w-5 h-5 text-[var(--accent)]" />
          {t.adminSaleDiscountsTitle}
        </h3>
        <p className="text-xs text-[var(--text-muted)] mt-1 max-w-3xl">
          {t.adminSaleDiscountsHelp}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="rounded-2xl border border-[var(--border)] bg-[var(--bg-primary)] p-4 sm:p-5 space-y-4">
        <div className="text-sm font-semibold">
          {editingOfferId ? t.adminSaleDiscountEditHeading : t.adminSaleDiscountAddHeading}
        </div>

        <div>
          <label className="text-xs text-[var(--text-muted)] block mb-1.5">
            {t.adminSaleDiscountPickOfferLabel}
          </label>
          {selectedOffer ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-2 text-sm">
              <span className="truncate font-medium">{selectedOfferLabel}</span>
              {!editingOfferId && (
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, offerId: '', originalPrice: '', salePrice: '' }))}
                  className="p-1 rounded-lg hover:bg-[var(--bg-surface)] text-[var(--text-muted)] shrink-0"
                  aria-label={t.clearSearch || t.cancel}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={t.adminSaleDiscountPickOffer}
                  className="input w-full pl-9 text-sm"
                />
              </div>
              <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] divide-y divide-[var(--border)]/60">
                {filteredPickerEntries.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)] p-3">{t.homeNoOffers || t.noResults}</p>
                ) : (
                  filteredPickerEntries.map(({ offer, label }) => (
                    <button
                      key={offer.id}
                      type="button"
                      onClick={() => handleOfferSelect(offer.id)}
                      className="w-full text-start px-3 py-2 text-xs sm:text-sm hover:bg-[var(--accent)]/10 transition-colors truncate block"
                    >
                      {label}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1.5">
              {t.adminSaleDiscountOriginalPrice}
            </label>
            <input
              required
              type="number"
              min="0.01"
              step="0.01"
              value={form.originalPrice}
              onChange={(e) => setForm((prev) => ({ ...prev, originalPrice: e.target.value }))}
              className="input w-full"
              placeholder={t.originalPriceBeforeDiscount}
            />
          </div>
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1.5">
              {t.adminSaleDiscountSalePrice}
            </label>
            <input
              required
              type="number"
              min="0.01"
              step="0.01"
              value={form.salePrice}
              onChange={(e) => setForm((prev) => ({ ...prev, salePrice: e.target.value }))}
              className="input w-full"
              placeholder={t.price}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {previewDiscount != null && previewDiscount > 0 && (
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-3 py-1.5 text-xs font-bold text-[var(--accent)]">
              <Percent className="w-3.5 h-3.5" />
              {formatMessage(t.adminSaleDiscountPreview, { percent: previewDiscount })}
            </div>
          )}
          {lossInfo.isLoss && lossInfo.cost != null && (
            <div className="inline-flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 max-w-xl">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              {formatMessage(t.adminSaleDiscountLossInline, {
                sale: formatMoney(lossInfo.sale),
                cost: formatMoney(lossInfo.cost),
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={saving || !form.offerId}
            className="btn btn-primary action-chip gap-2 !border-0 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {editingOfferId ? t.adminSaleDiscountUpdate : t.adminSaleDiscountAdd}
          </button>
          {(editingOfferId || form.offerId) && (
            <button type="button" onClick={resetForm} className="action-chip gap-2">
              {t.cancel}
            </button>
          )}
        </div>
      </form>

      <div>
        <div className="text-sm font-semibold mb-3">
          {formatMessage(t.adminSaleDiscountActiveCount, { count: saleOffers.length })}
        </div>

        {saleOffers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] p-6 text-center text-sm text-[var(--text-muted)]">
            {t.adminSaleDiscountEmpty}
          </div>
        ) : (
          <div className="space-y-2">
            {saleOffers.map((offer) => {
              const game = getDisplayGameForOffer(offer, games, gamesById);
              const discount = getOfferDiscount(offer);
              const offerName = getOfferDisplayName(offer, lang, { game, games: game ? [game] : [], relatedOffers: [] });
              const gameName = game ? (lang === 'ar' ? game.name_ar : game.name_en) : '—';
              const busy = removingId === offer.id;

              return (
                <div
                  key={offer.id}
                  className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 sm:p-4 rounded-xl border border-[var(--border)] bg-[var(--bg-primary)]"
                >
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{offerName}</div>
                    <div className="text-xs text-[var(--text-muted)] truncate">{gameName}</div>
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-sm">
                      <span className="line-through text-[var(--text-muted)]">
                        {formatMoney(offer.original_price)}
                      </span>
                      <span className="font-bold text-[var(--accent)]">
                        {formatMoney(offer.price)}
                      </span>
                      {discount > 0 && (
                        <span className="sale-offer-discount px-2 py-0.5 text-[10px] font-bold rounded-md border">
                          -{discount}%
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 self-end sm:self-auto">
                    <button
                      type="button"
                      onClick={() => startEdit(offer)}
                      className="p-2 rounded-lg border border-[var(--border)] hover:border-[var(--accent)]/40 text-[var(--accent)]"
                      title={t.edit}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemove(offer)}
                      disabled={busy}
                      className="p-2 rounded-lg border border-red-500/25 text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                      title={t.adminSaleDiscountRemove}
                    >
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-[11px] text-[var(--text-muted)] flex items-start gap-2">
        <Plus className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
        {t.adminSaleDiscountStorefrontNote}
      </p>

      <ConfirmDialog
        open={lossConfirmOpen}
        title={t.adminSaleDiscountLossConfirmTitle}
        message={lossInfo.isLoss && lossInfo.cost != null ? formatMessage(t.adminSaleDiscountLossConfirmBody, {
          sale: formatMoney(lossInfo.sale),
          cost: formatMoney(lossInfo.cost),
        }) : ''}
        confirmLabel={t.adminSaleDiscountLossConfirmAction}
        cancelLabel={t.cancel}
        variant="danger"
        loading={saving}
        onConfirm={executeSave}
        onCancel={() => setLossConfirmOpen(false)}
      />
    </div>
  );
}