import { ReceivingNewProductBadge } from './ReceivingNewProductBadge';
import { useReceivingLocale } from '../i18n/receiving';
import { formatEur } from '../utils/imsApi';
import { ReceivingPriceChangeNotice } from './ReceivingPriceChangeNotice';
import React, { useState } from 'react';
import { calculateItemStatus, checkPriceDiscrepancy } from '../utils/reconciliation';
import type { ReceivingChanges, ReceivingLine } from '../modules/receiving/types';
import { CheckCheck, Package } from 'lucide-react';

interface PdaListViewProps {
  newBarcodes?: ReadonlySet<string>;
  items: ReceivingLine[];
  priceBasis: 'discountPrice' | 'unitPrice' | 'unitPrice2';
  onUpdateItem: (item: ReceivingLine, updates: ReceivingChanges) => Promise<boolean>;
  onConfirmFull: (item: ReceivingLine) => Promise<boolean>;
  canImportToStore: boolean;
  onSelectItemForDetail: (item: ReceivingLine) => void;
  highlightedItemId: string | null;
}

export const PdaListView: React.FC<PdaListViewProps> = ({
  newBarcodes,
  items,
  priceBasis,
  onUpdateItem,
  onConfirmFull,
  canImportToStore,
  onSelectItemForDetail,
  highlightedItemId,
}) => {
  const { lang, productName, tr, canViewCost } = useReceivingLocale();
  const [confirming, setConfirming] = useState<string | null>(null);
  const handleMarkAll = async (item: ReceivingLine) => {
    if (confirming) return;
    setConfirming(item.id);
    try {
      await onConfirmFull(item);
    } finally {
      setConfirming(null);
    }
  };

  if (items.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-500">
        <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
        <p className="text-sm font-semibold text-slate-800">{tr("暂无符合条件的商品", "Žiadne položky nespĺňajú podmienky")}</p>
        <p className="text-xs text-slate-400 mt-1">{tr("请扫码或检查上方单据勾选与过滤状态", "Naskenujte kód alebo skontrolujte výber dokladov a filtre.")}</p>
      </div>
    );
  }

  const title = tr('商品核对明细', 'Položky na kontrolu');
  const columns = [
    tr('商品', 'Tovar'), tr('应收', 'Očakávané'), tr('实收', 'Prijaté'),
    tr('状态', 'Stav'), tr('售价', 'Predajná cena'), ...(canViewCost ? [tr('成本', 'Nákupná cena')] : []),
    tr('操作', 'Akcie'),
  ];
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl border border-slate-200 bg-white" role="region" aria-label={title} tabIndex={0}>
      <table className="w-full text-sm text-slate-900">
        <caption className="sr-only">{title}</caption>
        <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
          <tr>{columns.map((column, index) => (
            <th key={column} scope="col" className={`whitespace-nowrap px-2 py-1.5 sm:px-3 ${index === 0 ? 'w-full text-left' : 'text-center'}`}>
              {column}
            </th>
          ))}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map(item => {
            const pending = Boolean(item.storeReceiptPending || item.storeImportPending);
            const locked = Boolean(pending || item.storeImported || item.arrivalConfirmed);
            const canConfirmFull = !pending && (canImportToStore
              ? item.receivedQty < item.expectedQty || (Boolean(item.directStoreImport) && !locked && item.receivedQty !== 0)
              : !locked && item.receivedQty !== item.expectedQty);
            const status = calculateItemStatus(item.expectedQty, item.receivedQty);
            const priceCheck = checkPriceDiscrepancy(item, priceBasis);
            const isHighlighted = highlightedItemId === item.id;

            const statusLabels = {
              matched: tr('足量到货', 'Prijaté v plnom množstve'),
              partial: tr('部分到货', 'Čiastočne prijaté'),
              pending: tr('待核对', 'Na kontrolu'),
              excess: tr('超收', 'Prebytok'),
            };
            const statusClass = {
              matched: 'bg-emerald-50 text-emerald-800',
              partial: 'bg-amber-50 text-amber-900',
              pending: 'bg-slate-100 text-slate-700',
              excess: 'bg-purple-50 text-purple-800',
            };
            return (
              <tr key={item.id} id={`pda-item-${item.id}`} className={isHighlighted ? 'bg-indigo-100' : 'hover:bg-slate-50'}>
                <th scope="row" className="w-full min-w-36 px-2 py-0.5 sm:px-3 text-left align-middle font-normal sm:min-w-56">
                  <button type="button" className="min-h-8 w-full rounded-md py-0.5 text-start [overflow-wrap:anywhere] hover:bg-indigo-50 pointer-coarse:min-h-11"
                    onClick={() => onSelectItemForDetail(item)} aria-label={`${tr('打开商品详情', 'Otvoriť detail tovaru')} ${productName(item)}`}>
                    <span className="block font-semibold text-indigo-700">{productName(item)}</span>
                    {lang !== 'sk' && item.chineseName && item.name !== item.chineseName &&
                      <span className="block text-slate-600">{item.name}</span>}
                    <span className="block font-mono-numbers text-slate-600">{item.barcode || item.itemNo}</span>
                  </button>
                  {(newBarcodes?.has(item.barcode) || item.previousStorePrice != null || priceCheck.status === 'discrepancy') &&
                    <div className="flex flex-wrap gap-1 pb-1">
                      {newBarcodes?.has(item.barcode) && <ReceivingNewProductBadge />}
                      <ReceivingPriceChangeNotice item={item} discrepancy={priceCheck.status === 'discrepancy'} />
                    </div>}
                </th>
                <td className="px-2 py-0.5 text-center sm:px-3 font-mono-numbers">{item.expectedQty}</td>
                <td className="px-2 py-0.5 text-center sm:px-3 font-mono-numbers">
                  {locked || confirming ? <strong>{item.receivedQty}</strong> : <ReceivedQuantityInput item={item} onUpdateItem={onUpdateItem} />}
                </td>
                <td className="px-2 py-0.5 text-center sm:px-3">
                  <span className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 font-semibold ${statusClass[status]}`}>{statusLabels[status]}</span>
                </td>
                <td className="whitespace-nowrap px-2 py-0.5 text-center sm:px-3 font-mono-numbers">{formatEur(item.unitPrice)}</td>
                {canViewCost && <td className="whitespace-nowrap px-2 py-0.5 text-center sm:px-3 font-mono-numbers">{formatEur(item.unitPrice2)}</td>}
                <td className="px-2 py-0.5 text-center sm:px-3">
                  {canConfirmFull && (
                    <button
                      type="button"
                      disabled={Boolean(confirming)}
                      onClick={() => void handleMarkAll(item)}
                      className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md bg-indigo-100 px-2 py-0.5 pointer-coarse:min-h-11 text-xs font-semibold text-indigo-700 hover:bg-indigo-200 disabled:opacity-50"
                    >
                      <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{tr('对齐全收', 'Prijať celé množstvo')}</span>
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

function ReceivedQuantityInput({
  item, onUpdateItem,
}: {
  item: ReceivingLine;
  onUpdateItem: PdaListViewProps['onUpdateItem'];
}) {
  const { tr } = useReceivingLocale();
  const [draft, setDraft] = useState<{ value: string; item: ReceivingLine } | null>(null);
  return (
    <input
      type="number"
      min="0"
      step="any"
      value={draft?.value ?? item.receivedQty}
      onFocus={() => setDraft({ value: String(item.receivedQty), item })}
      onChange={(e) => setDraft({ value: e.target.value, item: draft?.item ?? item })}
      onBlur={() => {
        if (!draft) return;
        const quantity = Math.max(0, Number(draft.value));
        if (Number.isFinite(quantity) && quantity !== draft.item.receivedQty) {
          void onUpdateItem(draft.item, { receivedQty: quantity });
        }
        setDraft(null);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      className="min-h-8 w-14 pointer-coarse:min-h-11 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none rounded-lg border border-slate-300 bg-white px-1 text-center text-base font-bold font-mono-numbers text-slate-900"
      aria-label={`${tr("实收数量", "Prijaté množstvo")} ${item.name}`}
    />
  );
}
