export interface FinanceCategory {
  id: number;
  level1: string;
  level2: string;
  level3: string;
}

export interface FinanceStoreProfile {
  id: number;
  name: string;
  tax_id: string;
  contact: string;
  note: string;
}

export interface EmployeeRecord {
  is_active?: 0 | 1;
  id: number;
  name: string;
  store_id: number;
  position: string;
  phone: string;
  start_date: string;
  note: string;
}

export interface EmployeeTransfer {
  id: number;
  employee_id: number;
  from_store_id: number;
  to_store_id: number;
  from_store_name: string | null;
  to_store_name: string | null;
  actor_id: number;
  transferred_at: string;
}

export interface ExpenseTypeRecord {
  id: number;
  name: string;
}

export interface TaxTypeRecord {
  id: number;
  name: string;
  code: string;
  default_rate: number;
  keywords: string;
  note: string;
}

export interface InvoiceCompanyRecord {
  id: number;
  name: string;
  tax_id: string;
  contact: string;
  payment_term: number;
  note: string;
}

export interface InsuranceCompanyRecord {
  id: number;
  name: string;
  note: string;
}

export interface IncomeRecord {
  id: number;
  store_id: number;
  txn_date: string;
  cash_amount: number;
  card_amount: number;
  vat_rate: number;
  vat_amount: number;
  public_revenue: number;
  note: string;
}

export interface ExpenseRecord {
  id: number;
  store_id: number;
  expense_type_id: number | null;
  invoice_company_id: number | null;
  insurance_company_id: number | null;
  invoice_no: string;
  vat_rate: number;
  net_amount: number;
  vat_amount: number;
  total_amount: number;
  invoice_date: string;
  pay_method: string;
  pay_status: string;
  payroll_id: number | null;
  due_date: string;
  note: string;
  // Joined display fields (optional)
  expense_type_name?: string;
  invoice_company_name?: string;
  insurance_company_name?: string;
}

export interface InsurancePaymentRecord {
  id: number;
  store_id: number;
  month: string;
  insurance_type: string;
  insurance_company_id: number | null;
  amount: number;
  payment_date: string;
  note: string;
  expense_id: number | null;
  insurance_company_name?: string;
}

export interface LeaveRecord {
  id: number;
  employee_id: number;
  leave_date: string;
  all_day: number;
  start_time: string;
  end_time: string;
  leave_type: string;
  reason: string;
  employee_name?: string;
  store_id?: number;
}

export interface PayrollRecord {
  id: number;
  employee_id: number;
  month: string;
  net_wage: number;
  employee_name?: string;
  store_id?: number;
  expense_id?: number | null;
}

export interface TaxPaymentRecord {
  id: number;
  period_month: string;
  tax_type: string;
  amount: number;
  payment_date: string;
  note: string;
}

export interface FinanceUserLink {
  id: number;
  username: string;
  password_hash: string;
  role: string;
  employee_id: number | null;
  display_name: string;
}

export interface FinanceSummaryPeriodRow {
  period: string;
  incomeTotal: number;
  cashAmount: number;
  cardAmount: number;
  publicRevenue: number;
  outputVat: number;
  expenseTotal: number;
  expenseNet: number;
  inputVat: number;
  netCashflow: number;
}

export interface FinanceExpenseBreakdownRow {
  expense_type_id: number | null;
  name: string;
  count: number;
  netAmount: number;
  vatAmount: number;
  totalAmount: number;
  sharePct: number;
}

export interface FinanceSummaryResponse {
  from: string;
  to: string;
  granularity: 'day' | 'month';
  kpis: {
    totalIncome: number;
    cashIncome: number;
    cardIncome: number;
    publicRevenue: number;
    outputVat: number;
    totalExpense: number;
    expenseNet: number;
    inputVat: number;
    paidExpense: number;
    unpaidExpense: number;
    overdueExpense: number;
    unpaidCount: number;
    overdueCount: number;
    netBalance: number;
    netVatPayable: number;
    payrollTotal: number;
    insuranceTotal: number;
    taxPaymentsTotal: number;
    leaveCount: number;
    incomeEntryCount: number;
    expenseEntryCount: number;
  };
  timeseries: FinanceSummaryPeriodRow[];
  expenseByType: FinanceExpenseBreakdownRow[];
  unpaidExpenses: ExpenseRecord[];
}
