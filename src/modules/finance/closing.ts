import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { conflictError, validationError } from '../../core/http/envelope';
import type { FinanceStore } from './store';

type DayStatus = 'pending' | 'missing' | 'rest' | 'confirmed' | 'changed';
type DayClosing = {
  status: 'rest' | 'confirmed'; drawer_cents: number | null; take_cents: number | null;
  source_revision: string; actor_id: number; changed_at: string;
};

const revision = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const cents = (amount: number) => Math.round(amount * 100);

export function initFinanceClosing(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_day_closing (
      store_id INTEGER NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL,
      drawer_cents INTEGER, take_cents INTEGER, source_revision TEXT NOT NULL,
      actor_id INTEGER NOT NULL, changed_at TEXT NOT NULL, PRIMARY KEY (store_id, day)
    );
    CREATE TABLE IF NOT EXISTS finance_month_closing (
      store_id INTEGER NOT NULL, month TEXT NOT NULL, source_revision TEXT NOT NULL,
      actor_id INTEGER NOT NULL, changed_at TEXT NOT NULL, PRIMARY KEY (store_id, month)
    );
  `);
}

export function financeClosingMonth(store: FinanceStore, storeId: number, month: unknown, today: string) {
  if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw validationError('请选择有效月份');
  const [year, part] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, part, 0)).getUTCDate();
  const from = month + '-01';
  const to = month + '-' + last;
  const incomes = store.listIncome({ storeIds: [storeId], from, to });
  const expenses = store.listExpense({ storeIds: [storeId], from, to });
  const saved = new Map(store.db.prepare('SELECT * FROM finance_day_closing WHERE store_id=? AND day BETWEEN ? AND ?')
    .all(storeId, from, to).map(row => [String(row.day), row as unknown as DayClosing]));
  const days = Array.from({ length: last }, (_, index) => {
    const date = `${month}-${String(index + 1).padStart(2, '0')}`;
    const income = incomes.filter(row => row.txn_date === date);
    const expense = expenses.filter(row => row.invoice_date === date).sort((a, b) => a.id - b.id);
    const closing = saved.get(date);
    const source = revision([income, expense.map(row => [row.id, row.total_amount, row.pay_status, row.pay_method])]);
    const status: DayStatus = closing ? closing.source_revision === source ? closing.status : 'changed'
      : income.length ? 'pending' : 'missing';
    return {
      date, status, cash: income.length ? income.reduce((sum, item) => sum + cents(item.cash_amount), 0) : null,
      card: income.length ? income.reduce((sum, item) => sum + cents(item.card_amount), 0) : null, publicIncome: income.length ? income.reduce((sum, item) => sum + cents(item.public_revenue), 0) : null,
      expense: expense.reduce((total, row) => total + cents(row.total_amount), 0),
      drawer: closing?.drawer_cents ?? null, take: closing?.take_cents ?? null,
      revision: revision([source, closing]), source, confirmedAt: closing?.changed_at ?? null,
    };
  });
  const monthRevision = revision(days.map(day => day.revision));
  const monthClosing = store.db.prepare('SELECT source_revision FROM finance_month_closing WHERE store_id=? AND month=?').get(storeId, month);
  const ready = to <= today && days.every(day => day.status === 'rest' || day.status === 'confirmed');
  return {
    month, today, days, monthRevision, ready,
    monthStatus: monthClosing ? monthClosing.source_revision === monthRevision ? 'confirmed' : 'changed' : 'pending',
  };
}

export type FinanceClosingData = ReturnType<typeof financeClosingMonth>;

export function saveFinanceClosing(
  store: FinanceStore, storeId: number, actor: number, month: string, today: string, body: Record<string, unknown>
) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const data = financeClosingMonth(store, storeId, month, today);
    if (body.date === undefined) {
      if (body.revision !== data.monthRevision) throw conflictError('日结资料已变更，请重新读取');
      if (!data.ready) throw validationError('全部日期完成日结后才能确认月结');
      store.db.prepare(`INSERT INTO finance_month_closing VALUES (?,?,?,?,?)
        ON CONFLICT(store_id,month) DO UPDATE SET source_revision=excluded.source_revision,
        actor_id=excluded.actor_id,changed_at=excluded.changed_at`)
        .run(storeId, month, data.monthRevision, actor, new Date().toISOString());
    } else {
      const row = data.days.find(day => day.date === body.date && day.date <= today);
      if (!row) throw validationError('请选择有效且不晚于今天的日期');
      if (row.revision !== body.revision) throw conflictError('日结资料已变更，请重新读取');
      const status = body.status;
      if (status !== 'rest' && status !== 'confirmed') throw validationError('无效的日结状态');
      if (status === 'rest' && row.cash !== null) throw validationError('有收入记录的日期无法标为休息日');
      if (status === 'confirmed' && row.cash === null) throw validationError('请先登记当天收入');
      const cashValue = (value: unknown) => {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 100_000_000) {
          throw validationError('请填写有效的现金清点金额');
        }
        return value;
      };
      const drawer = status === 'rest' ? null : cashValue(body.drawer);
      const take = status === 'rest' ? null : cashValue(body.take);
      store.db.prepare(`INSERT INTO finance_day_closing VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(store_id,day) DO UPDATE SET status=excluded.status,drawer_cents=excluded.drawer_cents,
        take_cents=excluded.take_cents,source_revision=excluded.source_revision,actor_id=excluded.actor_id,changed_at=excluded.changed_at`)
        .run(storeId, row.date, status, drawer, take, row.source, actor, new Date().toISOString());
    }
    const result = financeClosingMonth(store, storeId, month, today);
    store.db.exec('COMMIT');
    return result;
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}
