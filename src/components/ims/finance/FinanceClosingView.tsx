import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useIms } from '../../../context/ImsContext';
import type { FinanceClosingData } from '../../../modules/finance/closing';
import { formatEur } from '../../../utils/imsApi';
import { CashCountPanel } from './CashCountPanel';

const endpoint = '/api/finance/closing';
const control = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50';
const action = control + ' border-indigo-700 bg-indigo-700 text-white';
const cell = 'whitespace-nowrap border-b border-r border-slate-200 px-3 py-2 last:border-r-0';
const statusTone: Record<Day['status'], string> = {
  pending: 'bg-amber-50 text-amber-900 ring-amber-200',
  missing: 'bg-rose-50 text-rose-900 ring-rose-200',
  rest: 'bg-slate-100 text-slate-700 ring-slate-200',
  confirmed: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  changed: 'bg-orange-50 text-orange-900 ring-orange-200',
};
const money = (value: number | null) => value === null ? '—' : formatEur(value / 100);
const currentMonth = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' }).format(new Date()).slice(0, 7);
type Day = FinanceClosingData['days'][number];

export function FinanceClosingView({ onIncome, initialDate }: { onIncome: (date: string) => void; initialDate?: string }) {
  const { apiCall, lang } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const [month, setMonth] = useState(() => initialDate?.slice(0, 7) ?? currentMonth());
  const [data, setData] = useState<FinanceClosingData>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<{ day: Day; drawer: string; take: string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const openedDate = useRef(false);

  useEffect(() => {
    const request = new AbortController();
    setError('');
    void apiCall<FinanceClosingData>(`${endpoint}?month=${month}`, { signal: request.signal })
      .then(result => {
        if (request.signal.aborted) return;
        setData(result);
        if (!openedDate.current && initialDate && month === initialDate.slice(0, 7)) {
          openedDate.current = true;
          const day = result.days.find(row => row.date === initialDate && row.date <= result.today);
          if (day) setEdit({ day, drawer: day.drawer === null ? '' : (day.drawer / 100).toFixed(2),
            take: day.take === null ? '' : (day.take / 100).toFixed(2) });
        }
      })
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  }, [apiCall, month, refresh, initialDate]);

  useEffect(() => { if (edit && dialog.current && !dialog.current.open) dialog.current.showModal(); }, [edit]);

  const status = (day: Day['status']) => ({
    pending: tr('待确认', 'Na potvrdenie'), missing: tr('缺少收入记录', 'Chýba príjem'),
    rest: tr('休息日', 'Deň voľna'), confirmed: tr('已确认', 'Potvrdené'),
    changed: tr('数据已更新，待重新确认', 'Zmena údajov · skontrolovať'),
  }[day]);
  const amount = (input: string) => /^\d+(?:[.,]\d{1,2})?$/.test(input.trim())
    ? Math.round(Number(input.trim().replace(',', '.')) * 100) : null;
  const start = (day: Day) => {
    setError('');
    setEdit({ day, drawer: day.drawer === null ? '' : (day.drawer / 100).toFixed(2), take: day.take === null ? '' : (day.take / 100).toFixed(2) });
  };
  async function save(body: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setData(await apiCall<FinanceClosingData>(`${endpoint}/${month}`, { method: 'POST', body: JSON.stringify(body) }));
      setEdit(undefined);
      setNotice(tr('结算记录已保存。', 'Uzávierka uložená.'));
    } catch (error) {
      setError((error as Error).message);
    } finally { setBusy(false); }
  }
  const saveDay = (event: FormEvent) => {
    event.preventDefault();
    if (edit) void save({ date: edit.day.date, revision: edit.day.revision,
      status: edit.day.cash === null ? 'rest' : 'confirmed', drawer: amount(edit.drawer), take: amount(edit.take) });
  };
  const visible = data?.month === month ? data : undefined;
  const incomeColumns = [
    { key: 'cash', label: tr('现金', 'Hotovosť') },
    { key: 'card', label: tr('刷卡', 'Karta') },
    { key: 'publicIncome', label: tr('对公收入', 'Príjem na účet') },
  ] as const;
  const totals = incomeColumns.map(({ key }) => visible?.days.reduce((sum, day) => sum + (day[key] ?? 0), 0) ?? 0);
  const elapsedDays = visible?.days.filter(day => day.date <= visible.today) ?? [];
  const completed = elapsedDays.filter(day => day.status === 'confirmed' || day.status === 'rest').length;
  const incomplete = elapsedDays.length - completed;
  const dateLabels = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'sk-SK', {
    day: 'numeric', month: 'numeric', weekday: 'short', timeZone: 'UTC',
  });
  const monthlyStatus = visible?.monthStatus === 'confirmed'
    ? tr('已确认', 'Potvrdená')
    : visible?.monthStatus === 'changed'
    ? tr('待复核', 'Na kontrolu')
    : tr('待确认', 'Na potvrdenie');

  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <h2 className="app-nav-label font-semibold">{tr('日结与月结', 'Denná a mesačná uzávierka')}</h2>
      <label className="text-sm">{tr('月份', 'Mesiac')} <input className={control} type="month" value={month} disabled={busy}
        onChange={event => { if (event.target.value) { setMonth(event.target.value); setNotice(''); } }} /></label>
    </div>
    {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
    {!edit && error && <p role="alert" className="text-sm text-rose-700">{error} <button type="button" className="underline" onClick={() => setRefresh(x => x + 1)}>{tr('重新读取', 'Načítať znova')}</button></p>}
    {!visible && !error && <p role="status">{tr('正在加载…', 'Načítava sa…')}</p>}
    {visible && <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-slate-900">{tr('月结状态', 'Stav mesačnej uzávierky')}</span>
          <span className={`rounded-full px-2.5 py-0.5 font-semibold ring-1 ring-inset ${visible.monthStatus === 'confirmed'
            ? statusTone.confirmed : visible.monthStatus === 'changed' ? statusTone.changed : statusTone.pending}`}>{monthlyStatus}</span>
          <span className="text-slate-600">{tr(`日结完成 ${completed}/${elapsedDays.length} 天，待处理 ${incomplete} 天`,
            `Uzavreté dni: ${completed}/${elapsedDays.length} · Na spracovanie: ${incomplete}`)}</span>
        </div>
        <button type="button" className={action} disabled={busy || !visible.ready || visible.monthStatus === 'confirmed'}
          onClick={() => void save({ revision: visible.monthRevision })}>{tr('确认月结', 'Potvrdiť mesačnú uzávierku')}</button>
      </div>
      <div className="max-h-[min(60vh,38rem)] overflow-auto rounded-lg border border-slate-200" tabIndex={0}
        role="region" aria-label={tr('每日收入与日结记录', 'Denné príjmy a uzávierky')}>
        <table className="w-full border-separate border-spacing-0 text-right text-sm tabular-nums">
          <thead className="sticky top-0 z-30 bg-slate-100 text-slate-700">
            <tr>
              <th scope="col" className={cell + ' sticky left-0 z-10 bg-slate-100 text-left'}>{tr('日期', 'Dátum')}</th>
              <th scope="col" className={cell + ' text-left'}>{tr('日结状态', 'Stav')}</th>
              {incomeColumns.map(({ key, label }) => <th key={key} scope="col" className={cell}>{label}</th>)}
              <th scope="col" className={cell + ' bg-indigo-50 font-bold text-indigo-900'}>{tr('总金额', 'Spolu')}</th>
              <th scope="col" className={cell + ' text-center'}>{tr('操作', 'Úkon')}</th>
            </tr>
          </thead>
          <tbody>{visible.days.map(day => {
            const future = day.date > visible.today;
            const total = day.cash === null && day.card === null ? null : (day.cash ?? 0) + (day.card ?? 0);
            return <tr key={day.date} className="group bg-white even:bg-slate-50/60 hover:bg-indigo-50/40">
              <th scope="row" className={cell + ' sticky left-0 z-10 bg-white text-left font-semibold text-slate-800 group-even:bg-slate-50'}>
                <time dateTime={day.date}>{dateLabels.format(new Date(day.date + 'T00:00:00Z'))}</time>
              </th>
              <td className={cell + ' text-left'}>
                {future ? <span className="text-slate-500">—</span> : <span className={`rounded-full px-2.5 py-0.5 font-semibold ring-1 ring-inset ${statusTone[day.status]}`}>
                  {status(day.status)}
                </span>}
              </td>
              {incomeColumns.map(({ key }) => <td key={key} className={cell + (day[key] === null ? ' text-slate-500' : ' text-slate-700')}>{money(day[key])}</td>)}
              <td className={cell + ' bg-indigo-50/70 font-bold ' + (total === null ? 'text-slate-500' : 'text-indigo-900')}>{money(total)}</td>
              <td className={cell + ' text-center'}>{!future && <button type="button"
                className="rounded-md border border-indigo-100 bg-white px-2 py-1 font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                disabled={busy} onClick={() => start(day)}>{tr('查看日结', 'Otvoriť deň')}</button>}</td>
            </tr>;
          })}</tbody>
          <tfoot className="sticky bottom-0 z-20 bg-slate-100 font-bold text-slate-900">
            <tr>
              <th scope="row" className={cell + ' sticky left-0 z-10 border-t border-slate-300 bg-slate-100 text-left'}>{tr('当月合计', 'Mesačný súčet')}</th>
              <td className={cell + ' border-t border-slate-300'} />
              {totals.map((value, i) => <td key={incomeColumns[i].key} className={cell + ' border-t border-slate-300'}>{money(value)}</td>)}
              <td className={cell + ' border-t border-indigo-200 bg-indigo-100 text-indigo-950'}>{money(totals[0] + totals[1])}</td>
              <td className={cell + ' border-t border-slate-300'} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-sm text-slate-600">{tr('总金额＝现金＋刷卡。对公收入单独统计。',
        'Spolu = hotovosť + karta. Príjem na účet sa vykazuje samostatne.')}</p>
    </>}
    {edit && <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) setEdit(undefined); }}
      className="m-auto max-h-[85dvh] w-[min(94vw,36rem)] overflow-auto rounded-xl bg-white p-4 backdrop:bg-slate-900/50">
      <form className="space-y-3" onSubmit={saveDay}>
        <h3 className="font-bold">{tr('确认日结', 'Potvrdiť dennú uzávierku')} · {edit.day.date}</h3>
        {edit.day.cash === null ? <p className="text-sm">{tr('当日收入未登记。可标记为休息日。', 'Príjem chýba. Doplňte ho alebo označte deň ako voľno.')}</p> : <>
          <div className="grid gap-1 text-sm sm:grid-cols-2">{[
            [tr('现金收入', 'Príjem v hotovosti'), edit.day.cash], [tr('刷卡收入', 'Platby kartou'), edit.day.card],
            [tr('对公收入', 'Evidovaná tržba'), edit.day.publicIncome], [tr('当日支出', 'Výdavky'), edit.day.expense],
          ].map(([label, value]) => <p key={label}>{label} · {money(value as number | null)}</p>)}</div>
          <div className="grid grid-cols-2 gap-2">
            {(['drawer', 'take'] as const).map(key => <label key={key} className="space-y-1 text-sm">
              <span>{key === 'drawer' ? tr('收银机留存', 'Zostatok v pokladni') : tr('取走现金', 'Vybraná hotovosť')}</span>
              <input className={control + ' w-full'} inputMode="decimal" required disabled={busy} value={edit[key]}
                onChange={e => setEdit({ ...edit, [key]: e.target.value })} />
            </label>)}
          </div>
          {amount(edit.drawer) !== null && <p className="text-sm">{tr('与 €350 留存目标的差额', 'Rozdiel oproti cieľu 350 €')} · {money(amount(edit.drawer)! - 35000)}</p>}
          {amount(edit.take) !== null && amount(edit.take) !== edit.day.cash && <p className="text-sm text-amber-800">{tr('取走金额与现金收入不符。', 'Vybraná hotovosť sa líši od evidovaného príjmu v hotovosti.')}</p>}
          <details><summary className="cursor-pointer text-sm">{tr('按面额清点', 'Prepočet podľa nominálov')}</summary>
            <CashCountPanel disabled={busy} onUseCount={(drawer, take) =>
              setEdit({ ...edit, drawer: (drawer / 100).toFixed(2), take: (take / 100).toFixed(2) })} />
          </details>
        </>}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={control} disabled={busy}
            onClick={() => { setEdit(undefined); if (error) setRefresh(x => x + 1); }}>{tr('关闭', 'Zavrieť')}</button>
          {edit.day.cash === null && <button type="button" className={control} onClick={() => onIncome(edit.day.date)}>{tr('去登记收入', 'Evidovať príjem')}</button>}
          <button type="submit" className={action} disabled={busy || (edit.day.cash !== null && (amount(edit.drawer) === null || amount(edit.take) === null))}>
            {edit.day.cash === null ? tr('标为休息日', 'Označiť ako voľno') : tr('确认日结', 'Potvrdiť deň')}
          </button>
        </div>
      </form>
    </dialog>}
  </section>;
}
