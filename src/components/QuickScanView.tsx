import { ReceivingNewProductBadge } from './ReceivingNewProductBadge';
import { canViewCostAndMargin } from '../core/auth/permissions';
import { ReceivingPriceChangeNotice } from './ReceivingPriceChangeNotice';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Clock, CornerDownLeft, Scan } from 'lucide-react';
import { useIms } from '../context/ImsContext';
import { localizeImsMessage } from '../utils/imsApi';
import { parseStoreImportPrice } from '../modules/receiving/storeImportPrice';
import type { ReceivingLine } from '../modules/receiving/types';

export interface QuickScanResult {
  item: ReceivingLine;
  timestamp: number;
}

interface QuickScanViewProps {
  newBarcodes?: ReadonlySet<string>;
  items: ReceivingLine[];
  onScanMatch: (items: ReceivingLine[]) => void;
  onConfirmReceipt: (item: ReceivingLine, missingQty: number, newPrice: number | null) => Promise<ReceivingLine>;
  canImportToStore: boolean;
  results: QuickScanResult[];
  inputSuspended: boolean;
}

function useScanLabels() {
  const { lang } = useIms();
  const locale = lang === 'sk' ? 'sk-SK' : 'zh-CN';
  const say = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const quantity = new Intl.NumberFormat(locale, { maximumFractionDigits: 6, useGrouping: false });
  const euro = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 6,
  });
  return { lang, locale, say, quantity, euro };
}

function missingQuantity(item: ReceivingLine) {
  return Math.max(0, Number((item.expectedQty - item.receivedQty).toFixed(6)));
}

function isEditingField(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
}

export const QuickScanView: React.FC<QuickScanViewProps> = ({
  newBarcodes,
  items,
  onScanMatch,
  onConfirmReceipt,
  canImportToStore,
  results,
  inputSuspended,
}) => {
  const { lang, locale, say, quantity, euro } = useScanLabels();
  const [query, setQuery] = useState('');
  const [keyboardCompatible, setKeyboardCompatible] = useState(() => {
    try { return localStorage.getItem('ims.quickScan.keyboardCompatible.v2') !== '0'; }
    catch { return true; }
  });
  const toggleKeyboardCompatibility = () => {
    const next = !keyboardCompatible;
    setKeyboardCompatible(next);
    try { localStorage.setItem('ims.quickScan.keyboardCompatible.v2', next ? '1' : '0'); }
    catch { /* The setting remains active for this view if local storage is unavailable. */ }
  };

  const [scanError, setScanError] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const [newPrices, setNewPrices] = useState<Partial<Record<string, number | null>>>({});
  const [priceEditor, setPriceEditor] = useState<{ item: ReceivingLine; text: string } | null>(null);
  const [shortage, setShortage] = useState<{
    resultId: string;
    item: ReceivingLine;
    value: string;
    supplement: boolean;
  } | null>(null);
  const [shortageError, setShortageError] = useState<string | null>(null);
  const [savingShortage, setSavingShortage] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shortageInputRef = useRef<HTMLInputElement>(null);
  const priceDialog = useRef<HTMLDialogElement>(null);
  const editingPrice = priceEditor !== null;
  const historyRef = useRef<HTMLDivElement>(null);
  const latest = results[0];
  const currentItems = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const editingResultId = shortage?.resultId;
  const shortageOutdated = shortage && currentItems.get(shortage.item.id)?.version !== shortage.item.version;

  useEffect(() => {
    if (editingPrice && !inputSuspended && !priceDialog.current?.open) priceDialog.current?.showModal();
  }, [editingPrice, inputSuspended]);

  useEffect(() => {
    if (shortage && (currentItems.get(shortage.item.id)?.storeReceiptPending || currentItems.get(shortage.item.id)?.storeImportPending)) {
      setShortage(null);
    }
  }, [currentItems, shortage]);

  useEffect(() => {
    if (inputSuspended || editingPrice) return;
    if (editingResultId) {
      shortageInputRef.current?.focus();
      shortageInputRef.current?.select();
      return;
    }
    inputRef.current?.focus({ preventScroll: true });

    const appendToScan = (text: string) => {
      inputRef.current?.focus({ preventScroll: true });
      setQuery(previous => previous + text);
      setScanError(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'F2') {
        event.preventDefault();
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
        return;
      }
      if ([...event.key].length !== 1 || isEditingField(event.target)) return;
      if (event.key === ' ' && event.target instanceof Element && event.target.closest('button, [role="button"], a')) return;
      event.preventDefault();
      appendToScan(event.key);
    };

    const handlePaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isEditingField(event.target)) return;
      const text = event.clipboardData?.getData('text/plain');
      if (!text) return;
      event.preventDefault();
      appendToScan(text);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handlePaste);
    };
  }, [editingResultId, inputSuspended, editingPrice]);

  useLayoutEffect(() => {
    if (historyRef.current) historyRef.current.scrollTop = 0;
  }, [latest]);

  const handleExecuteScan = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (shortage || inputSuspended || editingPrice) return;
    const value = query.trim();
    const cleanQuery = value.toLowerCase();
    setQuery('');
    if (!cleanQuery) return;

    const barcodes = items.filter(item => item.barcode?.toLowerCase() === cleanQuery);
    const exact = barcodes.length ? barcodes : items.filter(item => item.itemNo?.toLowerCase() === cleanQuery);
    const matches = exact.length ? exact : items.filter((item) =>
      [item.barcode, item.itemNo, item.name, item.chineseName].some((field) =>
        field?.toLowerCase().includes(cleanQuery)
      )
    );

    inputRef.current?.focus({ preventScroll: true });
    if (!matches.length) {
      setScanError(say(`未找到条码、货号或品名包含「${value}」的商品`, `Pre „${value}“ sa nenašla žiadna položka.`));
      return;
    }

    setScanError(null);
    onScanMatch(matches);
  };

  const applyAction = async (item: ReceivingLine, action: () => Promise<ReceivingLine>) => {
    if (activeAction) return;
    setActiveAction(item.id);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError({ id: item.id, message: error instanceof Error ? localizeImsMessage(error.message)
        : say('保存失败，请重试。', 'Uloženie zlyhalo. Skúste to znova.') });
    } finally {
      setActiveAction(null);
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const confirmReceipt = async (item: ReceivingLine, missingQty: number) => {
    const nextReceived = item.expectedQty - missingQty;
    const alreadyPosted = item.postedStockQty ?? (item.storeImported ? Math.max(0, item.receivedQty - item.damagedQty) : 0);
    const addsStock = Number((nextReceived - item.damagedQty - alreadyPosted - (item.storeImportBaselineQty ?? 0)).toFixed(6)) > 0;
    const pending = item.storeReceiptPending;
    const price = pending ? pending.newPrice
      : item.storeImportPending === 'adjust' ? item.storeImportPrice ?? null
      : item.directStoreImport && addsStock ? newPrices[item.id] ?? null : null;
    const saved = await onConfirmReceipt(item, pending?.missingQty ?? missingQty, price);
    if (price !== null) setNewPrices(previous => ({ ...previous, [item.id]: null }));
    return saved;
  };

  const editShortage = (item: ReceivingLine, supplement: boolean) => {
    setShortage({ resultId: item.id, item, value: '', supplement });
    setActionError(null);
    setShortageError(null);
  };

  const submitShortage = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!shortage || savingShortage || shortageOutdated || inputSuspended) return;
    const value = shortage.value.trim();
    const amount = Number(value.replace(',', '.'));
    const limit = shortage.supplement ? missingQuantity(shortage.item) : shortage.item.expectedQty;
    if (!/^(?:[0-9]+(?:[.,][0-9]{1,6})?|[.,][0-9]{1,6})$/.test(value)
      || !Number.isFinite(amount) || amount <= 0 || amount > limit) {
      setShortageError(say(`请输入大于 0 且不超过 ${quantity.format(limit)} 的数量，最多 6 位小数。`, `Zadajte množstvo väčšie ako 0 a najviac ${quantity.format(limit)}, s najviac 6 desatinnými miestami.`));
      return;
    }
    const missing = shortage.supplement ? Number((limit - amount).toFixed(6)) : amount;

    setShortageError(null);
    setSavingShortage(true);
    try {
      await confirmReceipt(shortage.item, missing);
      setShortage(null);
    } catch (error) {
      setActionError({ id: shortage.item.id, message: error instanceof Error ? localizeImsMessage(error.message)
        : say('保存失败，请重试。', 'Uloženie zlyhalo. Skúste to znova.') });
      setShortage(null);
    } finally {
      setSavingShortage(false);
    }
  };

  return (
    <section aria-label={say('极速扫码', 'Rýchle skenovanie')} className="flex min-h-0 flex-1 flex-col select-none"
      onClick={event => {
        if (inputSuspended || shortage || editingPrice || !(event.target instanceof Element) || isEditingField(event.target)
          || event.target.closest('button, a, label, [role="button"]')) return;
        inputRef.current?.focus({ preventScroll: true });
      }}>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 pb-2 sm:justify-end">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/60 bg-indigo-50 px-2.5 py-0.5 text-sm font-medium text-indigo-700">
          <span className="h-2 w-2 rounded-full bg-indigo-500" />
          {say('可以连续扫码', 'Rýchle skenovanie je aktívne')}
        </span>
        <span className="text-sm text-slate-600">{say(`共 ${items.length} 款`, `Položky: ${items.length}`)}</span>
        <button type="button" aria-pressed={keyboardCompatible} onClick={toggleKeyboardCompatibility}
          className="min-h-11 rounded-lg border border-slate-400 bg-white px-3 py-1 text-sm font-semibold text-slate-700 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-700">
          {say('键盘兼容', 'Kompatibilita klávesnice')}
        </button>
      </div>

      {scanError && (
        <div role="alert" className="mx-auto mb-2 flex w-full max-w-xl shrink-0 items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600 shadow-xs">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" aria-hidden="true" />
          <p className="min-w-0 break-words font-semibold">{localizeImsMessage(scanError)}</p>
        </div>
      )}

      <div ref={historyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]">
        <p role="status" className="sr-only">
          {latest && `${lang === 'sk' ? latest.item.name : latest.item.chineseName || latest.item.name}, ${say('已找到商品', 'Položka bola nájdená')}`}
        </p>
        {results.length > 0 ? (
          <ol aria-label={say('扫描记录', 'História skenovania')} className="mx-auto w-full max-w-xl space-y-2.5 pb-2">
            {results.map(({ item: scanned, timestamp }, index) => {
              const id = scanned.id;
              const current = currentItems.get(id);
              const item = current ?? scanned;
              const editing = shortage?.resultId === id ? shortage : null;
              const confirmed = Boolean(current?.arrivalConfirmed || current?.lastScannedAt);
              const imported = Boolean(current?.storeImported);
              const pending = current?.storeReceiptPending || current?.storeImportPending;
              const remaining = missingQuantity(item);
              const supplement = confirmed && remaining > 0;
              const canReceive = Boolean(current && !pending && (remaining > 0 || !confirmed));
              const blocked = Boolean(activeAction || shortage || inputSuspended || editingPrice);
              const newPrice = item.directStoreImport ? newPrices[id] ?? null : null;
              return (
                <li key={id} className={`space-y-2.5 rounded-xl border bg-white p-3.5 shadow-xs sm:p-4 ${index === 0 ? 'border-indigo-200' : 'border-slate-200'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm font-bold ${confirmed || imported
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                      {confirmed || imported ? <Check className="h-3 w-3" aria-hidden="true" /> : <Clock className="h-3 w-3" aria-hidden="true" />}
                      {pending ? say('入库结果待确认', 'Import čaká na potvrdenie')
                        : supplement ? say('待补货', 'Čaká na doplnenie')
                        : imported ? say('已写入门店库存', 'Importované do skladu')
                        : confirmed ? (item.receivedQty > item.expectedQty ? say('已记录超收', 'Evidovaný nadbytok')
                          : say('确认全收', 'Prijaté celé množstvo'))
                          : say('待手动确认', 'Čaká na potvrdenie')}
                    </span>
                    <time dateTime={new Date(timestamp).toISOString()} className="font-mono-numbers text-sm text-slate-500">
                      {new Date(timestamp).toLocaleTimeString(locale)}
                    </time>
                  </div>
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[clamp(1.25rem,5.6vw,1.875rem)] font-bold leading-tight text-slate-900">{lang === 'sk' ? item.name : item.chineseName || item.name}</h3>
                      {canReceive && canImportToStore && item.directStoreImport && (
                        <button type="button" disabled={blocked}
                          onClick={() => setPriceEditor({ item, text: newPrice === null ? '' : quantity.format(newPrice) })}
                          className="min-h-11 shrink-0 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-sm font-bold text-indigo-800 disabled:opacity-50">
                          {say('调价', 'Zmeniť cenu')}
                        </button>
                      )}
                    </div>
                    {lang === 'zh' && item.chineseName && item.name && item.name !== item.chineseName && (
                      <p className="mt-0.5 break-words text-xs text-slate-600">{item.name}</p>
                    )}
                    <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono-numbers text-[clamp(0.875rem,3.8vw,1rem)] text-slate-600">
                      <span className="break-all">{say('条码', 'Čiarový kód')} {item.barcode || '—'}</span>
                      <span className="break-all">{say('货号', 'Kód tovaru')} {item.itemNo || '—'}</span>
                      {item.supplier && <span className="break-all">{say('供应商', 'Dodávateľ')} {item.supplier}</span>}
                    </p>
                    {item.orderTitle && <p className="mt-0.5 break-words text-xs text-slate-600">
                      {say('货单', 'Doklad')} {item.orderTitle} · {canImportToStore && item.directStoreImport
                        ? say('自动入库', 'Priamy import') : say('仅核对', 'Iba kontrola')}
                    </p>}
                  </div>
                  {!imported && newBarcodes?.has(item.barcode) && <ReceivingNewProductBadge />}
                  {!imported && newPrice === null && <ReceivingPriceChangeNotice item={item} />}
                  <ResultAmounts item={item} confirmed={confirmed} />
                  {newPrice !== null && canReceive &&
                    <p className="text-sm font-bold text-indigo-800">{say('入库新售价', 'Nová cena pri importe')} · {euro.format(newPrice)}</p>}
                  {!current && <p className="text-xs text-slate-500">{say('这件商品已不在货单中。', 'Položka už neexistuje.')}</p>}
                  {current && canReceive && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={blocked}
                        onClick={() => void applyAction(current, () => confirmReceipt(current, 0))}
                        className="min-h-12 flex-1 rounded-lg bg-emerald-700 px-2 py-2 text-[clamp(1rem,4.4vw,1.25rem)] font-bold text-white disabled:opacity-50">
                        {supplement ? say('补齐', 'Doplniť celé množstvo') : say('确认全收', 'Prijať celé množstvo')}
                      </button>
                      {remaining > 0 && <button type="button" disabled={blocked}
                        onClick={() => editShortage(current, supplement)}
                        className="min-h-12 flex-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-2 text-[clamp(1rem,4.4vw,1.25rem)] font-bold text-amber-900 disabled:opacity-50">
                        {supplement ? say('补到一部分', 'Doplniť časť') : say('缺货', 'Chýbajúci tovar')}
                      </button>}
                    </div>
                  )}
                  {current && pending && canImportToStore && (
                    <button type="button" disabled={blocked}
                      onClick={() => void applyAction(current, () => confirmReceipt(current, remaining))}
                      className="min-h-11 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                      {say('重试入库', 'Zopakovať import do skladu')}
                    </button>
                  )}
                  {imported && item.storeImportPrice != null &&
                    <p className="text-xs font-semibold text-emerald-800">{say('上次入库售价', 'Cena pri poslednom importe')} · {euro.format(item.storeImportPrice)}</p>}
                  {item.storeFailure && !actionError && <p className="text-xs font-medium text-rose-700">
                    {say('入库失败。请在货单的「门店入库结果」中重试。', 'Posledný pokus zlyhal. Zopakujte ho vo výsledkoch importu na doklade.')}
                  </p>}
                  {actionError?.id === id && <p role="alert" className="text-xs text-rose-700">{actionError.message}</p>}
                  {editing && (
                    <form onSubmit={submitShortage} className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="grid grow gap-1 text-xs font-medium text-slate-700">
                          {editing.supplement ? say('本次补到数量', 'Doplnené množstvo') : say('缺货数量', 'Chýbajúce množstvo')}
                          <input
                            ref={shortageInputRef}
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            aria-invalid={Boolean(shortageError || shortageOutdated)}
                            disabled={savingShortage}
                            value={editing.value}
                            onChange={(event) => {
                              setShortage({ ...editing, value: event.target.value });
                              setShortageError(null);
                            }}
                            className="w-full min-w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-base text-slate-900 focus:border-indigo-600 focus:outline-none disabled:opacity-50"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={savingShortage}
                          onClick={() => setShortage(null)}
                          className="rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {say('取消', 'Zrušiť')}
                        </button>
                        <button
                          type="submit"
                          disabled={savingShortage || Boolean(shortageOutdated)}
                          className="rounded-lg bg-indigo-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          {savingShortage ? say('正在保存…', 'Ukladá sa…') : editing.supplement ? say('确认补到数量', 'Potvrdiť doplnenie') : say('保存缺货数量', 'Uložiť chýbajúce množstvo')}
                        </button>
                      </div>
                      {shortageOutdated && !savingShortage ? (
                        <p role="alert" className="text-xs text-rose-700">{say('商品有改动。请关闭后重新登记。', 'Položka sa zmenila. Zrušte úpravu a znova otvorte evidenciu chýbajúceho množstva.')}</p>
                      ) : shortageError ? (
                        <p role="alert" className="text-xs text-rose-700">{localizeImsMessage(shortageError)}</p>
                      ) : (
                        <p className="text-xs text-slate-600">{editing.supplement
                            ? say(`尚缺 ${quantity.format(missingQuantity(editing.item))}`, `Ešte chýba ${quantity.format(missingQuantity(editing.item))}`)
                            : say(`应收 ${quantity.format(editing.item.expectedQty)}，请填写缺货数量。`, `Očakávané: ${quantity.format(editing.item.expectedQty)}. Prijaté množstvo je očakávané mínus chýbajúce.`)}</p>
                      )}
                    </form>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="flex min-h-full flex-col items-center justify-center gap-2.5 px-4 py-4 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 shadow-inner">
              <Scan className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">{say('可以开始扫码', 'Pripravené na skenovanie')}</h2>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                {say('扫码找商品，再确认到货。', 'Sken vyhľadá položku bez potvrdenia príjmu. Výsledky sú hore a príjem potvrdíte podľa dokladu.')}
              </p>
            </div>
            <p className="rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-sm text-slate-600">
              {say('快捷键：按', 'Klávesová skratka:')} <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-semibold text-slate-800 shadow-2xs">F2</kbd> {say('切到扫码输入框', 'aktivuje vyhľadávanie.')}
            </p>
          </div>
        )}
      </div>

      {priceEditor && !inputSuspended && (
        <dialog ref={priceDialog} aria-labelledby="quick-sale-price-title"
          onCancel={() => setPriceEditor(null)}
          className="m-auto w-[min(94vw,28rem)] rounded-xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-900/45">
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const price = parseStoreImportPrice(priceEditor.text);
            if (price === undefined) return;
            setNewPrices(previous => ({ ...previous, [priceEditor.item.id]: price }));
            setPriceEditor(null);
          }}>
            <h2 id="quick-sale-price-title" className="break-words font-bold text-slate-900">
              {say('调价', 'Zmeniť cenu')} · {lang === 'sk' ? priceEditor.item.name : priceEditor.item.chineseName || priceEditor.item.name}
            </h2>
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              {say('新售价 (€)', 'Nová predajná cena (€)')}
              <input autoFocus type="text" inputMode="decimal" autoComplete="off" maxLength={24}
                placeholder={say('不改售价可留空', 'Prázdne = pôvodná cena')}
                value={priceEditor.text}
                onChange={event => setPriceEditor({ ...priceEditor, text: event.target.value })}
                className="select-text rounded-lg border border-slate-300 px-3 py-2 text-lg" />
            </label>
            <p className="text-sm text-slate-600">{say('入库时更新售价。', 'Nová cena sa použije pri tomto importe.')}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPriceEditor(null)} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold">
                {say('取消', 'Zrušiť')}
              </button>
              <button type="submit" disabled={parseStoreImportPrice(priceEditor.text) === undefined}
                className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-bold text-white disabled:opacity-50">
                {say('确定', 'Potvrdiť')}
              </button>
            </div>
          </form>
        </dialog>
      )}
      <div className="quick-scan-bar -mx-3 -mb-3 shrink-0 border-t border-slate-200 bg-white px-3 py-2 sm:-mx-4 sm:-mb-4 sm:px-4 lg:-mx-6 lg:px-6">
        <form onSubmit={handleExecuteScan} className="relative mx-auto flex w-full max-w-4xl items-center gap-2">
          <span className="pointer-events-none absolute left-3 text-indigo-600" aria-hidden="true"><Scan className="h-5 w-5" /></span>
          <input
            ref={inputRef}
            type="text"
            inputMode={keyboardCompatible ? 'text' : 'none'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={Boolean(shortage || inputSuspended || editingPrice)}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (scanError) setScanError(null);
            }}
            placeholder={say('扫描条码或输入货号、品名', 'Naskenujte čiarový kód alebo zadajte kód či názov')}
            className="min-h-11 w-full min-w-0 flex-1 rounded-xl border-2 border-slate-400 bg-slate-50 py-2 pl-10 pr-2 text-base font-medium text-slate-900 shadow-inner placeholder:text-slate-600 focus:border-indigo-600 focus:bg-white"
            autoComplete="off"
            aria-label={say('快速扫码查找输入框', 'Vyhľadávanie pri rýchlom skenovaní')}
          />
          <button
            type="submit"
            disabled={Boolean(shortage || inputSuspended || editingPrice)}
            className="flex min-h-11 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50"
          >
            {say('查找', 'Vyhľadať')}
            <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );
};

function ResultAmounts({ item, confirmed }: { item: ReceivingLine; confirmed: boolean }) {
  const { say, quantity, euro } = useScanLabels();
  const { user } = useIms();
  const missing = missingQuantity(item);
  const showReceipt = confirmed || item.receivedQty > 0;
  const amounts = [
    { label: say('应收数量', 'Očakávané množstvo'), value: quantity.format(item.expectedQty) },
    { label: say('实收数量', 'Prijaté množstvo'), value: showReceipt ? quantity.format(item.receivedQty) : '—' },
    { label: say('缺货数量', 'Chýbajúce množstvo'), value: showReceipt ? quantity.format(missing) : '—', warning: showReceipt && missing > 0 },
  ];
  return (
    <div className="grid grid-cols-2 items-start gap-2.5 rounded-lg bg-slate-50 p-2.5 text-[clamp(0.875rem,3.7vw,1rem)]">
      <dl className="min-w-0 space-y-1.5 border-r border-slate-200 pr-2.5">
        <div>
          <dt className="text-slate-600">{say('单价', 'Jednotková cena')}</dt>
          <dd className="[overflow-wrap:anywhere] font-mono-numbers text-[clamp(1.65rem,7.8vw,2.875rem)] font-bold leading-none text-indigo-800">
            {Number.isFinite(item.unitPrice) ? euro.format(item.unitPrice) : '—'}
          </dd>
        </div>
        {canViewCostAndMargin(user) && <div>
          <dt className="text-slate-600">{say('成本', 'Nákupná cena')}</dt>
          <dd className="[overflow-wrap:anywhere] font-mono-numbers text-[clamp(0.9rem,4vw,1.4375rem)] font-bold leading-tight text-orange-800">
            {item.unitPrice2 !== undefined && Number.isFinite(item.unitPrice2) ? euro.format(item.unitPrice2) : '—'}
          </dd>
        </div>}
      </dl>
      <dl className="min-w-0 space-y-1.5">
        {amounts.map(({ label, value, warning }, index) => (
          <div key={label} className="min-w-0">
            <dt className="font-medium text-slate-700">{label}</dt>
            <dd className={`[overflow-wrap:anywhere] font-mono-numbers font-bold leading-tight ${index === 0 ? 'text-[clamp(1.65rem,7.8vw,2.875rem)]' : 'text-[clamp(1rem,4.6vw,1.375rem)]'} ${warning ? 'text-amber-700' : 'text-slate-900'}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
