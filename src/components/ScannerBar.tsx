import { useReceivingLocale } from '../i18n/receiving';
import { formatEur } from '../utils/imsApi';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Scan, CornerDownLeft, Check, AlertCircle, ExternalLink } from 'lucide-react';
import { PurchaseItem, calculateItemStatus } from '../utils/reconciliation';

interface ScannerBarProps {
  items: PurchaseItem[];
  onScanMatch: (item: PurchaseItem) => void;
  onOpenItemModal: (item: PurchaseItem) => void;
  lastScannedItem: { item: PurchaseItem; message: string; timestamp: number } | null;
}

export const ScannerBar: React.FC<ScannerBarProps> = ({
  items,
  onScanMatch,
  onOpenItemModal,
  lastScannedItem,
}) => {
  const { lang, productName, tr } = useReceivingLocale();
  const [query, setQuery] = useState('');
  const [matchError, setMatchError] = useState<string | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [multipleMatchesModal, setMultipleMatchesModal] = useState<PurchaseItem[] | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Global keydown shortcut: Press '/' or 'F2' to focus scanner
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2' || (e.key === '/' && (e.target as HTMLElement).tagName !== 'INPUT')) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        inputRef.current &&
        !inputRef.current.contains(e.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Filter matched items dynamically as user types
  const matchedSuggestions = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return [];

    return items.filter((item) => {
      const matchBarcode = item.barcode && item.barcode.toLowerCase().includes(clean);
      const matchItemNo = item.itemNo && item.itemNo.toLowerCase().includes(clean);
      const matchName = item.name && item.name.toLowerCase().includes(clean);
      const matchChinese = item.chineseName && item.chineseName.toLowerCase().includes(clean);
      const matchSupplier = item.supplier && item.supplier.toLowerCase().includes(clean);
      const matchSeq = String(item.seq) === clean;
      return matchBarcode || matchItemNo || matchName || matchChinese || matchSupplier || matchSeq;
    });
  }, [items, query]);

  // Execute scan / search submission
  const handleExecuteScan = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanQuery = query.trim();
    if (!cleanQuery) return;

    setIsDropdownOpen(false);

    // Exact matches first
    const exactBarcode = items.find(
      (item) => item.barcode && item.barcode.toLowerCase() === cleanQuery.toLowerCase()
    );
    if (exactBarcode) {
      onScanMatch(exactBarcode);
      setMatchError(null);
      setQuery('');
      return;
    }

    const exactItemNo = items.find(
      (item) => item.itemNo && item.itemNo.toLowerCase() === cleanQuery.toLowerCase()
    );
    if (exactItemNo) {
      onScanMatch(exactItemNo);
      setMatchError(null);
      setQuery('');
      return;
    }

    // Fuzzy matches
    const matches = matchedSuggestions;

    if (matches.length === 1) {
      // Single match: directly open product info window!
      const target = matches[0];
      onScanMatch(target);
      setMatchError(null);
      setQuery('');
    } else if (matches.length > 1) {
      // Multiple matches: show selection window for user to pick
      setMultipleMatchesModal(matches);
      setMatchError(null);
    } else {
      setMatchError(tr(`未找到条码、货号或品名包含 "${cleanQuery}" 的进货商品`, `Nenašla sa žiadna položka zodpovedajúca výrazu „${cleanQuery}“.`));
      setTimeout(() => setMatchError(null), 3500);
    }
  };

  const handleSelectSuggestion = (item: PurchaseItem) => {
    setIsDropdownOpen(false);
    setQuery('');
    onScanMatch(item);
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-3 relative">
      <form onSubmit={handleExecuteScan} className="relative flex items-center">
        <div className="absolute left-3 text-slate-400 pointer-events-none flex items-center">
          <Scan className="w-5 h-5 text-indigo-600" />
        </div>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsDropdownOpen(true);
            if (matchError) setMatchError(null);
          }}
          onFocus={() => {
            if (query.trim()) setIsDropdownOpen(true);
          }}
          placeholder={tr("输入商品条码、货号、品名或中文查找，回车立即弹出商品信息窗口 (按F2聚焦)...", "Zadajte čiarový kód, kód alebo názov tovaru. Enter otvorí detail, F2 aktivuje pole.")}
          className="w-full pl-11 pr-24 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-colors font-medium"
          autoComplete="off"
          inputMode="text"
          aria-label={tr("查找商品输入框", "Vyhľadávanie tovaru")}
        />
        <div className="absolute right-2 flex items-center gap-1.5">
          <button
            type="submit"
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-md hover:bg-indigo-700 active:bg-indigo-800 transition-colors shadow-2xs"
            title={tr("按Enter或点击立即查找并弹出商品信息窗口", "Stlačte Enter alebo kliknite a otvorte detail tovaru.")}
          >
            <span>{tr("查找商品", "Vyhľadať")}</span>
            <CornerDownLeft className="w-3 h-3" />
          </button>
        </div>
      </form>

      {/* Real-time Search Dropdown Suggestions (Opens as user types) */}
      {isDropdownOpen && query.trim().length > 0 && (
        <div
          ref={dropdownRef}
          className="absolute left-3 right-3 top-[60px] z-30 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden max-h-72 overflow-y-auto divide-y divide-slate-100"
        >
          <div className="px-3 py-2 bg-slate-50 text-sm font-semibold text-slate-500 flex items-center justify-between">
            <span>{tr(`匹配到 ${matchedSuggestions.length} 款商品 (点击或回车弹出商品窗口):`, `Nájdené položky: ${matchedSuggestions.length}. Kliknite alebo stlačte Enter.`)}</span>
            <span className="text-slate-400 font-normal">{tr("ESC 关闭下拉", "Esc zavrie výsledky")}</span>
          </div>

          {matchedSuggestions.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-400">
              {tr("未找到匹配的商品，按回车可尝试模糊检索", "Nenašli sa zhodné položky. Stlačte Enter na rozšírené vyhľadávanie.")}
            </div>
          ) : (
            matchedSuggestions.map((item) => {
              const status = calculateItemStatus(item.expectedQty, item.receivedQty);
              return (
                <div
                  key={item.id}
                  onClick={() => handleSelectSuggestion(item)}
                  className="px-3 py-2.5 hover:bg-indigo-50/60 cursor-pointer flex items-center justify-between gap-3 text-xs transition-colors"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="font-mono text-slate-400 text-sm w-6 shrink-0 text-center">
                      #{item.seq}
                    </span>
                    <div className="min-w-0 break-words">
                      <div className="font-semibold text-slate-900">
                        {productName(item)}
                      </div>
                      {lang !== 'sk' && item.chineseName && item.name && item.name !== item.chineseName && (
                        <div className="text-slate-600">{item.name}</div>
                      )}
                      <div className="text-sm text-slate-500 font-mono-numbers">
                        {tr("条码", "Čiarový kód")}: {item.barcode || '-'} · {tr("货号", "Kód tovaru")}: {item.itemNo || '-'} · {tr("优惠价", "Akciová cena")}: {formatEur(item.discountPrice)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-sm font-mono-numbers text-slate-600">
                      {tr("实收", "Prijaté")} <strong className="text-slate-900">{item.receivedQty}</strong> / {item.expectedQty}
                    </span>
                    <span className="text-indigo-600 font-medium text-sm flex items-center gap-0.5">
                      <span>{tr("验货", "Skontrolovať")}</span>
                      <ExternalLink className="w-3 h-3" />
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Real-time Feedback Toast / Banner */}
      {matchError && (
        <div className="mt-2 text-xs text-rose-600 bg-rose-50 border border-rose-200 px-3 py-2 rounded-lg flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
          <span>{matchError}</span>
        </div>
      )}

      {lastScannedItem && !matchError && (
        <div className="mt-2 text-xs bg-indigo-50/80 border border-indigo-100 text-indigo-900 px-3 py-2 rounded-lg flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-start gap-2">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="min-w-0 break-words font-semibold text-slate-900">
              {productName(lastScannedItem.item)}
            </span>
            <span className="text-slate-500 font-mono text-sm">
              [{lastScannedItem.item.barcode || lastScannedItem.item.itemNo}]
            </span>
            <span className="text-indigo-700">· {lastScannedItem.message}</span>
          </div>
          <button
            onClick={() => onOpenItemModal(lastScannedItem.item)}
            className="text-indigo-600 hover:text-indigo-800 font-semibold underline text-sm shrink-0"
          >
            {tr("打开商品信息窗口", "Otvoriť detail tovaru")}
          </button>
        </div>
      )}

      {/* Multiple Matches Selection Modal (If query matched multiple items on submit) */}
      {multipleMatchesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {tr(`找到 ${multipleMatchesModal.length} 款匹配商品`, `Počet nájdených položiek: ${multipleMatchesModal.length}`)}
                </h3>
                <p className="text-sm text-slate-500 mt-0.5">
                  {tr("关键词同时匹配到多款商品，请点击目标商品打开信息窗口", "Výrazu zodpovedá viac položiek. Vyberte tovar, ktorého detail chcete otvoriť.")}
                </p>
              </div>
              <button
                onClick={() => setMultipleMatchesModal(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <div className="p-3 flex-1 overflow-y-auto divide-y divide-slate-100 text-xs">
              {multipleMatchesModal.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setMultipleMatchesModal(null);
                    setQuery('');
                    onOpenItemModal(item);
                  }}
                  className="p-3 hover:bg-indigo-50/60 cursor-pointer rounded-lg flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5 break-words">
                    <div className="font-bold text-slate-900">
                      #{item.seq} {productName(item)}
                    </div>
                    {lang !== 'sk' && item.chineseName && item.name && item.name !== item.chineseName && (
                      <div className="text-xs text-slate-600">{item.name}</div>
                    )}
                    <div className="text-sm text-slate-500 font-mono-numbers">
                      {tr("条码", "Čiarový kód")}: {item.barcode || '-'} · {tr("货号", "Kód tovaru")}: {item.itemNo || '-'} · {tr("优惠价", "Akciová cena")}: {formatEur(item.discountPrice)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-xs font-mono-numbers font-semibold block text-slate-800">
                      {tr("实收", "Prijaté")}: {item.receivedQty} / {item.expectedQty}
                    </span>
                    <span className="text-sm text-indigo-600 font-medium">{tr("查看商品窗口 →", "Otvoriť detail →")}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 text-right">
              <button
                onClick={() => setMultipleMatchesModal(null)}
                className="px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
              >
                {tr("取消", "Zrušiť")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
