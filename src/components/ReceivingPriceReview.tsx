import { useReceivingLocale } from '../i18n/receiving';
import { useEffect, useRef, useState } from 'react';
import { formatEur } from '../utils/imsApi';
import { fetchReceivingPrices, isReceivingLookupBarcode } from '../utils/receivingPriceLookup';
import { ReceivingNewProductBadge } from './ReceivingNewProductBadge';
import type { ConfirmPendingReceivingOrder, PendingReceivingOrder, ReceivingPriceQuote } from '../modules/receiving/types';

interface ReceivingPriceReviewProps {
  order: PendingReceivingOrder;
  storeId: number;
  onClose: () => void;
  onConfirm: (prices: Omit<ConfirmPendingReceivingOrder, 'operationId'>) => Promise<void>;
}

function readManualPrice(input: string): number | undefined {
  const value = input.trim().replace(/^€\s*|\s*€$/g, '');
  if (!/^[+-]?(?:\d{1,12}(?:[.,]\d{0,6})?|[.,]\d{1,6})$/.test(value)) return;
  const price = Number(value.replace(',', '.'));
  if (Math.abs(price) <= 999999999999) return price;
}

export function ReceivingPriceReview({ order, storeId, onClose, onConfirm }: ReceivingPriceReviewProps) {
  const { lang, tr } = useReceivingLocale();
  const stockNumber = new Intl.NumberFormat(lang === 'sk' ? 'sk-SK' : 'zh-CN', { maximumFractionDigits: 6 });
  const [prices, setPrices] = useState<Map<string, ReceivingPriceQuote> | null>(null);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [choices, setChoices] = useState<Partial<Record<number, 'file' | 'store' | 'manual'>>>({});
  const [manualInputs, setManualInputs] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const reviewBody = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setLookupFailed(true);
    }, 25_000);
    async function lookupPrices() {
      const barcodes = [...new Set(order.items.map(item => item.barcode).filter(isReceivingLookupBarcode))];
      try {
        const matches = await fetchReceivingPrices(barcodes, storeId, controller.signal);
        if (!controller.signal.aborted) setPrices(matches);
      } catch {
        if (!controller.signal.aborted) setLookupFailed(true);
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void lookupPrices();
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [order, storeId, attempt]);

  const loading = prices === null && !lookupFailed;
  const isNewProduct = (barcode: string) => prices !== null && isReceivingLookupBarcode(barcode) && !prices.has(barcode);
  const newProductsWithPrice = order.items.filter(item => item.unitPrice !== null && isNewProduct(item.barcode));
  const reviewRows = order.items.flatMap((item, line) => {
    const quote = prices?.get(item.barcode);
    const price = quote?.price ?? undefined;
    const direction = price !== undefined && item.unitPrice !== null
      ? Math.sign(Math.round(item.unitPrice * 100) - Math.round(price * 100))
      : 0;
    return item.unitPrice === null || direction !== 0
      ? [{ item, line, price, quantity: quote?.quantity, direction }]
      : [];
  });
  const missingCount = reviewRows.filter(({ item }) => item.unitPrice === null).length;
  const differenceCount = reviewRows.length - missingCount;
  const unmatched = prices ? order.items.filter(item => item.unitPrice !== null && !isNewProduct(item.barcode) && prices.get(item.barcode)?.price == null).length : 0;
  const storePrices: ConfirmPendingReceivingOrder['storePrices'] = [];
  const manualPrices: ConfirmPendingReceivingOrder['storePrices'] = [];
  const filePrices: ConfirmPendingReceivingOrder['storePrices'] = [];
  const unresolved = new Map<number, string>();
  for (const { item, line, price } of reviewRows) {
    const choice = choices[line];
    if (choice === 'store' && price !== undefined) {
      storePrices.push({ line, price });
    } else if (item.unitPrice === null) {
      const manualPrice = choice === 'manual' ? readManualPrice(manualInputs[line] ?? '') : undefined;
      if (manualPrice !== undefined) manualPrices.push({ line, price: manualPrice });
      else unresolved.set(line, (manualInputs[line] ?? '').trim() ? tr("请填写有效售价，例如 2.50 或 2,50。", "Zadajte platnú predajnú cenu, napríklad 2,50.") : tr("请选择门店价，或自己填写售价。", "Vyberte cenu v predajni alebo zadajte predajnú cenu."));
    } else if (choice === 'file' && price !== undefined) {
      filePrices.push({ line, price });
    } else {
      unresolved.set(line, tr("请选择货单价或门店价。", "Vyberte cenu z dokladu alebo cenu v predajni."));
    }
  }

  function retryLookup() {
    setError('');
    setPrices(null);
    setLookupFailed(false);
    setChoices(previous => Object.fromEntries(Object.entries(previous).filter(([, choice]) => choice !== 'store')));
    setAttempt(previous => previous + 1);
  }

  async function save() {
    if (saving || loading) return;
    if (unresolved.size) {
      const line = unresolved.keys().next().value;
      const row = reviewBody.current?.querySelector<HTMLElement>(`[data-review-line="${line}"]`);
      row?.scrollIntoView({ block: 'center', behavior: 'instant' });
      row?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onConfirm({ storePrices, manualPrices, filePrices });
    } catch (error) {
      setError(error instanceof Error ? error.message : tr("比价确认失败，请重试", "Ceny sa nepodarilo potvrdiť. Skúste to znova."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3">
      <section role="dialog" aria-modal="true" aria-label={tr("对比货单价与门店价", "Porovnanie cien na doklade")} className="flex max-h-[90dvh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-xl">
        <header className="shrink-0 border-b border-slate-200 p-4">
          <h2 className="font-bold text-slate-900">{tr("对比货单价与门店价", "Porovnanie cien na doklade")}</h2>
          <p className="mt-1 break-words text-sm text-slate-600">
            {order.title} · {tr(`${order.items.length} 项`, `Počet položiek: ${order.items.length}`)}{prices && tr(` · ${differenceCount} 项价差`, ` · Cenové rozdiely: ${differenceCount}`)}{missingCount > 0 && tr(` · ${missingCount} 项待补单价`, ` · Chýbajúce ceny: ${missingCount}`)}
          </p>
        </header>
        <div ref={reviewBody} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          {loading && <p role="status" className="text-sm text-slate-600">{tr("正在读取门店售价…", "Načítavajú sa predajné ceny…")}</p>}
          {lookupFailed && <p role="alert" className="text-sm text-amber-800">{tr("门店售价读取失败。请重试或手动填写售价。", "Predajné ceny sa nepodarilo načítať. Skúste to znova alebo doplňte chýbajúce ceny ručne.")}</p>}
          {unmatched > 0 && <p className="text-sm text-slate-600">{tr(`${unmatched} 种商品无法匹配门店价，将保留货单价。`, `Položky bez jednoznačnej ceny v predajni (${unmatched}) si ponechajú cenu z dokladu.`)}</p>}
          {prices && reviewRows.length === 0 && unmatched + newProductsWithPrice.length < order.items.length &&
            <p className="text-sm text-slate-600">{tr("找到的商品在货单上和店里的价格相同。", "Ceny pri spárovaných položkách sa zhodujú.")}</p>}
          {missingCount > 0 && <p className="text-sm text-amber-800">{tr("货单缺少单价。请选择门店售价或手动填写。", "Pri položkách bez ceny vyberte cenu v predajni alebo zadajte predajnú cenu ručne.")}</p>}
          {newProductsWithPrice.map((item, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-3 text-sm">
              <ReceivingNewProductBadge />
              <span className="break-all font-semibold">{item.name || item.chineseName}</span>
              <span className="text-slate-600">{item.barcode} · {formatEur(item.unitPrice!)}</span>
            </div>
          ))}
          {reviewRows.map(({ item, line, price, quantity, direction }) => (
            <fieldset key={line} data-review-line={line}
              className={`min-w-0 rounded-lg border p-3 ${unresolved.has(line) ? 'border-amber-300' : 'border-slate-200'}`}>
              <legend className="max-w-full break-words px-1 text-sm font-semibold">{item.name || item.chineseName}</legend>
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-slate-600">
                <p>{isNewProduct(item.barcode) && <ReceivingNewProductBadge />} {[lang === 'sk' ? null : item.chineseName, item.barcode].filter(Boolean).join(' · ')}</p>
                <p>{tr("门店现有库存", "Aktuálny stav zásob")} <strong className="text-slate-900">{quantity != null ? stockNumber.format(quantity) : '—'}</strong></p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {item.unitPrice === null ? (
                  <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
                    <span>{tr("手动填写售价（€）", "Zadať predajnú cenu (€)")}</span>
                    <input type="text" inputMode="decimal" disabled={saving} value={manualInputs[line] ?? ''}
                      aria-invalid={Boolean(choices[line] === 'manual' && (manualInputs[line] ?? '').trim() && unresolved.has(line))}
                      className="min-w-0 rounded-lg border border-slate-300 px-2 py-2 text-sm"
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setManualInputs(previous => ({ ...previous, [line]: value }));
                        setChoices(previous => ({ ...previous, [line]: 'manual' }));
                      }} />
                  </label>
                ) : (
                  <button type="button" disabled={saving} aria-pressed={choices[line] === 'file'}
                    className={`rounded-lg border p-2 text-sm font-semibold ${direction > 0
                      ? 'border-red-300 bg-red-50 text-red-800'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-800'} ${choices[line] === 'file' ? 'ring-2 ring-indigo-500 ring-offset-1' : ''}`}
                    onClick={() => setChoices(previous => ({ ...previous, [line]: 'file' }))}>
                    {tr("货单价", "Cena z dokladu")} {formatEur(item.unitPrice)}
                    <span className="sr-only">{direction > 0 ? tr("，高于门店价", ", vyššia ako cena v predajni") : tr("，低于门店价", ", nižšia ako cena v predajni")}</span>
                  </button>
                )}
                {price !== undefined && <button type="button" disabled={saving} aria-pressed={choices[line] === 'store'}
                  className={`self-end rounded-lg border p-2 text-sm font-semibold ${choices[line] === 'store' ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-700'}`}
                  onClick={() => setChoices(previous => ({ ...previous, [line]: 'store' }))}>
                  {tr("门店价", "Cena v predajni")} {formatEur(price)}
                </button>}
              </div>
              {unresolved.has(line) && <p className="mt-2 text-xs font-medium text-amber-800">{unresolved.get(line)}</p>}
            </fieldset>
          ))}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 p-4">
          {error && <p role="alert" className="w-full text-sm text-rose-700">{error}</p>}
          {unresolved.size > 0 && <p role="status" className="w-full text-sm font-medium text-amber-800">{tr(`还有 ${unresolved.size} 项价格未确认`, `Nepotvrdené ceny: ${unresolved.size}`)}</p>}
          <button type="button" disabled={saving} className="rounded-lg border px-3 py-2 text-sm" onClick={onClose}>{tr("返回待比价", "Späť na doklady na porovnanie")}</button>
          {(lookupFailed || error) && <button type="button" disabled={saving} className="rounded-lg border px-3 py-2 text-sm" onClick={retryLookup}>{tr("重新读取门店价", "Znova načítať ceny v predajni")}</button>}
          {differenceCount > 0 && <button type="button" disabled={saving} className="rounded-lg border px-3 py-2 text-sm"
            onClick={() => setChoices(previous => ({
              ...previous,
              ...Object.fromEntries(reviewRows.filter(({ item }) => item.unitPrice !== null).map(({ line }) => [line, 'file'])),
            }))}>{tr("价格不同时，全部使用货单价", "Pri cenových rozdieloch ponechať ceny z dokladu")}</button>}
          <button type="button" disabled={saving || loading}
            className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={save}>
            {saving ? tr("正在保存…", "Ukladá sa…") : loading ? tr("正在读取门店价…", "Načítavajú sa ceny v predajni…") : lookupFailed && missingCount === 0 ? tr("采用货单价并进入对货列表", "Použiť ceny z dokladu a prejsť na kontrolu") : tr("确认并进入对货列表", "Potvrdiť a prejsť na kontrolu")}
          </button>
        </footer>
      </section>
    </div>
  );
}
