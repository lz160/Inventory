import { useIms } from '../context/ImsContext';
import { formatEur } from '../utils/imsApi';
import React from 'react';
import { PurchaseItem, OrderMetrics, checkPriceDiscrepancy, calculateItemStatus } from '../utils/reconciliation';
import { ExportDropdown } from './ExportDropdown';
import { AlertTriangle, CheckCircle2, PackageX, TrendingDown, TrendingUp, DollarSign, ArrowRight } from 'lucide-react';

interface AuditReportViewProps {
  items: PurchaseItem[];
  metrics: OrderMetrics;
  priceBasis: 'discountPrice' | 'unitPrice' | 'unitPrice2';
  onNavigateToItem: (itemId: string) => void;
  onExportPos: () => void;
  onExportAudit: () => void;
}

export const AuditReportView: React.FC<AuditReportViewProps> = ({
  items,
  metrics,
  priceBasis,
  onNavigateToItem,
  onExportPos,
  onExportAudit,
}) => {
  const { lang } = useIms();
  const say = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  // Categorize items
  const shortageItems = items.filter((item) => item.receivedQty < item.expectedQty);
  const excessItems = items.filter((item) => item.receivedQty > item.expectedQty);
  const damagedItems = items.filter((item) => (item.damagedQty || 0) > 0);
  const priceDiscrepancyItems = items.filter(
    (item) => checkPriceDiscrepancy(item, priceBasis).status === 'discrepancy'
  );

  // Group by supplier
  const supplierStats: Record<
    string,
    { expectedQty: number; receivedQty: number; damagedQty: number; itemsCount: number }
  > = {};

  items.forEach((item) => {
    const s = item.supplier || say('未指定供应商', 'Dodávateľ neuvedený');
    if (!supplierStats[s]) {
      supplierStats[s] = { expectedQty: 0, receivedQty: 0, damagedQty: 0, itemsCount: 0 };
    }
    supplierStats[s].expectedQty += item.expectedQty;
    supplierStats[s].receivedQty += item.receivedQty;
    supplierStats[s].damagedQty += item.damagedQty || 0;
    supplierStats[s].itemsCount += 1;
  });

  return (
    <div className="space-y-6">
      {/* Top Summary Banner */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">{say('进货差异核对与损益审计', 'Prehľad rozdielov pri príjme')}</h2>
            <p className="text-xs text-slate-500 mt-1">
              {say('查看短收、超收、破损和价格差异。', 'Porovnanie očakávaného a skutočného príjmu, poškodenia a cenových rozdielov.')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <ExportDropdown
              onExportPos={onExportPos}
              onExportAudit={onExportAudit}
              label={say('导出汇总表格 (.xlsx)', 'Exportovať súhrn (.xlsx)')}
              align="right"
            />
          </div>
        </div>

        {/* 4 Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-100 text-xs">
          <div className="p-3 bg-slate-50 rounded-lg">
            <span className="text-slate-500 block mb-1">{say('少发/未到款数', 'Nedodané položky')}</span>
            <span className="text-lg font-bold font-mono-numbers text-rose-600">
              {shortageItems.length} {say('款', 'pol.')}
            </span>
            <span className="text-sm text-slate-400 block mt-0.5">
              {say('总计少发', 'Chýbajúce množstvo:')} {shortageItems.reduce((acc, it) => acc + (it.expectedQty - it.receivedQty), 0)} {say('件', 'ks')}
            </span>
          </div>

          <div className="p-3 bg-slate-50 rounded-lg">
            <span className="text-slate-500 block mb-1">{say('超发到货款数', 'Položky prijaté navyše')}</span>
            <span className="text-lg font-bold font-mono-numbers text-purple-600">
              {excessItems.length} {say('款', 'pol.')}
            </span>
            <span className="text-sm text-slate-400 block mt-0.5">
              {say('多送入库', 'Množstvo navyše:')} {excessItems.reduce((acc, it) => acc + (it.receivedQty - it.expectedQty), 0)} {say('件', 'ks')}
            </span>
          </div>

          <div className="p-3 bg-slate-50 rounded-lg">
            <span className="text-slate-500 block mb-1">{say('破损残损品类', 'Poškodené položky')}</span>
            <span className="text-lg font-bold font-mono-numbers text-amber-600">
              {damagedItems.length} {say('款', 'pol.')}
            </span>
            <span className="text-sm text-slate-400 block mt-0.5">
              {say('破损总数', 'Poškodené kusy:')} {metrics.totalDamagedQty} {say('件', 'ks')}
            </span>
          </div>

          <div className="p-3 bg-slate-50 rounded-lg">
            <span className="text-slate-500 block mb-1">{say('价格不符条目', 'Položky s cenovým rozdielom')}</span>
            <span className="text-lg font-bold font-mono-numbers text-indigo-600">
              {priceDiscrepancyItems.length} {say('款', 'pol.')}
            </span>
            <span className="text-sm text-slate-400 block mt-0.5">
              {say('总金额偏差', 'Celkový rozdiel:')} {metrics.amountDifference > 0 ? '+' : ''}{formatEur(metrics.amountDifference)}
            </span>
          </div>
        </div>
      </div>

      {/* Grid of Discrepancies */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Shortage Items */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              <span>{say('少发 / 未送达明细', 'Nedodané položky')} ({shortageItems.length})</span>
            </h3>
            <span className="text-sm text-slate-400">{say('需督促供应商补发或扣减对账', 'Dohodnite s dodávateľom doplnenie alebo dobropis.')}</span>
          </div>

          {shortageItems.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-lg">
              {say('本单商品均已足量到货。', 'Žiadne nedodané položky.')}
            </div>
          ) : (
            <div className="space-y-2">
              {shortageItems.map((item) => {
                const diff = item.expectedQty - item.receivedQty;
                return (
                  <div
                    key={item.id}
                    onClick={() => onNavigateToItem(item.id)}
                    className="p-2.5 rounded-lg border border-slate-100 hover:border-indigo-200 hover:bg-indigo-50/30 cursor-pointer transition-colors flex items-center justify-between text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                      <div className="font-semibold text-slate-900">
                        {lang === 'sk' ? item.name : item.chineseName || item.name}
                      </div>
                      <div className="text-sm text-slate-500 font-mono-numbers">
                        {say('条码', 'Čiarový kód')}: {item.barcode || '-'} · {say('货号', 'Kód')}: {item.itemNo || '-'} · {say('供应商', 'Dodávateľ')}: {item.supplier || '-'}
                      </div>
                      {item.notes && (
                        <div className="text-sm text-slate-400">{say('备注', 'Poznámka')}: {item.notes}</div>
                      )}
                    </div>
                    <div className="text-right shrink-0 ml-3">
                      <span className="text-rose-600 font-bold font-mono-numbers block">
                        {say('少发', 'Chýba')} -{diff} {say('件', 'ks')}
                      </span>
                      <span className="text-sm text-slate-400 font-mono-numbers">
                        {say('实收', 'Prijaté')} {item.receivedQty} / {say('应收', 'Očakávané')} {item.expectedQty}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Price Discrepancies */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              <span>{say('价格异常 / 单价偏离明细', 'Cenové rozdiely')} ({priceDiscrepancyItems.length})</span>
            </h3>
            <span className="text-sm text-slate-400">{say('发票实开单价与约定单价不符', 'Fakturovaná a dohodnutá jednotková cena sa líšia.')}</span>
          </div>

          {priceDiscrepancyItems.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-lg">
              {say('核对后的单价都与所选对比价相同。', 'Všetky fakturované ceny sa zhodujú so základom porovnania.')}
            </div>
          ) : (
            <div className="space-y-2">
              {priceDiscrepancyItems.map((item) => {
                const check = checkPriceDiscrepancy(item, priceBasis);
                const subtotalDiff = (check.diff * item.receivedQty).toFixed(2);
                return (
                  <div
                    key={item.id}
                    onClick={() => onNavigateToItem(item.id)}
                    className="p-2.5 rounded-lg border border-slate-100 hover:border-indigo-200 hover:bg-indigo-50/30 cursor-pointer transition-colors flex items-center justify-between text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                      <div className="font-semibold text-slate-900">
                        {lang === 'sk' ? item.name : item.chineseName || item.name}
                      </div>
                      <div className="text-sm text-slate-500 font-mono-numbers">
                        {say('基准单价', 'Dohodnutá cena')}: {formatEur(check.benchmarkPrice)} → {say('核对单价', 'Fakturovaná cena')}: {formatEur(item.actualBilledPrice)}
                      </div>
                      {item.notes && (
                        <div className="text-sm text-slate-400">{say('备注', 'Poznámka')}: {item.notes}</div>
                      )}
                    </div>
                    <div className="text-right shrink-0 ml-3">
                      <span className={`font-bold font-mono-numbers block ${check.diff > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {check.diff > 0 ? '+' : ''}{formatEur(check.diff)} / {say('件', 'ks')}
                      </span>
                      <span className="text-sm text-slate-500 font-mono-numbers">
                        {say('总差额', 'Celkový rozdiel')}: {Number(subtotalDiff) > 0 ? '+' : ''}{formatEur(Number(subtotalDiff))}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Supplier Quality & Fulfillment Table */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
        <h3 className="text-xs font-bold text-slate-900 mb-3">
          {say('按供应商到货履行率统计', 'Plnenie dodávok podľa dodávateľa')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-3">{say('供应商名称', 'Dodávateľ')}</th>
                <th className="py-2 px-3 text-center">{say('品类数', 'Položky')}</th>
                <th className="py-2 px-3 text-right">{say('应送总件数', 'Očakávané ks')}</th>
                <th className="py-2 px-3 text-right">{say('实收数量', 'Prijaté ks')}</th>
                <th className="py-2 px-3 text-center">{say('破损件数', 'Poškodené ks')}</th>
                <th className="py-2 px-3 text-center">{say('履行达成率', 'Plnenie')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {Object.entries(supplierStats).map(([supplier, stat]) => {
                const rate = stat.expectedQty > 0 ? Math.round((stat.receivedQty / stat.expectedQty) * 100) : 0;
                return (
                  <tr key={supplier} className="hover:bg-slate-50/50">
                    <td className="py-2 px-3 font-semibold text-slate-900 [overflow-wrap:anywhere]">{supplier}</td>
                    <td className="py-2 px-3 text-center font-mono-numbers">{stat.itemsCount} {say('款', 'pol.')}</td>
                    <td className="py-2 px-3 text-right font-mono-numbers text-slate-600">{stat.expectedQty}</td>
                    <td className="py-2 px-3 text-right font-mono-numbers font-medium text-slate-900">{stat.receivedQty}</td>
                    <td className="py-2 px-3 text-center font-mono-numbers text-rose-600">{stat.damagedQty}</td>
                    <td className="py-2 px-3 text-center font-mono-numbers">
                      <span className={rate >= 100 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {rate}%
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
