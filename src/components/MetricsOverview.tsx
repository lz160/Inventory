import { useIms } from '../context/ImsContext';
import React from 'react';
import { OrderMetrics } from '../utils/reconciliation';

type ReceivingFilter = 'all' | 'discrepancy' | 'pending' | 'partial' | 'matched';

export function MetricsOverview({ metrics }: { metrics: OrderMetrics }) {
  const { lang } = useIms();
  const say = (zh: string, sk: string) => lang === 'zh' ? zh : sk;

  return (
    <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-4">
      {/* KPI 1: 总体核对进度与种类 */}
      <div className="bg-white p-3 sm:p-4 rounded-xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">{say('货单核对进度', 'Priebeh kontroly dokladu')}</span>
          <span className="text-xs font-mono-numbers font-semibold text-indigo-600">
            {metrics.progressPercent}%
          </span>
        </div>

        <div className="my-2.5">
          <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
            <div
              className="bg-indigo-600 h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.min(100, metrics.progressPercent)}%` }}
            />
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>
            {say('足量到货', 'Úplné')} <strong className="font-mono-numbers text-slate-900">{metrics.matchedItems}</strong> / {metrics.totalItems} {say('种', 'pol.')}
          </span>
          <span className="text-slate-400">·</span>
          <span>
            {say('未到', 'Nedodané')} <strong className="font-mono-numbers text-slate-900">{metrics.pendingItems}</strong> {say('种', 'pol.')}
          </span>
        </div>
      </div>

      {/* KPI 2: 到货件数与差异核对 */}
      <div className="bg-white p-3 sm:p-4 rounded-xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">{say('数量核对 (件数)', 'Kontrola množstva')}</span>
          <span className="text-xs text-slate-400">{say('实收 / 应收', 'Prijaté / očakávané')}</span>
        </div>

        <div className="my-1 flex items-baseline gap-2">
          <span className="text-2xl font-bold font-mono-numbers text-slate-900">
            {metrics.totalReceivedQty}
          </span>
          <span className="text-sm font-mono-numbers text-slate-400">
            / {metrics.totalExpectedQty} {say('件', 'ks')}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100">
          <span className={metrics.qtyDifference === 0 ? 'text-slate-500' : metrics.qtyDifference > 0 ? 'text-amber-600 font-medium' : 'text-rose-600 font-medium'}>
            {say('差异', 'Rozdiel')}: <span className="font-mono-numbers">{metrics.qtyDifference > 0 ? `+${metrics.qtyDifference}` : metrics.qtyDifference}</span> {say('件', 'ks')}
          </span>
          {metrics.totalDamagedQty > 0 && (
            <span className="text-rose-600 font-medium font-mono-numbers">
              {say('残损', 'Poškodené')}: {metrics.totalDamagedQty} {say('件', 'ks')}
            </span>
          )}
        </div>
      </div>

      {/* KPI 3: 异常与关注重点 */}
      <div className="bg-white p-3 sm:p-4 rounded-xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">{say('异常核实提示', 'Rozdiely pri kontrole')}</span>
          <span className="text-xs text-slate-400">
            {metrics.priceDiscrepancyCount + (metrics.qtyDifference !== 0 ? 1 : 0)} {say('项提示', 'upoz.')}
          </span>
        </div>

        <div className="my-1.5 flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className={`w-2.5 h-2.5 rounded-full ${metrics.priceDiscrepancyCount > 0 ? 'bg-amber-500' : 'bg-emerald-500'}`} />
            <span className="text-xs text-slate-700">
              {say('价格异常', 'Rozdielna cena')}: <strong className="font-mono-numbers text-slate-900">{metrics.priceDiscrepancyCount}</strong> {say('款', 'pol.')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className={`w-2.5 h-2.5 rounded-full ${metrics.excessItems > 0 ? 'bg-amber-500' : 'bg-slate-300'}`} />
            <span className="text-xs text-slate-700">
              {say('超收', 'Prijaté navyše')}: <strong className="font-mono-numbers text-slate-900">{metrics.excessItems}</strong> {say('款', 'pol.')}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100 text-slate-500">
          <span>
            {say('部分到货', 'Čiastočne prijaté')}: <strong className="font-mono-numbers text-slate-800">{metrics.partialItems}</strong> {say('款', 'pol.')}
          </span>
          <span>
            {say('破损品类', 'Poškodené položky')}: <strong className="font-mono-numbers text-slate-800">{metrics.totalDamagedQty > 0 ? say('有', 'Áno') : say('无', 'Nie')}</strong>
          </span>
        </div>
      </div>
    </div>

  );
}

export function ReceivingFilters({ metrics, activeFilter, onChangeFilter, categoryControl }: {
  metrics: OrderMetrics;
  activeFilter: ReceivingFilter;
  onChangeFilter: (filter: ReceivingFilter) => void;
  categoryControl: React.ReactNode;
}) {
  const { lang } = useIms();
  const say = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const filters = [
    { code: 'all', label: say('全部状态', 'Všetky stavy'), count: metrics.totalItems, color: 'text-slate-900' },
    { code: 'discrepancy', label: say('异常与差异', 'Rozdiely'), count: metrics.partialItems + metrics.pendingItems + metrics.excessItems + metrics.priceDiscrepancyCount, color: 'text-rose-700' },
    { code: 'pending', label: say('待核对', 'Na kontrolu'), count: metrics.pendingItems, color: 'text-amber-700' },
    { code: 'partial', label: say('部分到货', 'Čiastočne prijaté'), count: metrics.partialItems, color: 'text-indigo-700' },
    { code: 'matched', label: say('足量到货', 'Úplné'), count: metrics.matchedItems, color: 'text-emerald-700' },
  ] as const;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-200 bg-white p-2.5 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1" role="group"
        aria-label={say('核对状态', 'Stav kontroly')}>
        {filters.map(filter => (
          <button key={filter.code} type="button" aria-pressed={activeFilter === filter.code}
            onClick={() => onChangeFilter(filter.code)}
            className={`min-h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium pointer-coarse:min-h-11 ${activeFilter === filter.code
              ? `bg-white shadow-xs ${filter.color}` : 'text-slate-700 hover:bg-white'}`}>
            {filter.label} ({filter.count})
          </button>
        ))}
      </div>
      {categoryControl}
    </div>
  );
}
