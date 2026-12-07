import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  RotateCcw,
  Loader2,
} from 'lucide-react';
import { FinanceOverviewPanel } from './FinanceOverviewPanel';
import type { FinanceOverview } from '../../../modules/finance/overview';
import { formatDisplayDate } from '../formatDisplay';
import { useIms } from '../../../context/ImsContext';
import { downloadImsXlsx, formatEur } from '../../../utils/imsApi';
import { getBratislavaTodayIso, getFinanceDatePresetRange } from '../../../modules/finance/calculations';
import type { FinanceSummaryResponse, TaxPaymentRecord } from '../../../modules/finance/types';

function getTodayIso(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getDefaultFromIso() {
  return getFinanceDatePresetRange('month').from;
}

interface FinanceSummaryViewProps {
  onOpenIncome: (date: string) => void;
  onOpenClosing: (date: string) => void;
}

function LegacyTaxPayments() {
  const { lang, t, apiCall } = useIms();
  const zh = lang === 'zh';
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<TaxPaymentRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setRows(null);
    setFailed(false);
    apiCall<{ rows: TaxPaymentRecord[] }>('/api/finance/tax-payments/legacy', { signal: request.signal })
      .then((data) => {
        if (!request.signal.aborted) setRows(data.rows);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [apiCall, attempt, open]);

  return (
    <details
      className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
      onToggle={(event) => {
        const expanded = event.currentTarget.open;
        setOpen(expanded);
        if (!expanded) setRows(null);
      }}
    >
      <summary className="cursor-pointer text-sm font-bold text-slate-900">
        {zh ? '未归属门店的历史税款（只读）' : 'Historické dane bez priradenej predajne (iba na čítanie)'}
      </summary>
      {open && (
        <div className="mt-3 space-y-3 text-xs">
          <p className="text-slate-500">
            {zh ? '这些记录未计入门店汇总。' : 'Tieto záznamy sa nezapočítavajú do súhrnov predajní.'}
          </p>
          {failed ? (
            <div role="alert" className="flex items-center gap-3 text-rose-700">
              {zh ? '无法读取历史税款' : 'Historické dane sa nepodarilo načítať'}
              <button type="button" className="font-semibold underline" onClick={() => setAttempt((value) => value + 1)}>
                {t('retry')}
              </button>
            </div>
          ) : rows === null ? (
            <p role="status" className="text-slate-500">{t('loading')}</p>
          ) : rows.length === 0 ? (
            <p className="text-slate-500">{t('noData')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="p-2">{zh ? '所属月份' : 'Obdobie'}</th>
                    <th className="p-2">{zh ? '税种' : 'Druh dane'}</th>
                    <th className="p-2">{zh ? '缴款日期' : 'Dátum úhrady'}</th>
                    <th className="p-2 text-right">{zh ? '金额' : 'Suma'}</th>
                    <th className="p-2">{zh ? '备注' : 'Poznámka'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap p-2">{formatDisplayDate(row.period_month, lang)}</td>
                      <td className="p-2">{row.tax_type || '—'}</td>
                      <td className="whitespace-nowrap p-2">{formatDisplayDate(row.payment_date || '—', lang)}</td>
                      <td className="whitespace-nowrap p-2 text-right">{formatEur(row.amount)}</td>
                      <td className="p-2">{row.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </details>
  );
}

export const FinanceSummaryView: React.FC<FinanceSummaryViewProps> = ({ onOpenIncome, onOpenClosing }) => {
  const { lang, apiCall, showToast, availableStores, currentStore, user } = useIms();
  const zh = lang === 'zh';

  const [from, setFrom] = useState(getDefaultFromIso);
  const [to, setTo] = useState(getTodayIso);
  const [granularity, setGranularity] = useState<'day' | 'month'>('day');
  const [storeScope, setStoreScope] = useState<'current' | 'all'>('current');

  const todayIso = getBratislavaTodayIso();
  const monthRange = getFinanceDatePresetRange('month');
  const yearRange = getFinanceDatePresetRange('year');
  const isThisMonth = from === monthRange.from && to === monthRange.to;
  const [year, month] = todayIso.split('-').map(Number);
  const previousMonth = {
    from: new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10),
    to: new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10),
  };
  const isPreviousMonth = from === previousMonth.from && to === previousMonth.to;
  const isThisYear = from === yearRange.from && to === yearRange.to;

  const [summary, setSummary] = useState<(FinanceSummaryResponse & { overview: FinanceOverview }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);

  const loadSummary = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setSummary(null);
    setLoadError('');
    try {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      p.set('granularity', granularity);
      p.set('storeScope', storeScope);
      const res = await apiCall<FinanceSummaryResponse & { overview: FinanceOverview }>(`/api/finance/summary?${p.toString()}`, { signal });
      if (!signal.aborted) setSummary(res);
    } catch (err: any) {
      if (!signal.aborted) setLoadError(err?.message || (zh ? '收支总览加载失败' : 'Nepodarilo sa načítať súhrn'));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [from, to, granularity, storeScope, apiCall, zh]);

  useEffect(() => {
    const request = new AbortController();
    void loadSummary(request.signal);
    return () => request.abort();
  }, [loadSummary, reload]);

  const handleExport = async () => {
    try {
      const p = new URLSearchParams({ from, to, storeScope });
      await downloadImsXlsx(
        `/api/finance/export?${p.toString()}`,
        `finance_summary_${from}_${to}.xlsx`
      );
      showToast(zh ? '收支报表 XLSX 导出成功' : 'Export XLSX hotový', 'success');
    } catch (err: any) {
      showToast(err?.message || (zh ? '导出失败' : 'Export zlyhal'), 'error');
    }
  };

  // Chart Geometry
  const ts = summary?.timeseries || [];
  const chartW = 740;
  const chartH = 220;
  const padL = 52;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const maxVal = Math.max(100, ...ts.map((r) => Math.max(r.incomeTotal, r.expenseTotal)));

  return (
    <div data-testid="finance-summary-view" className="space-y-4">
      {/* Filter Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs">
            <span className="text-slate-500 whitespace-nowrap">{zh ? '从' : 'Od'}</span>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono-numbers bg-white text-slate-900"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-xs">
            <span className="text-slate-500 whitespace-nowrap">{zh ? '至' : 'Do'}</span>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono-numbers bg-white text-slate-900"
            />
          </label>

          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 border border-slate-200">
            <button
              type="button"
              data-testid="summary-preset-month"
              onClick={() => {
                const r = getFinanceDatePresetRange('month');
                setFrom(r.from);
                setTo(r.to);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap ${
                isThisMonth ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {zh ? '本月' : 'Tento mesiac'}
            </button>
            <button type="button" aria-pressed={isPreviousMonth}
              onClick={() => { setFrom(previousMonth.from); setTo(previousMonth.to); }}
              className="rounded-md px-2.5 py-1 text-xs font-semibold text-slate-600 aria-pressed:bg-white aria-pressed:text-indigo-700">
              {zh ? '上月' : 'Minulý mesiac'}
            </button>
            <button
              type="button"
              data-testid="summary-preset-year"
              onClick={() => {
                const r = getFinanceDatePresetRange('year');
                setFrom(r.from);
                setTo(r.to);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap ${
                isThisYear && todayIso ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {zh ? '本年' : 'Tento rok'}
            </button>
          </div>

          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 border border-slate-200">
            <button
              type="button"
              onClick={() => setGranularity('day')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold ${
                granularity === 'day' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600'
              }`}
            >
              {zh ? '按日' : 'Deň'}
            </button>
            <button
              type="button"
              onClick={() => setGranularity('month')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold ${
                granularity === 'month' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600'
              }`}
            >
              {zh ? '按月' : 'Mesiac'}
            </button>
          </div>

          {availableStores.length > 1 && (
            <select
              aria-label={zh ? '门店汇总范围' : 'Predajne zahrnuté do súhrnu'}
              value={storeScope}
              onChange={(e) => setStoreScope(e.target.value === 'all' ? 'all' : 'current')}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-800"
            >
              <option value="current">
                {zh ? `当前门店 (${currentStore?.storeName || ''})` : `Aktuálna predajňa`}
              </option>
              <option value="all">
                {zh ? `全部授权门店 (${availableStores.length}家)` : `Všetky povolené predajne`}
              </option>
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              setFrom(getDefaultFromIso());
              setTo(getTodayIso());
              setGranularity('day');
              setStoreScope('current');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{zh ? '重置' : 'Reset'}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleExport}
          disabled={loading || !summary}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{zh ? '导出收支报表 (.xlsx)' : 'Export XLSX'}</span>
        </button>
      </div>

      {loadError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
        {loadError} <button type="button" className="ml-2 font-semibold underline" onClick={() => setReload(value => value + 1)}>
          {zh ? '重试' : 'Skúsiť znova'}
        </button>
      </p>}
      {loading && !summary ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          <span>{zh ? '正在汇总财务数据...' : 'Počíta sa finančný súhrn...'}</span>
        </div>
      ) : summary ? (
        <>
          <FinanceOverviewPanel key={`${summary.from}:${summary.to}:${storeScope}`} summary={summary} scope={storeScope}
            onOpenClosing={onOpenClosing} onOpenIncome={onOpenIncome} />

          {/* Income vs Expense SVG Bar Chart */}
          <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                {zh ? '收支对比趋势图' : 'Trend príjmov a výdavkov'}
              </h3>
              <div className="flex items-center gap-4 text-sm text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                  <span>{zh ? '收入' : 'Príjmy'}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-rose-500 inline-block" />
                  <span>{zh ? '支出' : 'Výdavky'}</span>
                </span>
              </div>
            </div>

            {ts.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                {zh ? '所选日期内没有收支记录' : 'Žiadne údaje pre graf'}
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className={`w-full h-48 sm:h-56 ${ts.length > 14 ? 'min-w-[560px]' : ''}`}
                  role="img"
                  aria-label={zh ? '收支对比柱状图' : 'Stĺpcový graf príjmov a výdavkov'}
                >
                  {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = padT + plotH - ratio * plotH;
                    const val = Math.round(maxVal * ratio);
                    return (
                      <g key={ratio}>
                        <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                        <text
                          x={padL - 6}
                          y={y + 3}
                          textAnchor="end"
                          className="fill-slate-400 text-sm font-mono-numbers"
                        >
                          {zh ? `€${val}` : val.toLocaleString('sk-SK', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })}
                        </text>
                      </g>
                    );
                  })}

                  {ts.map((row, idx) => {
                    const groupW = plotW / ts.length;
                    const barW = Math.min(18, Math.max(6, groupW * 0.28));
                    const cx = padL + idx * groupW + groupW / 2;
                    const incH = (row.incomeTotal / maxVal) * plotH;
                    const expH = (row.expenseTotal / maxVal) * plotH;
                    const labelStep = Math.max(1, Math.ceil(ts.length / 8));
                    return (
                      <g key={row.period}>
                        <rect
                          x={cx - barW - 1.5}
                          y={padT + plotH - incH}
                          width={barW}
                          height={Math.max(1, incH)}
                          rx="2"
                          fill="#059669"
                        >
                          <title>{`${formatDisplayDate(row.period, lang)} · ${zh ? '收入' : 'Príjmy'}: ${formatEur(row.incomeTotal)}`}</title>
                        </rect>
                        <rect
                          x={cx + 1.5}
                          y={padT + plotH - expH}
                          width={barW}
                          height={Math.max(1, expH)}
                          rx="2"
                          fill="#f43f5e"
                        >
                          <title>{`${formatDisplayDate(row.period, lang)} · ${zh ? '支出' : 'Výdavky'}: ${formatEur(row.expenseTotal)}`}</title>
                        </rect>
                        {(idx % labelStep === 0 || idx === ts.length - 1) && (
                          <text
                            x={cx}
                            y={chartH - 10}
                            textAnchor="middle"
                            className="fill-slate-500 text-sm font-mono-numbers"
                          >
                            {zh && row.period.length > 7 ? row.period.slice(5) : formatDisplayDate(row.period, lang)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </section>

          {/* Two-Column Breakdown: Expense By Type & Operational/Unpaid Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Expense By Type */}
            <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                {zh ? '支出分类构成' : 'Štruktúra výdavkov podľa typu'}
              </h3>
              {summary.expenseByType.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">{zh ? '暂无支出明细' : 'Žiadne výdavky'}</div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {summary.expenseByType.map((item) => (
                    <div key={String(item.expense_type_id ?? 'none')} className="py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800">
                          {item.name} <span className="text-slate-400 font-normal">({item.count})</span>
                        </span>
                        <span className="font-mono-numbers font-bold text-slate-900">
                          {formatEur(item.totalAmount)}{' '}
                          <span className="text-slate-400 font-normal">({item.sharePct}%)</span>
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 rounded-full"
                          style={{ width: `${Math.min(100, Math.max(2, item.sharePct))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Operational HR / Tax / Insurance + Unpaid Payables */}
            <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900">
                {zh ? '人事 · 社保 · 税款与应付账款摘要' : 'Mzdy, poistenie, dane a záväzky'}
              </h3>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-slate-500">{zh ? '工资总额' : 'Mzdy spolu'}</div>
                  <div className="mt-1 text-sm font-bold text-slate-900 font-mono-numbers">
                    {formatEur(summary.kpis.payrollTotal)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-slate-500">{zh ? '保险缴费总额' : 'Poistenie spolu'}</div>
                  <div className="mt-1 text-sm font-bold text-slate-900 font-mono-numbers">
                    {formatEur(summary.kpis.insuranceTotal)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-slate-500">{zh ? '实缴税额' : 'Zaplatené dane'}</div>
                  <div className="mt-1 text-sm font-bold text-slate-900 font-mono-numbers">
                    {formatEur(summary.kpis.taxPaymentsTotal)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-slate-500">{zh ? '员工请假次数' : 'Záznamy dovoleniek'}</div>
                  <div className="mt-1 text-sm font-bold text-slate-900 font-mono-numbers">
                    {summary.kpis.leaveCount} {zh ? '条' : 'ks'}
                  </div>
                </div>
              </div>

              <div className="grid gap-2 border-t border-slate-100 pt-2 text-xs sm:grid-cols-3">
                <p>{zh ? '收入增值税' : 'DPH na výstupe'} · {formatEur(summary.kpis.outputVat)}</p>
                <p>{zh ? '支出增值税' : 'DPH na vstupe'} · {formatEur(summary.kpis.inputVat)}</p>
                <p>{zh ? '增值税差额' : 'Rozdiel DPH'} · {formatEur(summary.kpis.netVatPayable)}</p>
              </div>
            </section>
          </div>
        </>
      ) : null}
      {currentStore && user?.role === 'director' && user.allStores && (
        <LegacyTaxPayments key={currentStore.id} />
      )}
    </div>
  );
};
