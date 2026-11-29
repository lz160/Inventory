import { validationError } from '../../core/http/envelope';
import type {
  ExpenseRecord,
  ExpenseTypeRecord,
  FinanceExpenseBreakdownRow,
  FinanceSummaryPeriodRow,
  FinanceSummaryResponse,
  IncomeRecord,
  InsurancePaymentRecord,
  LeaveRecord,
  PayrollRecord,
  TaxPaymentRecord,
} from './types';

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getBratislavaTodayIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function getFinanceDatePresetRange(
  preset: 'month' | 'year',
  now: Date = new Date()
): { from: string; to: string } {
  const today = getBratislavaTodayIso(now);
  if (preset === 'year') {
    return {
      from: `${today.slice(0, 4)}-01-01`,
      to: today,
    };
  }
  return {
    from: `${today.slice(0, 7)}-01`,
    to: today,
  };
}

export function normalizeVatRate(raw: unknown, fallback = 0.23): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw validationError('VAT 税率必须为非负数字');
  }
  // Support percentage input like 23 -> 0.23 if > 1
  const normalized = num > 1 && num <= 100 ? num / 100 : num;
  if (normalized > 1) {
    throw validationError('VAT 税率不能超过 100%');
  }
  return Math.round(normalized * 10000) / 10000;
}

export function computeIncomeVat(publicRevenue: number, vatRate: number): number {
  const gross = Math.max(0, publicRevenue);
  if (vatRate <= 0 || gross <= 0) return 0;
  return roundCurrency((gross * vatRate) / (1 + vatRate));
}

export function computeExpenseAmounts(input: {
  vatRate: number;
  netAmount?: number | null;
  vatAmount?: number | null;
  totalAmount?: number | null;
}): { net_amount: number; vat_amount: number; total_amount: number } {
  const vatRate = Math.max(0, input.vatRate);
  const hasNet = input.netAmount !== undefined && input.netAmount !== null && Number.isFinite(input.netAmount);
  const hasTotal = input.totalAmount !== undefined && input.totalAmount !== null && Number.isFinite(input.totalAmount);
  const hasVat = input.vatAmount !== undefined && input.vatAmount !== null && Number.isFinite(input.vatAmount);

  if (hasNet && hasVat && hasTotal) {
    return {
      net_amount: roundCurrency(input.netAmount!),
      vat_amount: roundCurrency(input.vatAmount!),
      total_amount: roundCurrency(input.totalAmount!),
    };
  }

  if (hasNet && !hasTotal) {
    const net = roundCurrency(input.netAmount!);
    const vat = hasVat ? roundCurrency(input.vatAmount!) : roundCurrency(net * vatRate);
    return {
      net_amount: net,
      vat_amount: vat,
      total_amount: roundCurrency(net + vat),
    };
  }

  if (hasTotal) {
    const total = roundCurrency(input.totalAmount!);
    const net = hasNet ? roundCurrency(input.netAmount!) : roundCurrency(total / (1 + vatRate));
    const vat = hasVat ? roundCurrency(input.vatAmount!) : roundCurrency(total - net);
    return {
      net_amount: net,
      vat_amount: vat,
      total_amount: total,
    };
  }

  return { net_amount: 0, vat_amount: 0, total_amount: 0 };
}

export function computeDueDate(invoiceDate: string, paymentTermDays: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) return '';
  const term = Number.isFinite(paymentTermDays) ? Math.max(0, Math.trunc(paymentTermDays)) : 0;
  const [y, m, d] = invoiceDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + term));
  return dt.toISOString().slice(0, 10);
}

export function assertIsoDate(value: unknown, fieldLabel: string): string {
  const str = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw validationError(`${fieldLabel} 格式必须为 YYYY-MM-DD`);
  }
  return str;
}

export function assertOptionalIsoDate(value: unknown, fieldLabel: string): string {
  const str = String(value ?? '').trim();
  if (!str) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw validationError(`${fieldLabel} 格式必须为 YYYY-MM-DD`);
  }
  return str;
}

export function assertYearMonth(value: unknown, fieldLabel: string): string {
  const str = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}$/.test(str)) {
    throw validationError(`${fieldLabel} 格式必须为 YYYY-MM`);
  }
  return str;
}

export function assertNonNegativeNumber(value: unknown, fieldLabel: string, fallback = 0): number {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw validationError(`${fieldLabel} 必须为非负数字`);
  }
  return roundCurrency(num);
}

export function getIncomeTotal(row: Pick<IncomeRecord, 'cash_amount' | 'card_amount'>): number {
  return roundCurrency((row.cash_amount || 0) + (row.card_amount || 0));
}

export function isExpenseOverdue(row: Pick<ExpenseRecord, 'pay_status' | 'due_date'>, todayIso: string): boolean {
  if (row.pay_status === 'paid') return false;
  if (row.pay_status === 'overdue') return true;
  if (row.due_date && /^\d{4}-\d{2}-\d{2}$/.test(row.due_date)) {
    return row.due_date < todayIso;
  }
  return false;
}

export function buildFinanceSummary(params: {
  from: string;
  to: string;
  granularity: 'day' | 'month';
  todayIso: string;
  incomes: IncomeRecord[];
  expenses: ExpenseRecord[];
  expenseTypes: ExpenseTypeRecord[];
  payrolls: PayrollRecord[];
  insurancePayments: InsurancePaymentRecord[];
  taxPayments: TaxPaymentRecord[];
  leaves: LeaveRecord[];
}): FinanceSummaryResponse {
  const {
    from,
    to,
    granularity,
    todayIso,
    incomes,
    expenses,
    expenseTypes,
    payrolls,
    insurancePayments,
    taxPayments,
    leaves,
  } = params;

  let cashIncome = 0;
  let cardIncome = 0;
  let publicRevenue = 0;
  let outputVat = 0;

  const periodMap = new Map<string, FinanceSummaryPeriodRow>();
  const ensurePeriod = (dateStr: string): FinanceSummaryPeriodRow => {
    const key = granularity === 'month' ? dateStr.slice(0, 7) : dateStr.slice(0, 10);
    let existing = periodMap.get(key);
    if (!existing) {
      existing = {
        period: key,
        incomeTotal: 0,
        cashAmount: 0,
        cardAmount: 0,
        publicRevenue: 0,
        outputVat: 0,
        expenseTotal: 0,
        expenseNet: 0,
        inputVat: 0,
        netCashflow: 0,
      };
      periodMap.set(key, existing);
    }
    return existing;
  };

  for (const inc of incomes) {
    const cash = inc.cash_amount || 0;
    const card = inc.card_amount || 0;
    const pub = inc.public_revenue || 0;
    const vat = inc.vat_amount || 0;
    const total = cash + card;

    cashIncome += cash;
    cardIncome += card;
    publicRevenue += pub;
    outputVat += vat;

    if (inc.txn_date) {
      const bucket = ensurePeriod(inc.txn_date);
      bucket.cashAmount = roundCurrency(bucket.cashAmount + cash);
      bucket.cardAmount = roundCurrency(bucket.cardAmount + card);
      bucket.publicRevenue = roundCurrency(bucket.publicRevenue + pub);
      bucket.incomeTotal = roundCurrency(bucket.incomeTotal + total);
      bucket.outputVat = roundCurrency(bucket.outputVat + vat);
    }
  }

  let totalExpense = 0;
  let expenseNet = 0;
  let inputVat = 0;
  let paidExpense = 0;
  let unpaidExpense = 0;
  let overdueExpense = 0;
  let unpaidCount = 0;
  let overdueCount = 0;

  const typeNameMap = new Map<number, string>(expenseTypes.map((et) => [et.id, et.name]));
  const typeAgg = new Map<string, { id: number | null; name: string; count: number; net: number; vat: number; total: number }>();
  const unpaidExpenses: ExpenseRecord[] = [];

  for (const exp of expenses) {
    const total = exp.total_amount || 0;
    const net = exp.net_amount || 0;
    const vat = exp.vat_amount || 0;

    totalExpense += total;
    expenseNet += net;
    inputVat += vat;

    const overdue = isExpenseOverdue(exp, todayIso);
    if (exp.pay_status === 'paid') {
      paidExpense += total;
    } else {
      unpaidExpense += total;
      unpaidCount += 1;
      if (overdue) {
        overdueExpense += total;
        overdueCount += 1;
      }
      unpaidExpenses.push({
        ...exp,
        pay_status: overdue ? 'overdue' : exp.pay_status || 'unpaid',
      });
    }

    if (exp.invoice_date) {
      const bucket = ensurePeriod(exp.invoice_date);
      bucket.expenseTotal = roundCurrency(bucket.expenseTotal + total);
      bucket.expenseNet = roundCurrency(bucket.expenseNet + net);
      bucket.inputVat = roundCurrency(bucket.inputVat + vat);
    }

    const typeKey = exp.expense_type_id ? String(exp.expense_type_id) : 'none';
    const typeName =
      (exp.expense_type_id ? typeNameMap.get(exp.expense_type_id) : undefined) ||
      exp.expense_type_name ||
      '未分类支出';
    const agg = typeAgg.get(typeKey) || {
      id: exp.expense_type_id ?? null,
      name: typeName,
      count: 0,
      net: 0,
      vat: 0,
      total: 0,
    };
    agg.count += 1;
    agg.net = roundCurrency(agg.net + net);
    agg.vat = roundCurrency(agg.vat + vat);
    agg.total = roundCurrency(agg.total + total);
    typeAgg.set(typeKey, agg);
  }

  const timeseries = Array.from(periodMap.values())
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((row) => ({
      ...row,
      netCashflow: roundCurrency(row.incomeTotal - row.expenseTotal),
    }));

  const roundedTotalExpense = roundCurrency(totalExpense);
  const expenseByType: FinanceExpenseBreakdownRow[] = Array.from(typeAgg.values())
    .sort((a, b) => b.total - a.total)
    .map((item) => ({
      expense_type_id: item.id,
      name: item.name,
      count: item.count,
      netAmount: item.net,
      vatAmount: item.vat,
      totalAmount: item.total,
      sharePct: roundedTotalExpense > 0 ? roundCurrency((item.total / roundedTotalExpense) * 100) : 0,
    }));

  const totalIncome = roundCurrency(cashIncome + cardIncome);
  const roundedOutputVat = roundCurrency(outputVat);
  const roundedInputVat = roundCurrency(inputVat);

  const payrollTotal = roundCurrency(payrolls.reduce((s, r) => s + (r.net_wage || 0), 0));
  const insuranceTotal = roundCurrency(insurancePayments.reduce((s, r) => s + (r.amount || 0), 0));
  const taxPaymentsTotal = roundCurrency(taxPayments.reduce((s, r) => s + (r.amount || 0), 0));

  unpaidExpenses.sort((a, b) => (a.due_date || a.invoice_date).localeCompare(b.due_date || b.invoice_date));

  return {
    from,
    to,
    granularity,
    kpis: {
      totalIncome,
      cashIncome: roundCurrency(cashIncome),
      cardIncome: roundCurrency(cardIncome),
      publicRevenue: roundCurrency(publicRevenue),
      outputVat: roundedOutputVat,
      totalExpense: roundedTotalExpense,
      expenseNet: roundCurrency(expenseNet),
      inputVat: roundedInputVat,
      paidExpense: roundCurrency(paidExpense),
      unpaidExpense: roundCurrency(unpaidExpense),
      overdueExpense: roundCurrency(overdueExpense),
      unpaidCount,
      overdueCount,
      netBalance: roundCurrency(totalIncome - roundedTotalExpense),
      netVatPayable: roundCurrency(roundedOutputVat - roundedInputVat),
      payrollTotal,
      insuranceTotal,
      taxPaymentsTotal,
      leaveCount: leaves.length,
      incomeEntryCount: incomes.length,
      expenseEntryCount: expenses.length,
    },
    timeseries,
    expenseByType,
    unpaidExpenses,
  };
}
