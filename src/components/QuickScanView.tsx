import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, CornerDownLeft, Scan } from 'lucide-react';
import type { ReceivingLine } from '../modules/receiving/types';

export interface QuickScanResult {
  id: string;
  item: ReceivingLine;
  message: string;
  timestamp: number;
}

interface QuickScanViewProps {
  items: ReceivingLine[];
  onScanMatch: (item: ReceivingLine) => Promise<void>;
  onSaveShortage: (item: ReceivingLine, missingQty: number) => Promise<void>;
  onOpenItemModal: (item: ReceivingLine) => void;
  results: QuickScanResult[];
  isDetailOpen: boolean;
}

const euro = new Intl.NumberFormat('zh', {
  style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const quantity = new Intl.NumberFormat('zh', { maximumFractionDigits: 6, useGrouping: false });

function missingQuantity(item: ReceivingLine) {
  return Math.max(0, item.expectedQty - item.receivedQty);
}

export const QuickScanView: React.FC<QuickScanViewProps> = ({
  items,
  onScanMatch,
  onSaveShortage,
  onOpenItemModal,
  results,
  isDetailOpen,
}) => {
  const [query, setQuery] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [pendingScans, setPendingScans] = useState(0);
  const [shortage, setShortage] = useState<{
    resultId: string;
    item: ReceivingLine;
    value: string;
  } | null>(null);
  const [shortageError, setShortageError] = useState<string | null>(null);
  const [savingShortage, setSavingShortage] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shortageInputRef = useRef<HTMLInputElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const latest = results[0];
  const currentItems = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const editingResultId = shortage?.resultId;
  const shortageOutdated = shortage && currentItems.get(shortage.item.id)?.version !== shortage.item.version;

  useEffect(() => {
    if (isDetailOpen) return;
    if (editingResultId) {
      shortageInputRef.current?.focus();
      shortageInputRef.current?.select();
      return;
    }
    inputRef.current?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingResultId, isDetailOpen]);

  useLayoutEffect(() => {
    if (historyRef.current) historyRef.current.scrollTop = 0;
  }, [latest]);

  const handleExecuteScan = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (shortage) return;
    const value = query.trim();
    const cleanQuery = value.toLowerCase();
    if (!cleanQuery) return;

    const exact = items.find((item) => item.barcode?.toLowerCase() === cleanQuery)
      ?? items.find((item) => item.itemNo?.toLowerCase() === cleanQuery);
    const matches = exact ? [] : items.filter((item) =>
      [item.barcode, item.itemNo, item.name, item.chineseName].some((field) =>
        field?.toLowerCase().includes(cleanQuery)
      )
    );
    const target = exact ?? matches.find((item) => item.receivedQty < item.expectedQty) ?? matches[0];

    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
    if (!target) {
      setScanError(`未找到条码、货号或品名包含「${value}」的商品`);
      return;
    }

    setScanError(null);
    setQuery('');
    setPendingScans((pending) => pending + 1);
    try {
      await onScanMatch(target);
    } catch (error) {
      setScanError(error instanceof Error ? error.message : '扫码保存失败，请重试');
    } finally {
      setPendingScans((pending) => pending - 1);
    }
  };

  const editShortage = (resultId: string, item: ReceivingLine) => {
    setShortage({ resultId, item, value: quantity.format(missingQuantity(item)) });
    setShortageError(null);
  };

  const submitShortage = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!shortage || savingShortage || shortageOutdated) return;
    const value = shortage.value.trim();
    const missing = Number(value.replace(',', '.'));
    if (!/^(?:[0-9]+(?:[.,][0-9]{1,6})?|[.,][0-9]{1,6})$/.test(value)
      || !Number.isFinite(missing) || missing > shortage.item.expectedQty) {
      setShortageError(`请输入 0 到 ${quantity.format(shortage.item.expectedQty)} 之间的缺货数量，最多 6 位小数。`);
      return;
    }

    setShortageError(null);
    setSavingShortage(true);
    try {
      await onSaveShortage(shortage.item, missing);
      setShortage(null);
    } catch (error) {
      setShortageError(error instanceof Error ? error.message : '缺货数量保存失败，请重试');
    } finally {
      setSavingShortage(false);
    }
  };

  return (
    <section aria-label="极速扫码" className="flex min-h-0 flex-1 flex-col select-none">
      <div className="flex shrink-0 items-center justify-center gap-2 pb-2 sm:justify-end">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/60 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700">
          <span className="h-2 w-2 rounded-full bg-indigo-500" />
          极速扫码激活
        </span>
        <span className="text-[11px] text-slate-400">共 {items.length} 款</span>
      </div>

      {scanError && (
        <div role="alert" className="mx-auto mb-2 flex w-full max-w-xl shrink-0 items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600 shadow-xs">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" aria-hidden="true" />
          <p className="min-w-0 break-words font-semibold">{scanError}</p>
        </div>
      )}

      <div ref={historyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]">
        <p role="status" className="sr-only">
          {latest && `${latest.item.chineseName || latest.item.name}，${latest.message}`}
        </p>
        {results.length > 0 ? (
          <ol aria-label="扫描记录" className="mx-auto w-full max-w-xl space-y-2.5 pb-2">
            {results.map(({ id, item, message, timestamp }, index) => {
              const current = currentItems.get(item.id);
              const editing = shortage?.resultId === id ? shortage : null;
              return (
                <li key={id} className={`space-y-2.5 rounded-xl border bg-white p-3.5 shadow-xs sm:p-4 ${index === 0 ? 'border-indigo-200' : 'border-slate-200'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-600">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      核验录入成功
                    </span>
                    <time dateTime={new Date(timestamp).toISOString()} className="font-mono-numbers text-[10px] text-slate-500">
                      {new Date(timestamp).toLocaleTimeString()}
                    </time>
                  </div>
                  <div>
                    <h3 className="break-words text-sm font-bold text-slate-900">{item.chineseName || item.name}</h3>
                    {item.chineseName && item.name && item.name !== item.chineseName && (
                      <p className="mt-0.5 break-words text-xs text-slate-600">{item.name}</p>
                    )}
                    <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono-numbers text-[11px] text-slate-500">
                      <span className="break-all">条码 {item.barcode || '—'}</span>
                      <span className="break-all">货号 {item.itemNo || '—'}</span>
                      {item.supplier && <span className="break-all">供方 {item.supplier}</span>}
                    </p>
                    {item.orderTitle && <p className="mt-0.5 break-words text-[11px] text-slate-500">货单 {item.orderTitle}</p>}
                  </div>
                  <ResultAmounts item={item} />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-indigo-700">{message}</p>
                    {current && (
                      <div className="flex flex-wrap gap-2">
                        {index === 0 && !editing && (
                          <button
                            type="button"
                            disabled={pendingScans > 0 || Boolean(shortage)}
                            onClick={() => editShortage(id, current)}
                            className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                          >
                            登记缺货
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(shortage)}
                          onClick={() => onOpenItemModal(current)}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
                        >
                          查看详情
                        </button>
                      </div>
                    )}
                  </div>
                  {editing && (
                    <form onSubmit={submitShortage} className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="grid grow gap-1 text-xs font-medium text-slate-700">
                          缺货数量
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
                          取消
                        </button>
                        <button
                          type="submit"
                          disabled={savingShortage || Boolean(shortageOutdated)}
                          className="rounded-lg bg-indigo-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          {savingShortage ? '正在保存…' : '保存缺货'}
                        </button>
                      </div>
                      {shortageOutdated && !savingShortage ? (
                        <p role="alert" className="text-xs text-rose-700">商品已更新，请取消后重新打开缺货登记。</p>
                      ) : shortageError ? (
                        <p role="alert" className="text-xs text-rose-700">{shortageError}</p>
                      ) : (
                        <p className="text-xs text-slate-600">应收 {quantity.format(editing.item.expectedQty)}，实收为应收减去缺货数量。</p>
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
              <h2 className="text-base font-bold text-slate-900">PDA 快速扫码就绪</h2>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                扫描结果会显示在页面顶部，可连续扫码。
              </p>
            </div>
            <p className="rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-[10px] text-slate-600">
              快捷键：按 <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-semibold text-slate-800 shadow-2xs">F2</kbd> 聚焦输入框
            </p>
          </div>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-[calc(52px+env(safe-area-inset-bottom))] z-40 border-t border-slate-200 bg-white/95 p-3 shadow-xl backdrop-blur-md sm:bottom-[calc(56px+env(safe-area-inset-bottom))] sm:p-3.5">
        <form onSubmit={handleExecuteScan} className="relative mx-auto flex w-full max-w-4xl items-center">
          <span className="pointer-events-none absolute left-4 text-indigo-600" aria-hidden="true"><Scan className="h-5 w-5" /></span>
          <input
            ref={inputRef}
            type="text"
            disabled={Boolean(shortage)}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (scanError) setScanError(null);
            }}
            placeholder="扫描条码或输入货号、品名"
            className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3.5 pl-12 pr-24 text-base font-medium text-slate-900 shadow-inner transition-all placeholder:text-slate-400 hover:border-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none sm:py-4"
            autoComplete="off"
            aria-label="快速扫码查找输入框"
          />
          <button
            type="submit"
            disabled={Boolean(shortage)}
            className="absolute right-2 flex items-center gap-1 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition-colors hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50"
          >
            查找
            <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );
};

function ResultAmounts({ item }: { item: ReceivingLine }) {
  const missing = missingQuantity(item);
  const amounts = [
    { label: '应收数量', value: quantity.format(item.expectedQty) },
    { label: '实收数量', value: quantity.format(item.receivedQty) },
    { label: '缺货数量', value: quantity.format(missing), warning: missing > 0 },
  ];
  return (
    <div className="grid grid-cols-2 items-start gap-2.5 rounded-lg bg-slate-50 p-2.5 text-xs">
      <dl className="min-w-0 space-y-1.5 border-r border-slate-200 pr-2.5">
        <div>
          <dt className="text-slate-600">单价</dt>
          <dd className="break-words font-mono-numbers text-[15px] font-bold leading-tight text-indigo-800 sm:text-lg">
            {Number.isFinite(item.unitPrice) ? euro.format(item.unitPrice) : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-slate-600">成本</dt>
          <dd className="break-words font-mono-numbers text-[15px] font-bold leading-tight text-orange-800 sm:text-lg">
            {Number.isFinite(item.unitPrice2) ? euro.format(item.unitPrice2) : '—'}
          </dd>
        </div>
      </dl>
      <dl className="min-w-0 space-y-1.5">
        {amounts.map(({ label, value, warning }) => (
          <div key={label} className="flex items-baseline justify-between gap-2">
            <dt className="shrink-0 text-slate-600">{label}</dt>
            <dd className={`min-w-0 break-all text-right font-mono-numbers text-sm font-bold ${warning ? 'text-amber-700' : 'text-slate-900'}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
