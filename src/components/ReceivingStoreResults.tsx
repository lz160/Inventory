import { useState } from 'react';
import { useReceivingLocale } from '../i18n/receiving';
import { formatEur, localizeImsMessage } from '../utils/imsApi';
import type { ReceivingOrder, ReceivingLine } from '../modules/receiving/types';

export function ReceivingStoreResults({ order, storeName, onRetry }: {
  order: ReceivingOrder; storeName: string; onRetry?: (line: ReceivingLine) => Promise<unknown>;
}) {
  const { tr, lang, productName } = useReceivingLocale();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const resultFor = (line: ReceivingLine) => {
    if (line.storeReceiptPending || line.storeImportPending) return 'pending';
    if (line.storeFailure) return 'failed';
    if (line.storeImported) return 'posted';
    return order.directStoreImport && !line.arrivalConfirmed ? 'waiting' : 'off';
  };
  const labels = {
    pending: tr('结果待确认', 'Výsledok čaká na potvrdenie'),
    failed: tr('写入失败', 'Import zlyhal'),
    posted: tr('已写入', 'Importované'),
    waiting: tr('待写入', 'Čaká na import'),
    off: tr('未写入门店', 'Bez importu do skladu'),
  };
  const retries = order.items.filter(line => ['pending', 'failed'].includes(resultFor(line)));
  const retry = async (lines: ReceivingLine[]) => {
    if (!onRetry || busy) return;
    setBusy(true);
    try {
      for (const line of lines) {
        setErrors(previous => ({ ...previous, [line.id]: '' }));
        try {
          await onRetry(line);
        } catch (error) {
          setErrors(previous => ({ ...previous, [line.id]: error instanceof Error ? error.message : labels.failed }));
        }
      }
    } finally { setBusy(false); }
  };
  const qty = new Intl.NumberFormat(lang === 'zh' ? 'zh-CN' : 'sk-SK', { maximumFractionDigits: 6 });
  const timestamp = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'sk-SK', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Bratislava',
  });
  return <details className="rounded-xl border border-slate-200 bg-white p-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-semibold">
      {tr('门店入库结果', 'Výsledky importu do skladu')} · {storeName}
      {retries.length ? ` · ${tr(`${retries.length} 项需处理`, `Na riešenie: ${retries.length}`)}` : ''}
    </summary>
    {open && onRetry && retries.length > 0 && <button type="button" disabled={busy}
      onClick={() => void retry(retries)} className="my-2 rounded-lg bg-indigo-700 px-3 py-1.5 text-sm text-white disabled:opacity-50">
      {tr('重试失败及待确认项', 'Zopakovať zlyhané a nepotvrdené položky')}
    </button>}
    {open && <div className="overflow-auto">
      <table className="mt-2 w-full min-w-[35rem] text-left text-xs">
        <thead className="bg-slate-100"><tr>{[
          tr('商品', 'Tovar'), tr('状态', 'Stav'), tr('累计写入数量', 'Importované množstvo'),
          tr('最近写入售价', 'Posledná importovaná cena'), tr('原因 / 操作', 'Dôvod / úkon'),
        ].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{order.items.map(line => {
          const status = resultFor(line);
          const failure = errors[line.id] || (line.storeFailure ? localizeImsMessage(line.storeFailure.reason) : '');
          const canRetry = status === 'pending' || status === 'failed';
          const price = line.storeImportPrice;
          return <tr key={line.id}>
            <th scope="row" className="min-w-32 p-2"><span className="font-semibold">{productName(line)}</span><br />{line.barcode}</th>
            <td className={`p-2 font-semibold ${status === 'posted' ? 'text-emerald-700' : canRetry ? 'text-amber-800' : 'text-slate-600'}`}>
              {labels[status]}
              {line.storeLastImportedAt && <span className="block font-normal">{timestamp.format(new Date(line.storeLastImportedAt))}</span>}
            </td>
            <td className="p-2">{qty.format(line.postedStockQty ?? 0)}</td>
            <td className="p-2">{price == null ? line.storeImported ? tr('保留门店价', 'Ponechaná cena v sklade') : '—' : formatEur(price)}</td>
            <td className="p-2 text-slate-700">
              {failure && <div>{failure}</div>}
              {onRetry && canRetry && <button type="button" disabled={busy} onClick={() => void retry([line])}
                className="font-semibold text-indigo-700 disabled:opacity-50">{tr('重试此项', 'Zopakovať položku')}</button>}
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </details>;
}
