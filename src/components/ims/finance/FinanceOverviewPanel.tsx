import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useIms } from '../../../context/ImsContext';
import type { FinanceOverview } from '../../../modules/finance/overview';
import type { ExpenseRecord, FinanceSummaryResponse, IncomeRecord } from '../../../modules/finance/types';
import { formatEur } from '../../../utils/imsApi';

type Action = FinanceOverview['closeActions'][number]['status'];
type Filter = 'income' | 'expense' | 'payable' | Action | FinanceOverview['payableBuckets'][number]['group'];
type Detail = IncomeRecord | ExpenseRecord;

const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';
const cell = 'border-b border-slate-100 px-2.5 py-2 text-right tabular-nums whitespace-nowrap';
const button = 'rounded-md px-2 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-50';
const clickable = 'flex min-h-11 w-full items-center justify-between gap-2 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-indigo-600';
const title = 'text-sm font-bold text-slate-900';

function OverviewTable({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) {
  return <div className="overflow-auto">
    <table className="w-full text-xs sm:text-sm">
      <thead className="bg-slate-50"><tr>{headers.map((header, index) =>
        <th key={header} scope="col" className={cell + (index === 0 ? ' text-left' : '')}>{header}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>
        {row.map((value, col) => col === 0
          ? <th scope="row" key={col} className={cell + ' text-left font-semibold'}>{value}</th>
          : <td key={col} className={cell}>{value}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function FinanceOverviewPanel({ summary, scope, onOpenClosing, onOpenIncome }: {
  summary: FinanceSummaryResponse & { overview: FinanceOverview };
  scope: 'all' | 'current';
  onOpenClosing: (date: string) => void;
  onOpenIncome: (date: string) => void;
}) {
  const { lang, apiCall, currentStore } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const { overview, kpis } = summary;
  const [detail, setDetail] = useState<Filter | null>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (detail) detailTitle.current?.focus(); }, [detail]);
  const [rows, setRows] = useState<Detail[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const categories = {
    overdue: tr('已逾期', 'Po splatnosti'), dueSoon: tr('7 天内到期', 'Splatné do 7 dní'),
    later: tr('稍后到期', 'Neskoršia splatnosť'), noDate: tr('未填到期日', 'Bez dátumu splatnosti'),
  };
  const labels = {
    income: tr('收入明细', 'Podrobnosti o príjmoch'), expense: tr('支出明细', 'Podrobnosti o výdavkoch'),
    payable: tr('当前待付款', 'Neuhradené záväzky'), missing: tr('收入未登记', 'Chýba príjem'),
    pending: tr('日结待确认', 'Uzávierka na potvrdenie'), changed: tr('日结待复核', 'Uzávierka na kontrolu'),
    ...categories,
  };
  const names = new Map(overview.stores.map(row => [row.id, row.storeName]));
  const name = (id: number) => names.get(id) ?? String(id);
  const isClosing = detail === 'missing' || detail === 'pending' || detail === 'changed';
  const drillKind = detail === 'income' || detail === 'expense' ? detail : null;
  const payables = overview.awaitingPayment.filter(row => detail === 'payable' || row.group === detail);

  useEffect(() => {
    if (!drillKind) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ from: summary.from, to: summary.to, storeScope: scope, kind: drillKind });
    setRows(undefined);
    setError('');
    void apiCall<{ rows: Detail[] }>('/api/finance/summary/detail?' + params, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setRows(result.rows); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [apiCall, drillKind, summary.from, summary.to, scope, retry]);

  function open(filter: Filter) {
    if (filter !== detail) { setRows(undefined); setError(''); }
    setDetail(filter === detail ? null : filter);
  }
  const comparison = overview.comparison;
  const change = (current: number, previous: number) => {
    if (!comparison.hasData) return tr('对比期无记录', 'Bez údajov v porovnávacom období');
    const diff = Math.round((current - previous) * 100) / 100;
    return tr('较对比期', 'Oproti porovnaniu') + ' ' + (diff > 0 ? '+' : '') + formatEur(diff);
  };
  const stats = [
    { key: 'income', label: tr('登记收入', 'Evidované príjmy'), value: kpis.totalIncome,
      extra: tr('现金＋刷卡', 'Hotovosť + karta'), comparison: change(kpis.totalIncome, comparison.income) },
    { key: 'expense', label: tr('含税支出', 'Výdavky s DPH'), value: kpis.totalExpense,
      extra: tr('按单据日期', 'Podľa dátumu dokladu'), comparison: change(kpis.totalExpense, comparison.expense) },
    { key: 'net', label: tr('收支差额', 'Rozdiel príjmov a výdavkov'), value: kpis.netBalance,
      extra: tr('登记收入减含税支出', 'Evidované príjmy mínus výdavky s DPH'), comparison: change(kpis.netBalance, comparison.balance) },
    { key: 'payable', label: labels.payable, value: overview.payableTotal,
      extra: tr('含以前期间', 'Vrátane starších období'), comparison: tr('截至', 'K dátumu') + ' ' + overview.asOf },
  ] as const;

  const dayRows = isClosing ? overview.closeActions.filter(row => row.status === detail) : [];
  return <>
    <p className="text-xs text-slate-600">{tr('对比期间', 'Porovnávacie obdobie')} · {comparison.from} – {comparison.to}</p>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {stats.map(({ key, label, value, extra, comparison: note }) => (
        <article className={card} key={key}>
          {key === 'net' ? <h3 className="text-xs font-semibold text-slate-700">{label}</h3>
            : <button type="button" className="flex items-center gap-1 text-left text-xs font-semibold text-indigo-800"
                aria-expanded={detail === key} onClick={() => open(key)}>{label}<ArrowUpRight className="size-3 shrink-0" aria-hidden="true" /></button>}
          <p data-testid={`summary-kpi-${key}`} className={`mt-1 break-words text-base font-bold tabular-nums sm:text-xl ${key === 'net' && value < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{formatEur(value)}</p>
          <p className="mt-1 text-xs text-slate-600">{extra}</p>
          <p className="mt-1 text-xs text-slate-600">{note}</p>
        </article>
      ))}
    </div>

    <section className={card + ' grid grid-cols-2 gap-3 text-xs sm:grid-cols-4'} aria-label={tr('收入构成与税额', 'Zloženie príjmov a DPH')}>
      {([
        [tr('现金收入', 'Hotovosť'), kpis.cashIncome], [tr('刷卡收入', 'Karta'), kpis.cardIncome],
        [tr('对公收入（单独统计）', 'Príjem na účet (samostatne)'), kpis.publicRevenue],
        [tr('增值税差额', 'Rozdiel DPH'), kpis.netVatPayable],
      ] as const).map(([label, money]) => <div key={label}>
        <p className="text-slate-600">{label}</p><p className="mt-1 font-semibold tabular-nums text-slate-900">{formatEur(money)}</p>
      </div>)}
    </section>

    <section className={card}>
      <h3 className={title}>{tr('待处理事项', 'Na spracovanie')}</h3>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {(['missing', 'pending', 'changed', 'overdue'] as const).map(key => (
          <button key={key} type="button" onClick={() => open(key)} aria-expanded={detail === key}
            className={clickable + ' border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-800 aria-expanded:border-indigo-500 aria-expanded:bg-indigo-50'}>
            <span>{labels[key]}</span>
            <strong className="tabular-nums">{key === 'overdue' ? overview.payableBuckets.find(bucket => bucket.group === 'overdue')?.count ?? 0 : overview.closeActions.filter(row => row.status === key).length}</strong>
          </button>
        ))}
      </div>
    </section>

    {detail && <section className={card + ' space-y-3'} aria-live="polite">
      <div className="flex justify-between gap-2"><h3 ref={detailTitle} tabIndex={-1} className={title}>{labels[detail]}</h3>
        <button type="button" className={button} onClick={() => setDetail(null)}>{tr('关闭', 'Zavrieť')}</button></div>
      {isClosing ? (
        dayRows.length ? <OverviewTable headers={[tr('门店', 'Predajňa'), tr('日期', 'Dátum'), tr('操作', 'Úkon')]}
          rows={dayRows.map(row => [name(row.storeId), row.date, row.storeId === currentStore?.id
            ? <button type="button" className={button} onClick={() => detail === 'missing' ? onOpenIncome(row.date) : onOpenClosing(row.date)}>
                {detail === 'missing' ? tr('登记收入', 'Evidovať príjem') : tr('查看日结', 'Otvoriť uzávierku')}
              </button> : tr('请先切换到该门店', 'Najprv prepnite predajňu')])} />
          : <p className="text-xs text-slate-600">{tr('没有待处理日期', 'Žiadne dni na spracovanie')}</p>
      ) : drillKind ? (
        error ? <p role="alert" className="text-sm text-rose-800">{error} <button type="button" onClick={() => setRetry(value => value + 1)} className={button}>{tr('重试', 'Skúsiť znova')}</button></p>
          : !rows ? <p className="text-xs">{tr('正在加载…', 'Načítava sa…')}</p>
          : !rows.length ? <p className="text-xs">{tr('所选期间无记录', 'Zvolené obdobie nemá záznamy')}</p>
          : drillKind === 'income'
            ? <OverviewTable headers={[tr('门店', 'Predajňa'), tr('日期', 'Dátum'), tr('现金', 'Hotovosť'), tr('刷卡', 'Karta'), tr('对公收入', 'Príjem na účet'), tr('记录编号', 'ID záznamu')]}
              rows={rows.filter(row => 'txn_date' in row).map(row => [name(row.store_id), row.txn_date, formatEur(row.cash_amount), formatEur(row.card_amount), formatEur(row.public_revenue), row.id])} />
            : <OverviewTable headers={[tr('门店', 'Predajňa'), tr('单据日期', 'Dátum dokladu'), tr('供应商 / 类别', 'Dodávateľ / typ'), tr('单号', 'Číslo dokladu'), tr('含税金额', 'Suma s DPH')]}
              rows={rows.filter(row => 'invoice_date' in row).map(row => [name(row.store_id), row.invoice_date, row.invoice_company_name || row.expense_type_name || '—', row.invoice_no || row.id, formatEur(row.total_amount)])} />
      ) : (
        payables.length ? <OverviewTable headers={[tr('门店', 'Predajňa'), tr('供应商 / 类别', 'Dodávateľ / typ'), tr('单号', 'Číslo dokladu'),
          tr('到期日', 'Splatnosť'), tr('状态', 'Stav'), tr('待付金额', 'Suma')]}
          rows={payables.map(row => [name(row.store_id), row.invoice_company_name || row.expense_type_name || '—',
            row.invoice_no || row.id, row.due_date || '—', categories[row.group], formatEur(row.total_amount)])} />
          : <p className="text-xs text-slate-600">{tr('暂无待付款项', 'Žiadne neuhradené položky')}</p>
      )}
    </section>}

    {scope === 'all' && <section className={card + ' space-y-2'}>
      <h3 className={title}>{tr('分店对比', 'Porovnanie predajní')}</h3>
      <OverviewTable headers={[tr('门店 / 公司', 'Predajňa / spoločnosť'), tr('登记收入', 'Evidované príjmy'), tr('对公收入', 'Príjem na účet'),
        tr('含税支出', 'Výdavky s DPH'), tr('收支差额', 'Rozdiel'), tr('当前待付款', 'Neuhradené záväzky'), tr('日结待处理', 'Dni na uzavretie')]}
        rows={[...overview.stores.map(row => [
          row.storeName + (/namestovo|námestovo/i.test(row.storeName) ? ' · Yezi s.r.o.' : /doln[yý]\s*kub[ií]n/i.test(row.storeName) ? ' · Z trading, s.r.o.' : ''),
          formatEur(row.income), formatEur(row.publicIncome), formatEur(row.expense), formatEur(row.balance), formatEur(row.payable), row.openDays,
        ]), [
          tr('合计', 'Spolu'), formatEur(kpis.totalIncome), formatEur(kpis.publicRevenue), formatEur(kpis.totalExpense),
          formatEur(kpis.netBalance), formatEur(overview.payableTotal), overview.closeActions.length,
        ]]} />
    </section>}

    <section className={card}>
      <h3 className={title}>{tr('付款到期分布', 'Splatnosť záväzkov')}</h3>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {overview.payableBuckets.map(bucket => <button key={bucket.group} type="button"
          className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-left text-xs hover:border-indigo-400"
          aria-expanded={detail === bucket.group} onClick={() => open(bucket.group)}>
          <span>{categories[bucket.group]} · {bucket.count}</span>
          <strong className="mt-1 block tabular-nums">{formatEur(bucket.total)}</strong>
        </button>)}
      </div>
    </section>
  </>;
}
