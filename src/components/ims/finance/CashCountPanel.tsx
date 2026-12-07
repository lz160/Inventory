import { useState } from 'react';
import { useIms } from '../../../context/ImsContext';
import { formatEur } from '../../../utils/imsApi';

const denominations = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
const targetCents = 35000;
const columns = ['drawer', 'take'] as const;
type Counts = Record<number, string>;
type Column = typeof columns[number];

function totalCents(counts: Counts): number | null {
  let total = 0;
  for (const cents of denominations) {
    const value = (counts[cents] ?? '').trim();
    if (value && !/^\d+$/.test(value)) return null;
    total += cents * Number(value);
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

export function CashCountPanel({ onUseTake, onUseCount, disabled }: {
  onUseTake?: (cents: number) => void;
  onUseCount?: (drawer: number, take: number) => void;
  disabled: boolean;
}) {
  const { lang } = useIms();
  const zh = lang === 'zh';
  const [counts, setCounts] = useState<Record<Column, Counts>>({ drawer: {}, take: {} });
  const drawer = totalCents(counts.drawer);
  const take = totalCents(counts.take);
  const difference = drawer === null ? null : drawer - targetCents;
  const labels = {
    drawer: zh ? '留在收银机' : 'Ponechať v pokladni',
    take: zh ? '要取走' : 'Vybrať',
  };
  const display = (value: number | null) => value === null ? '—' : formatEur(value / 100);

  return (
    <section aria-labelledby="cash-count-title" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-slate-200 bg-slate-50 px-2 py-1.5">
        <h3 id="cash-count-title" className="text-sm font-bold text-slate-900">{zh ? '现金清点' : 'Prepočet hotovosti'}</h3>
        <p className="text-xs text-slate-600">
          {zh ? '收银机预留目标' : 'Cieľový zostatok v pokladni'} {display(targetCents)}
        </p>
        <p role="status" className={`text-xs font-bold ${difference === 0 ? 'text-emerald-700' : 'text-amber-800'}`}>
          {difference === null
            ? (zh ? '请输入有效的收银机留存张数或枚数' : 'Zadajte platný počet kusov ponechaných v pokladni.')
            : difference === 0 ? (zh ? '留存金额正好达标' : 'Zostatok presne zodpovedá cieľu.')
              : `${difference < 0 ? (zh ? '还差' : 'Chýba') : (zh ? '多出' : 'Navyše')} ${display(Math.abs(difference))}`}
        </p>
      </div>
      <table className="w-full table-fixed border-collapse text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th scope="col" className="w-1/4 border-b border-r border-slate-200 px-2 py-1 text-left">{zh ? '面额' : 'Nominál'}</th>
            {columns.map(column => <th key={column} scope="col" className="border-b border-l border-slate-200 px-2 py-1 text-right">{labels[column]}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {denominations.map(cents => (
            <tr key={cents}>
              <th scope="row" className="whitespace-nowrap border-r border-slate-200 bg-slate-50 px-2 py-0 text-left font-semibold">{display(cents)}</th>
              {columns.map(column => (
                <td key={column} className="border-l border-slate-200 p-0">
                  <input type="text" inputMode="numeric" autoComplete="off" placeholder="0"
                    aria-label={`${labels[column]} · ${display(cents)}`}
                    aria-invalid={Boolean(counts[column][cents]?.trim() && !/^\d+$/.test(counts[column][cents].trim()))}
                    value={counts[column][cents] ?? ''}
                    enterKeyHint="next"
                    onKeyDown={event => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      const cell = event.currentTarget.closest('td');
                      const row = cell?.parentElement;
                      if (!cell || !(row?.nextElementSibling instanceof HTMLTableRowElement)) return;
                      const next = row.nextElementSibling.cells[cell.cellIndex]?.querySelector('input');
                      next?.focus();
                      next?.select();
                    }}
                    onChange={event => {
                      const value = event.target.value;
                      setCounts(previous => ({ ...previous, [column]: { ...previous[column], [cents]: value } }));
                    }}
                    className="h-6 w-full bg-white px-2 text-right text-sm font-mono-numbers text-slate-900 outline-none focus:bg-indigo-50 focus:ring-1 focus:ring-inset focus:ring-indigo-500 aria-invalid:bg-rose-50" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-slate-200 bg-slate-50 font-bold text-slate-900 font-mono-numbers">
          <tr>
            <th scope="row" className="px-2 py-1 text-left">{zh ? '合计' : 'Spolu'}</th>
            <td className="break-all border-l border-slate-200 px-2 py-1 text-right" data-testid="cash-drawer-total">{display(drawer)}</td>
            <td className="break-all border-l border-slate-200 px-2 py-1 text-right" data-testid="cash-take-total">{display(take)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="flex justify-end border-t border-slate-200 px-2 py-1.5">
        <button type="button" disabled={disabled || take === null || (onUseCount ? drawer === null || !columns.some(column => Object.values(counts[column]).some(value => value.trim())) : !Object.values(counts.take).some(value => value.trim()))}
          onClick={() => { if (take !== null) { if (onUseCount && drawer !== null) onUseCount(drawer, take); else onUseTake?.(take); } }}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {onUseCount ? (zh ? '将清点金额填入日结' : 'Preniesť prepočet do dennej uzávierky')
            : (zh ? '将取走金额填入现金收入' : 'Preniesť vyberanú sumu do príjmu v hotovosti')}
        </button>
      </div>
      {take === null && <p role="alert" className="p-3 text-sm text-rose-700">
        {zh ? '请输入有效的取走张数或枚数' : 'Zadajte platný počet vyberaných kusov.'}
      </p>}
    </section>
  );
}
