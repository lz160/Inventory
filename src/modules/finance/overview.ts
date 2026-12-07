import { validationError } from '../../core/http/envelope';
import { financeClosingMonth } from './closing';
import type { FinanceStore } from './store';
import type { ExpenseRecord, IncomeRecord } from './types';

const DAY_MS = 86400000;
const asDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const asTime = (date: string) => Date.parse(date + 'T00:00:00Z');
const monthAt = (year: number, month: number) => Date.UTC(year, month - 1, 1);
const monthEnd = (year: number, month: number) => Date.UTC(year, month, 0);
const amount = (sum: number) => Math.round(sum * 100) / 100;

export function previousFinancePeriod(from: string, to: string) {
  const start = asTime(from);
  const end = asTime(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || asDate(start) !== from || asDate(end) !== to || start > end ||
    !/^20\d\d-/.test(from) || !/^20\d\d-/.test(to)) throw validationError('请选择有效的统计日期');
  const [year, month, first] = from.split('-').map(Number);
  if (first === 1 && from.slice(0, 7) === to.slice(0, 7)) {
    const priorFrom = monthAt(year, month - 1);
    const priorEnd = monthEnd(year, month - 1);
    const priorTo = end === monthEnd(year, month) ? priorEnd : Math.min(priorFrom + end - start, priorEnd);
    return { from: asDate(priorFrom), to: asDate(priorTo) };
  }
  return { from: asDate(start - (end - start + DAY_MS)), to: asDate(start - DAY_MS) };
}

function totals(incomes: IncomeRecord[], expenses: ExpenseRecord[]) {
  const cash = amount(incomes.reduce((sum, row) => sum + row.cash_amount, 0));
  const card = amount(incomes.reduce((sum, row) => sum + row.card_amount, 0));
  const income = amount(cash + card);
  const expense = amount(expenses.reduce((sum, row) => sum + row.total_amount, 0));
  return {
    cash, card, income, expense, balance: amount(income - expense),
    publicIncome: amount(incomes.reduce((sum, row) => sum + row.public_revenue, 0)),
    outputVat: amount(incomes.reduce((sum, row) => sum + row.vat_amount, 0)),
    inputVat: amount(expenses.reduce((sum, row) => sum + row.vat_amount, 0)),
  };
}

export const payableGroups = ['overdue', 'dueSoon', 'later', 'noDate'] as const;
type PayableGroup = typeof payableGroups[number];
type OverviewStore = { id: number; storeName: string };
type ClosingAction = { storeId: number; date: string; status: 'missing' | 'pending' | 'changed' };

function payableGroup(row: ExpenseRecord, today: string): PayableGroup {
  if (!row.due_date) return 'noDate';
  if (row.due_date < today) return 'overdue';
  return row.due_date <= asDate(asTime(today) + 7 * DAY_MS) ? 'dueSoon' : 'later';
}

export function buildFinanceOverview(
  store: FinanceStore, stores: OverviewStore[], from: string, to: string, today: string,
  incomes: IncomeRecord[], expenses: ExpenseRecord[], includeClosingDetails = false,
) {
  const storeIds = stores.map(item => item.id);
  const comparison = previousFinancePeriod(from, to);
  const prevIncome = store.listIncome({ storeIds, ...comparison });
  const prevExpense = store.listExpense({ storeIds, ...comparison });
  const awaitingPayment = store.listExpense({ storeIds, to: today })
    .filter(row => row.pay_status !== 'paid')
    .map(row => ({ ...row, group: payableGroup(row, today) }))
    .sort((a, b) => (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31') || a.id - b.id);

  const closeActions: ClosingAction[] = [];
  const closingDetails: { storeId: number; day: ReturnType<typeof financeClosingMonth>['days'][number] }[] = [];
  const end = to < today ? to : today;
  if (from <= end) {
    const [year, month] = from.split('-').map(Number);
    for (let cursor = year * 12 + month - 1; ; cursor++) {
      const current = asDate(monthAt(Math.floor(cursor / 12), cursor % 12 + 1)).slice(0, 7);
      if (current > end.slice(0, 7)) break;
      for (const { id } of stores) {
        const { days } = financeClosingMonth(store, id, current, today);
        for (const row of days) {
          if (row.date < from || row.date > end) continue;
          if (includeClosingDetails) closingDetails.push({ storeId: id, day: row });
          if (row.status === 'missing' || row.status === 'pending' || row.status === 'changed') {
            closeActions.push({ storeId: id, date: row.date, status: row.status });
          }
        }
      }
    }
  }

  return {
    asOf: today,
    comparison: { ...comparison, ...totals(prevIncome, prevExpense), hasData: prevIncome.length + prevExpense.length > 0 },
    payableTotal: amount(awaitingPayment.reduce((sum, row) => sum + row.total_amount, 0)),
    payableBuckets: payableGroups.map(group => {
      const rows = awaitingPayment.filter(row => row.group === group);
      return { group, count: rows.length, total: amount(rows.reduce((sum, row) => sum + row.total_amount, 0)) };
    }),
    awaitingPayment,
    closeActions,
    closingDetails,
    stores: stores.map(item => ({
      ...item, ...totals(incomes.filter(row => row.store_id === item.id), expenses.filter(row => row.store_id === item.id)),
      payable: amount(awaitingPayment.filter(row => row.store_id === item.id).reduce((sum, row) => sum + row.total_amount, 0)),
      openDays: closeActions.filter(row => row.storeId === item.id).length,
    })),
  };
}

export type FinanceOverview = ReturnType<typeof buildFinanceOverview>;
