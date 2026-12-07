import { ReceivingNewProductBadge } from './ReceivingNewProductBadge';
import { useReceivingLocale } from '../i18n/receiving';
import { formatEur, localizeImsMessage } from '../utils/imsApi';
import { ReceivingPriceChangeNotice } from './ReceivingPriceChangeNotice';
import React, { useState, useEffect } from 'react';
import { X, Save, CheckCheck, Plus, Minus } from 'lucide-react';
import { checkPriceDiscrepancy, calculateItemStatus } from '../utils/reconciliation';
import {
  canEditPostedReceivingField, isReceivingLineNumber, receivingLineNumberFields, receivingLineTextFields,
} from '../modules/receiving/lineFields';
import type { ReceivingChanges, ReceivingLine } from '../modules/receiving/types';

type NumberField = typeof receivingLineNumberFields[number];
type NumberFieldKey = NumberField['key'];

const productNumberFields = receivingLineNumberFields.filter(
  field => field.key !== 'receivedQty' && field.key !== 'damagedQty' && field.key !== 'actualBilledPrice'
);
const productTextFields = receivingLineTextFields.filter(field => field.key !== 'notes');
const productInputClass = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-base text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500';

function parseNumberField(field: NumberField, value: string) {
  const clean = value.trim().replace(',', '.');
  const amount = Number(clean);
  return /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean) && isReceivingLineNumber(field, amount) ? amount : undefined;
}

interface ItemDetailDrawerProps {
  isNewProduct?: boolean;
  item: ReceivingLine;
  onClose: () => void;
  onSave: (item: ReceivingLine, updates: ReceivingChanges) => Promise<boolean>;
  onConfirmFull: (item: ReceivingLine, updates: ReceivingChanges) => Promise<boolean>;
  canImportToStore: boolean;
  priceBasis: 'discountPrice' | 'unitPrice' | 'unitPrice2';
}

export const ItemDetailDrawer: React.FC<ItemDetailDrawerProps> = ({
  isNewProduct,
  item,
  onClose,
  onSave,
  onConfirmFull,
  canImportToStore,
  priceBasis,
}) => {
  const { lang, productName, tr, canViewCost } = useReceivingLocale();
  const [textDraft, setTextDraft] = useState(item);
  const [numberDraft, setNumberDraft] = useState<Partial<Record<NumberFieldKey, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = Boolean(item.storeReceiptPending || item.storeImportPending);
  const posted = Boolean(item.storeImported || item.arrivalConfirmed || pending);
  const disabled = (key: string) => saving || (key === 'unitPrice2' && !canViewCost) || (posted && !canEditPostedReceivingField(key));

  useEffect(() => {
    setTextDraft(item);
    setNumberDraft({});
    setError('');
  }, [item]);

  // Support ESC to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!saving && e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, saving]);

  const changeNumber = (key: NumberFieldKey, value: string) => {
    setNumberDraft(previous => ({ ...previous, [key]: value }));
    setError('');
  };
  const formData = { ...textDraft };
  for (const field of receivingLineNumberFields) {
    const draft = numberDraft[field.key];
    const parsed = draft === undefined ? undefined : parseNumberField(field, draft);
    if (parsed !== undefined) formData[field.key] = parsed;
  }

  const handleSave = async (e: React.SyntheticEvent, confirmFull = false) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    const changes: ReceivingChanges = {};
    for (const field of receivingLineTextFields) {
      const current = textDraft[field.key];
      if (disabled(field.key) || current === item[field.key]) continue;
      const value = field.key === 'notes' ? current : current.trim();
      if (field.required && !value) {
        setError(tr(`请填写${field.zh}`, `Zadajte pole ${field.sk}.`));
        return;
      }
      if (value !== item[field.key]) changes[field.key] = value;
    }
    for (const field of receivingLineNumberFields) {
      const draft = numberDraft[field.key];
      if (disabled(field.key) || draft === undefined || (confirmFull && field.key === 'receivedQty')) continue;
      const amount = parseNumberField(field, draft);
      if (amount === undefined) {
        setError(tr(`${field.zh}数值无效`, `Skontrolujte hodnotu v poli ${field.sk}.`));
        return;
      }
      if (amount !== item[field.key]) changes[field.key] = amount;
    }
    if (!confirmFull && !Object.keys(changes).length) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      if (await (confirmFull ? onConfirmFull(item, changes) : onSave(item, changes))) onClose();
    } finally {
      setSaving(false);
    }
  };

  const priceCheck = checkPriceDiscrepancy(formData, priceBasis);
  const status = calculateItemStatus(formData.expectedQty, formData.receivedQty);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-xs select-none">
      <div role="dialog" aria-modal="true" aria-label={tr('商品详情', 'Detail tovaru')}
        className="flex min-h-0 flex-col overflow-hidden bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl max-h-full animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 flex items-start justify-between bg-slate-50 shrink-0">
          <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2 mr-2">
            <span className="font-mono text-xs font-bold px-2 py-0.5 bg-indigo-100 text-indigo-700 rounded shrink-0">
              #{formData.seq}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="break-words text-sm font-bold text-slate-900">
                {productName(formData)}
              </h3>
              {lang !== 'sk' && formData.chineseName && formData.name && formData.name !== formData.chineseName && (
                <p className="mt-0.5 break-words text-xs text-slate-600">{formData.name}</p>
              )}
              {isNewProduct && <div className="mt-1.5"><ReceivingNewProductBadge /></div>}
              {formData.previousStorePrice != null && <div className="mt-1.5"><ReceivingPriceChangeNotice item={formData} /></div>}
            </div>
            {/* Status Badge */}
            {status === 'matched' && (
              <span className="text-sm font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded shrink-0">
                {tr("足量到货", "Prijaté v plnom množstve")}
              </span>
            )}
            {status === 'partial' && (
              <span className="text-sm font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded shrink-0">
                {tr("部分到货", "Čiastočne prijaté")}
              </span>
            )}
            {status === 'pending' && (
              <span className="text-sm font-bold text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded shrink-0">
                {tr("待验货", "Čaká na kontrolu")}
              </span>
            )}
            {status === 'excess' && (
              <span className="text-sm font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded shrink-0">
                {tr("超收多送", "Prijaté navyše")}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
              disabled={saving}
            className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200 shrink-0"
            aria-label={tr("关闭详情弹窗", "Zavrieť detail")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form id="item-detail-form" onSubmit={event => void handleSave(event)} className="min-h-0 overflow-y-auto overscroll-contain p-4 space-y-3 text-xs select-text">
          {posted && <p className="text-slate-600">
            {tr('入库后只能改核对单价和备注。', 'Položka je importovaná alebo sa importuje. Upraviť možno overenú cenu a poznámku.')}
          </p>}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {productTextFields.map(field => (
              <label key={field.key} className="grid min-w-0 gap-1 font-medium text-slate-700">
                {tr(localizeImsMessage(field.zh), field.sk)}
                <input name={field.key} value={textDraft[field.key]} maxLength={field.maxLength}
                  disabled={disabled(field.key)} autoComplete="off" className={productInputClass}
                  onChange={event => {
                    const value = event.target.value;
                    setTextDraft(previous => ({ ...previous, [field.key]: value }));
                    setError('');
                  }} />
              </label>
            ))}
            {productNumberFields.filter(field => canViewCost || field.key !== 'unitPrice2').map(field => (
              <label key={field.key} className="grid min-w-0 gap-1 font-medium text-slate-700">
                {tr(localizeImsMessage(field.zh), field.sk)}
                <input name={field.key} type="text" inputMode={field.precision === 0 ? 'numeric' : 'decimal'}
                  value={numberDraft[field.key] ?? String(item[field.key] ?? '')} disabled={disabled(field.key)}
                  onChange={event => changeNumber(field.key, event.target.value)} className={productInputClass} />
              </label>
            ))}
          </div>

          {/* Row 2: Price Verification Row (Compact) */}
          <div className="bg-slate-50/80 px-3 py-2 rounded-lg border border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-slate-500 text-sm">{tr("货单优惠价", "Referenčná akciová cena:")}</span>
              <strong className="font-mono-numbers text-indigo-700 text-xs">
                {formatEur(formData.discountPrice)}
              </strong>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="actual-billed-price-input" className="text-slate-600 text-sm font-medium whitespace-nowrap">
                {tr("核对单价", "Overená jednotková cena:")}
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-2 text-slate-400 font-mono-numbers text-xs">€</span>
                <input
                  id="actual-billed-price-input"
                  name="actualBilledPrice"
                  type="text"
                  inputMode="decimal"
                  disabled={saving}
                  value={numberDraft.actualBilledPrice ?? String(item.actualBilledPrice)}
                  onChange={event => changeNumber('actualBilledPrice', event.target.value)}
                  className="w-24 pl-5 pr-2 py-1 bg-white border border-slate-300 rounded font-mono-numbers text-xs font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              {priceCheck.status === 'discrepancy' ? (
                <span className="text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded text-sm font-semibold whitespace-nowrap">
                  {priceCheck.diff > 0 ? '+' : ''}{formatEur(priceCheck.diff)}
                </span>
              ) : (
                <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded text-sm font-semibold whitespace-nowrap">
                  {tr("一致", "Zhoduje sa")}
                </span>
              )}
            </div>
          </div>

          {/* Row 3: Inbound Quantities Stepper (Large Touch Targets for PDA) */}
          <div className="bg-indigo-50/40 p-3 rounded-xl border border-indigo-100 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">{tr("核对到货数量", "Kontrola prijatého množstva")}</span>
              <span className="font-mono-numbers text-slate-700 text-xs">
                {tr("应收", "Očakávané")}: <strong className="text-slate-900 text-sm font-bold">{formData.expectedQty}</strong> {tr("件", "ks")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              {/* Stepper Buttons */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => changeNumber('receivedQty', Math.max(0, formData.receivedQty - 1).toFixed(6))}
                  disabled={disabled('receivedQty') || formData.receivedQty <= 0}
                  className="w-10 h-9 flex items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-800 font-bold active:scale-95 shadow-2xs"
                  aria-label={tr("实收数量减 1", "Odobrať 1 ks z prijatého množstva")}
                >
                  <Minus className="w-4 h-4" />
                </button>

                <div className="flex flex-col items-center justify-center px-2 py-0.5 bg-white border border-slate-300 rounded-lg min-w-[65px]">
                  <span className="text-sm text-slate-400 leading-tight">{tr("实收数量", "Prijaté množstvo")}</span>
                  <input
                    name="receivedQty"
                    type="text"
                    inputMode="decimal"
                    disabled={disabled('receivedQty')}
                    value={numberDraft.receivedQty ?? String(item.receivedQty)}
                    onChange={event => changeNumber('receivedQty', event.target.value)}
                    className="w-12 text-center text-sm font-bold font-mono-numbers text-slate-900 bg-transparent focus:outline-none"
                    aria-label={tr("实收数量", "Prijaté množstvo")}
                  />
                </div>

                <button
                  type="button"
                  disabled={disabled('receivedQty')}
                  onClick={() => changeNumber('receivedQty', (formData.receivedQty + 1).toFixed(6))}
                  className="w-10 h-9 flex items-center justify-center rounded-lg border border-indigo-400 bg-indigo-600 text-white font-bold hover:bg-indigo-700 active:scale-95 shadow-2xs"
                  aria-label={tr("实收数量加 1", "Pridať 1 ks k prijatému množstvu")}
                >
                  <Plus className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={disabled('receivedQty')}
                  onClick={() => changeNumber('receivedQty', (formData.receivedQty + 5).toFixed(6))}
                  className="h-9 px-2 flex items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-mono-numbers text-xs font-semibold active:scale-95"
                  title={tr("加5件", "Pridať 5 ks")}
                >
                  +5
                </button>
              </div>

              {/* Mark Full button */}
              <button
                type="button"
                disabled={saving || (!canImportToStore && posted) || (posted && !pending && item.receivedQty >= item.expectedQty)}
                onClick={event => void handleSave(event, true)}
                className={`px-3 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1 active:scale-95 ${
                  formData.receivedQty === formData.expectedQty
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs'
                }`}
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{pending ? tr("重试入库", "Zopakovať import") : tr("对齐全收", "Prijať celé množstvo")}</span>
              </button>
            </div>

            {/* Damaged and Notes Row */}
            <div className="pt-2 border-t border-indigo-100/80 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 text-sm">{tr("残损破损:", "Poškodené:")}</span>
                <input
                  name="damagedQty"
                  type="text"
                  inputMode="decimal"
                  disabled={disabled('damagedQty')}
                  value={numberDraft.damagedQty ?? String(item.damagedQty)}
                  onChange={event => changeNumber('damagedQty', event.target.value)}
                  className="w-16 px-2 py-0.5 bg-white border border-slate-300 rounded font-mono-numbers text-xs font-semibold text-rose-700 focus:outline-none"
                  aria-label={tr("残损数量", "Poškodené množstvo")}
                />
              </div>

              <div className="flex-1 flex items-center gap-1.5 max-w-[220px]">
                <input
                  name="notes"
                  type="text"
                  maxLength={2000}
                  disabled={saving}
                  value={textDraft.notes}
                  onChange={event => {
                    const value = event.target.value;
                    setTextDraft(previous => ({ ...previous, notes: value }));
                  }}
                  placeholder={tr("可输入备注信息...", "Zadajte poznámku…")}
                  className="w-full px-2 py-0.5 bg-white border border-slate-200 rounded text-sm text-slate-700 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-400"
                />
              </div>
            </div>
          </div>
          {error && <p role="alert" className="font-medium text-rose-700">{error}</p>}
        </form>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2 shrink-0">
          <div className="text-sm text-slate-500 font-mono-numbers">
            {tr("数量差异", "Rozdiel v množstve")}:{' '}
            <strong className={formData.receivedQty - formData.expectedQty === 0 ? 'text-emerald-700 font-bold' : formData.receivedQty > formData.expectedQty ? 'text-purple-700 font-bold' : 'text-rose-700 font-bold'}>
              {formData.receivedQty - formData.expectedQty > 0
                ? `+${formData.receivedQty - formData.expectedQty}`
                : formData.receivedQty - formData.expectedQty}{' '}
              {tr("件", "ks")}
            </strong>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
            >
              {tr("关闭 (ESC)", "Zavrieť (Esc)")}
            </button>
            <button
              type="submit"
              disabled={saving}
              form="item-detail-form"
              className="px-4 py-1.5 text-xs font-bold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 inline-flex items-center gap-1.5 shadow-xs active:scale-95"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{tr("保存 (Enter)", "Uložiť (Enter)")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
