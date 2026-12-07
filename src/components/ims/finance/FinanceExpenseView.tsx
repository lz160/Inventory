import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  PencilLine,
  Trash2,
  RotateCcw,
  Search,
  X,
  Loader2,
  Receipt,
  CheckCircle2,
  Database,
  FileSpreadsheet,
} from 'lucide-react';
import { PaymentOrderImportPanel } from './PaymentOrderImportPanel';
import { FinanceDatabaseView } from './FinanceDatabaseView';
import { formatDisplayDate } from '../formatDisplay';
import { useIms } from '../../../context/ImsContext';
import { formatEur } from '../../../utils/imsApi';
import {
  computeExpenseAmounts,
  getFinanceDatePresetRange,
  isExpenseOverdue,
  roundCurrency,
} from '../../../modules/finance/calculations';
import type {
  EmployeeRecord,
  ExpenseRecord,
  ExpenseTypeRecord,
  InsuranceCompanyRecord,
  InvoiceCompanyRecord,
  TaxTypeRecord,
} from '../../../modules/finance/types';

type ExpenseSubSection = 'ledger' | 'payment_order' | 'dict';

function getTodayIso(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getMonthStartIso(): string {
  return `${getTodayIso().slice(0, 7)}-01`;
}

interface ExpenseFormState {
  company_name: string;
  invoice_no: string;
  invoice_date: string;
  due_date: string;
  dueDateTouched: boolean;
  expense_type_id: string;
  insurance_company_id: string;
  vat_rate: string;
  net_amount: string;
  vat_amount: string;
  total_amount: string;
  pay_method: string;
  pay_status: string;
  note: string;
}

const EMPTY_EXPENSE_FORM = (): ExpenseFormState => {
  const today = getTodayIso();
  return {
    company_name: '',
    invoice_no: '',
    invoice_date: today,
    due_date: today,
    dueDateTouched: false,
    expense_type_id: '',
    insurance_company_id: '',
    vat_rate: '23',
    net_amount: '0',
    vat_amount: '0',
    total_amount: '0',
    pay_method: 'bank',
    pay_status: 'unpaid',
    note: '',
  };
};

export const FinanceExpenseView: React.FC = () => {
  const { lang, apiCall, showToast } = useIms();
  const zh = lang === 'zh';
  const todayIso = getTodayIso();

  const [subSection, setSubSection] = useState<ExpenseSubSection>('ledger');

  // Filters
  const [from, setFrom] = useState(getMonthStartIso);
  const [to, setTo] = useState(getTodayIso);
  const monthRange = getFinanceDatePresetRange('month');
  const yearRange = getFinanceDatePresetRange('year');
  const isThisMonth = from === monthRange.from && to === monthRange.to;
  const isThisYear = from === yearRange.from && to === yearRange.to;
  const [filterTypeId, setFilterTypeId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedQ, setAppliedQ] = useState('');

  // Data
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<ExpenseTypeRecord[]>([]);
  const [taxTypes, setTaxTypes] = useState<TaxTypeRecord[]>([]);
  const [invoiceCompanies, setInvoiceCompanies] = useState<InvoiceCompanyRecord[]>([]);
  const [insuranceCompanies, setInsuranceCompanies] = useState<InsuranceCompanyRecord[]>([]);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Expense Modal
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<ExpenseRecord | null>(null);
  const [expForm, setExpForm] = useState<ExpenseFormState>(EMPTY_EXPENSE_FORM);
  const [savingExp, setSavingExp] = useState(false);
  const [confirmDeleteExpId, setConfirmDeleteExpId] = useState<number | null>(null);

  const loadExpensesAndDicts = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (filterTypeId) p.set('expenseTypeId', filterTypeId);
      if (filterStatus) p.set('payStatus', filterStatus);
      if (appliedQ.trim()) p.set('q', appliedQ.trim());

      const [
        expRes,
        etRes,
        ttRes,
        icRes,
        insCoRes,
        empRes,
      ] = await Promise.all([
        apiCall<{ rows: ExpenseRecord[] }>(`/api/finance/expense?${p.toString()}`),
        apiCall<{ rows: ExpenseTypeRecord[] }>('/api/finance/expense-types'),
        apiCall<{ rows: TaxTypeRecord[] }>('/api/finance/tax-types'),
        apiCall<{ rows: InvoiceCompanyRecord[] }>('/api/finance/invoice-companies'),
        apiCall<{ rows: InsuranceCompanyRecord[] }>('/api/finance/insurance-companies'),
        apiCall<{ rows: EmployeeRecord[] }>('/api/finance/employees'),
      ]);

      setExpenses(expRes.rows);
      setExpenseTypes(etRes.rows);
      setTaxTypes(ttRes.rows);
      setInvoiceCompanies(icRes.rows);
      setInsuranceCompanies(insCoRes.rows);
      setEmployees(empRes.rows);
    } catch (err: any) {
      setErrorMsg(err?.message || (zh ? '加载支出数据失败' : 'Nepodarilo sa načítať výdavky'));
    } finally {
      setLoading(false);
    }
  }, [from, to, filterTypeId, filterStatus, appliedQ, apiCall, zh]);

  useEffect(() => {
    loadExpensesAndDicts();
  }, [loadExpensesAndDicts]);

  const kpis = useMemo(() => {
    let total = 0;
    let net = 0;
    let vat = 0;
    let paid = 0;
    let unpaid = 0;
    let overdue = 0;
    for (const r of expenses) {
      total += r.total_amount || 0;
      net += r.net_amount || 0;
      vat += r.vat_amount || 0;
      if (r.pay_status === 'paid') {
        paid += r.total_amount || 0;
      } else {
        unpaid += r.total_amount || 0;
        if (isExpenseOverdue(r, todayIso)) {
          overdue += r.total_amount || 0;
        }
      }
    }
    return {
      total: roundCurrency(total),
      net: roundCurrency(net),
      vat: roundCurrency(vat),
      paid: roundCurrency(paid),
      unpaid: roundCurrency(unpaid),
      overdue: roundCurrency(overdue),
    };
  }, [expenses, todayIso]);

  const openCreateExpense = () => {
    setEditingExpense(null);
    const firstEt = expenseTypes[0];
    setExpForm({
      ...EMPTY_EXPENSE_FORM(),
      expense_type_id: firstEt ? String(firstEt.id) : '',
    });
    setIsModalOpen(true);
  };

  const openEditExpense = (row: ExpenseRecord) => {
    setEditingExpense(row);
    const dueDate = row.due_date || row.invoice_date;
    setExpForm({
      company_name: row.invoice_company_name || '',
      invoice_no: row.invoice_no || '',
      invoice_date: row.invoice_date,
      due_date: dueDate,
      dueDateTouched: dueDate !== row.invoice_date,
      expense_type_id: row.expense_type_id ? String(row.expense_type_id) : '',
      insurance_company_id: row.insurance_company_id ? String(row.insurance_company_id) : '',
      vat_rate: String(roundCurrency((row.vat_rate || 0) * 100)),
      net_amount: String(row.net_amount),
      vat_amount: String(row.vat_amount),
      total_amount: String(row.total_amount),
      pay_method: row.pay_method || 'bank',
      pay_status: row.pay_status || 'unpaid',
      note: row.note || '',
    });
    setIsModalOpen(true);
  };


  const handleInvoiceDateChange = (nextDate: string) => {
    setExpForm((p) => ({
      ...p,
      invoice_date: nextDate,
      due_date: p.dueDateTouched ? p.due_date : nextDate,
    }));
  };

  const handleNetChange = (rawNet: string) => {
    const vatRate = Math.max(0, Number(expForm.vat_rate) || 0) / 100;
    const amounts = computeExpenseAmounts({ vatRate, netAmount: Number(rawNet || 0) });
    setExpForm((p) => ({
      ...p,
      net_amount: rawNet,
      vat_amount: String(amounts.vat_amount),
      total_amount: String(amounts.total_amount),
    }));
  };

  const handleTotalChange = (rawTotal: string) => {
    const vatRate = Math.max(0, Number(expForm.vat_rate) || 0) / 100;
    const amounts = computeExpenseAmounts({ vatRate, totalAmount: Number(rawTotal || 0) });
    setExpForm((p) => ({
      ...p,
      total_amount: rawTotal,
      net_amount: String(amounts.net_amount),
      vat_amount: String(amounts.vat_amount),
    }));
  };

  const handleVatRateChange = (rawRate: string) => {
    const vatRate = Math.max(0, Number(rawRate) || 0) / 100;
    const amounts = computeExpenseAmounts({ vatRate, netAmount: Number(expForm.net_amount || 0) });
    setExpForm((p) => ({
      ...p,
      vat_rate: rawRate,
      vat_amount: String(amounts.vat_amount),
      total_amount: String(amounts.total_amount),
    }));
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingExp(true);
    try {
      const payload = {
        company_name: expForm.company_name.trim(),
        invoice_no: expForm.invoice_no.trim(),
        invoice_date: expForm.invoice_date,
        due_date: expForm.due_date || expForm.invoice_date,
        expense_type_id: expForm.expense_type_id ? Number(expForm.expense_type_id) : null,
        insurance_company_id: expForm.insurance_company_id ? Number(expForm.insurance_company_id) : null,
        vat_rate: (Number(expForm.vat_rate || 0) || 0) / 100,
        net_amount: Number(expForm.net_amount || 0),
        vat_amount: Number(expForm.vat_amount || 0),
        total_amount: Number(expForm.total_amount || 0),
        pay_method: expForm.pay_method,
        pay_status: expForm.pay_status,
        note: expForm.note.trim(),
      };
      if (editingExpense) {
        await apiCall(`/api/finance/expense/${editingExpense.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(zh ? '支出记录已更新' : 'Výdavok bol aktualizovaný', 'success');
      } else {
        await apiCall('/api/finance/expense', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast(zh ? '支出记录已登记' : 'Výdavok bol zaevidovaný', 'success');
      }
      setIsModalOpen(false);
      await loadExpensesAndDicts();
    } catch (err: any) {
      showToast(err?.message || (zh ? '保存支出失败' : 'Uloženie zlyhalo'), 'error');
    } finally {
      setSavingExp(false);
    }
  };

  const handleMarkPaid = async (row: ExpenseRecord) => {
    try {
      await apiCall(`/api/finance/expense/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pay_status: 'paid' }),
      });
      showToast(zh ? '已标记为已付款' : 'Označené ako uhradené', 'success');
      await loadExpensesAndDicts();
    } catch (err: any) {
      showToast(err?.message || (zh ? '操作失败' : 'Záznam sa nepodarilo označiť ako uhradený'), 'error');
    }
  };

  const handleDeleteExpense = async (id: number) => {
    try {
      await apiCall(`/api/finance/expense/${id}`, { method: 'DELETE' });
      setConfirmDeleteExpId(null);
      showToast(zh ? '支出记录已删除' : 'Záznam odstránený', 'success');
      await loadExpensesAndDicts();
    } catch (err: any) {
      showToast(err?.message || (zh ? '删除失败' : 'Výdavok sa nepodarilo odstrániť'), 'error');
    }
  };

  const payMethodLabel = (m: string) => {
    if (m === 'bank') return zh ? '银行转账' : 'Prevod';
    if (m === 'cash') return zh ? '现金' : 'Hotovosť';
    if (m === 'card') return zh ? '刷卡' : 'Karta';
    return m || '-';
  };

  const payStatusMeta = (row: ExpenseRecord) => {
    if (row.pay_status === 'paid') {
      return { text: zh ? '已付款' : 'Uhradené', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    }
    if (isExpenseOverdue(row, todayIso)) {
      return { text: zh ? '已逾期' : 'Po splatnosti', cls: 'bg-rose-50 text-rose-700 border-rose-200' };
    }
    return { text: zh ? '待付款' : 'Neuhradené', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  };

  return (
    <div data-testid="finance-expense-view" className="space-y-4">
      {/* Sub-navigation within Expense workspace */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200 w-fit max-w-full overflow-x-auto">
        <button
          type="button"
          data-testid="expense-sub-ledger"
          onClick={() => setSubSection('ledger')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            subSection === 'ledger' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Receipt className="w-3.5 h-3.5" />
          <span>{zh ? '支出记录' : 'Kniha výdavkov'}</span>
        </button>
        <button
          type="button"
          data-testid="expense-sub-payment-order"
          onClick={() => setSubSection('payment_order')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            subSection === 'payment_order' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          <span>{zh ? '工资单识别录入' : 'Import výplatných dokladov a hromadných platieb'}</span>
        </button>
        <button
          type="button"
          data-testid="expense-sub-dict"
          onClick={() => setSubSection('dict')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            subSection === 'dict' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          <span>{zh ? '档案库' : 'Databáza'}</span>
        </button>
      </div>

      {subSection === 'ledger' && (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
              <div className="text-xs text-slate-500">{zh ? '筛选期支出总额' : 'Celkové výdavky'}</div>
              <div
                data-testid="expense-kpi-total"
                className="mt-1 text-lg sm:text-xl font-bold text-slate-900 font-mono-numbers"
              >
                {formatEur(kpis.total)}
              </div>
              <div className="mt-1 text-sm text-slate-500">
                {expenses.length} {zh ? '笔单据' : 'dokladov'}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
              <div className="text-xs text-slate-500">{zh ? '不含税金额 / 支出增值税' : 'Základ / Vstupná DPH'}</div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-slate-900 font-mono-numbers">
                {formatEur(kpis.net)}
              </div>
              <div className="mt-1 text-sm text-slate-500 font-mono-numbers">
                {zh ? 'VAT' : 'DPH'}: {formatEur(kpis.vat)}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
              <div className="text-xs text-slate-500">{zh ? '已付金额' : 'Uhradené'}</div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-emerald-700 font-mono-numbers">
                {formatEur(kpis.paid)}
              </div>
              <div className="mt-1 text-sm text-slate-500">{zh ? '已完成核销结算' : 'Zúčtované výdavky'}</div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
              <div className="text-xs text-slate-500">{zh ? '待付 / 逾期账款' : 'Neuhradené / Po splatnosti'}</div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-amber-700 font-mono-numbers">
                {formatEur(kpis.unpaid)}
              </div>
              <div className="mt-1 text-sm text-rose-600 font-mono-numbers">
                {zh ? '其中逾期' : 'Po splatnosti'}: {formatEur(kpis.overdue)}
              </div>
            </div>
          </div>

          {/* Filter & Add Expense Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedQ(searchInput);
            }}
            className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label={zh ? '开始日期' : 'Dátum od'}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono-numbers bg-white text-slate-900"
              />
              <input
                type="date"
                aria-label={zh ? '结束日期' : 'Dátum do'}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono-numbers bg-white text-slate-900"
              />
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 border border-slate-200">
                <button
                  type="button"
                  data-testid="expense-preset-month"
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
                <button
                  type="button"
                  data-testid="expense-preset-year"
                  onClick={() => {
                    const r = getFinanceDatePresetRange('year');
                    setFrom(r.from);
                    setTo(r.to);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap ${
                    isThisYear ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {zh ? '本年' : 'Tento rok'}
                </button>
              </div>
              <select
                aria-label={zh ? '支出类型筛选' : 'Filtrovať podľa typu výdavku'}
                value={filterTypeId}
                onChange={(e) => setFilterTypeId(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-800"
              >
                <option value="">{zh ? '全部支出类型' : 'Všetky typy'}</option>
                {expenseTypes.map((et) => (
                  <option key={et.id} value={et.id}>
                    {et.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={zh ? '付款状态筛选' : 'Filtrovať podľa stavu úhrady'}
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-800"
              >
                <option value="">{zh ? '全部付款状态' : 'Všetky stavy'}</option>
                <option value="paid">{zh ? '已付款' : 'Uhradené'}</option>
                <option value="unpaid">{zh ? '待付款' : 'Neuhradené'}</option>
                <option value="overdue">{zh ? '已逾期' : 'Po splatnosti'}</option>
              </select>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={zh ? '发票号 / 公司 / 备注...' : 'Č. faktúry / firma...'}
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-900 w-44"
                />
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0"
              >
                {zh ? '筛选' : 'Filtrovať'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFrom('');
                  setTo('');
                  setFilterTypeId('');
                  setFilterStatus('');
                  setSearchInput('');
                  setAppliedQ('');
                }}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{zh ? '重置' : 'Reset'}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="add-expense-btn"
              onClick={openCreateExpense}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '登记支出' : 'Pridať výdavok'}</span>
            </button>
          </form>

          {/* Expense Table */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>{zh ? '正在读取支出记录…' : 'Načítavajú sa výdavky...'}</span>
              </div>
            ) : errorMsg ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-xs text-rose-600">{errorMsg}</p>
                <button
                  type="button"
                  onClick={loadExpensesAndDicts}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold"
                >
                  {zh ? '重试' : 'Skúsiť znova'}
                </button>
              </div>
            ) : expenses.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <Receipt className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-800">
                    {zh ? '暂无符合条件的支出记录' : 'Žiadne záznamy výdavkov'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {zh ? '录入进货发票、房租水电、工资或保险支出后，系统自动计算 VAT 并跟踪到期状态。' : 'Zaevidujte faktúry, nájomné alebo mzdy.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openCreateExpense}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{zh ? '登记第一笔支出' : 'Pridať prvý výdavok'}</span>
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-sm font-semibold text-slate-600">
                      <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '开票日期' : 'Dátum'}</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '公司名称 / 类型' : 'Firma / Typ'}</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '发票号码' : 'Č. faktúry'}</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '不含税金额' : 'Základ'}</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? 'VAT' : 'DPH'}</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '含税总额' : 'Spolu'}</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '方式 / 到期' : 'Platba / Splatnosť'}</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '状态' : 'Stav'}</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '操作' : 'Akcie'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {expenses.map((row) => {
                      const st = payStatusMeta(row);
                      const counterparty = row.invoice_company_name || row.insurance_company_name || '';
                      return (
                        <tr key={row.id} data-testid={`expense-row-${row.id}`} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono-numbers font-medium text-slate-900 whitespace-nowrap">
                            {formatDisplayDate(row.invoice_date, lang)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900">
                              {counterparty || row.expense_type_name || (zh ? '未分类支出' : 'Nezaradené')}
                            </div>
                            <div className="text-sm text-slate-500 truncate max-w-[190px]">
                              {counterparty && row.expense_type_name ? row.expense_type_name : ''}
                              {counterparty && row.expense_type_name && row.note ? ' · ' : ''}
                              {row.note || ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-numbers text-slate-700 whitespace-nowrap">
                            {row.invoice_no || '-'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-numbers text-slate-700 whitespace-nowrap">
                            {formatEur(row.net_amount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-numbers text-slate-500 whitespace-nowrap">
                            {formatEur(row.vat_amount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-numbers font-bold text-slate-900 whitespace-nowrap">
                            {formatEur(row.total_amount)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="text-slate-700">{payMethodLabel(row.pay_method)}</div>
                            <div className="text-sm font-mono-numbers text-slate-500">{formatDisplayDate(row.due_date || '-', lang)}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-sm font-semibold ${st.cls}`}>
                              {st.text}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {row.pay_status !== 'paid' && (
                                <button
                                  type="button"
                                  data-testid={`mark-paid-expense-${row.id}`}
                                  onClick={() => handleMarkPaid(row)}
                                  title={zh ? '标记为已付款' : 'Označiť ako uhradené'}
                                  aria-label={zh ? `标记支出 ${row.invoice_no || row.id} 已付` : `Označiť výdavok ${row.invoice_no || row.id} ako uhradený`}
                                  className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditExpense(row)}
                                aria-label={zh ? `编辑支出 ${row.invoice_no || row.id}` : `Upraviť výdavok ${row.invoice_no || row.id}`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                              >
                                <PencilLine className="w-3.5 h-3.5" />
                              </button>
                              {confirmDeleteExpId === row.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteExpense(row.id)}
                                    className="px-2 py-1 rounded text-sm font-semibold bg-rose-600 text-white"
                                  >
                                    {zh ? '确认' : 'OK'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteExpId(null)}
                                    className="px-2 py-1 rounded text-sm border border-slate-200 text-slate-600"
                                  >
                                    {zh ? '取消' : 'Zrušiť'}
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteExpId(row.id)}
                                  aria-label={zh ? `删除支出 ${row.invoice_no || row.id}` : `Vymazať výdavok ${row.invoice_no || row.id}`}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Sub-section: Payment Order PDF/Excel Import */}
      {subSection === 'payment_order' && (
        <PaymentOrderImportPanel
          employees={employees}
          insuranceCompanies={insuranceCompanies}
          taxTypes={taxTypes}
          onCommitted={loadExpensesAndDicts}
          onGoToLedger={() => setSubSection('ledger')}
        />
      )}

      {/* Sub-section: Master Databases (Employees, Suppliers, Tax Types, Expense Types) */}
      {subSection === 'dict' && (
        <FinanceDatabaseView
          employees={employees}
          invoiceCompanies={invoiceCompanies}
          taxTypes={taxTypes}
          expenseTypes={expenseTypes}
          onRefresh={loadExpensesAndDicts}
        />
      )}

      {/* Add / Edit Expense Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[70] bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="expense-modal-title"
            className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden max-h-[90dvh] flex flex-col"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 id="expense-modal-title" className="text-sm font-bold text-slate-900">
                {editingExpense ? (zh ? '编辑支出单据' : 'Upraviť výdavok') : zh ? '登记支出单据' : 'Nový výdavok'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label={zh ? '关闭弹窗' : 'Zatvoriť okno'}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveExpense} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '公司名称' : 'Názov firmy'}
                  </span>
                  <input
                    type="text"
                    name="company_name"
                    list="expense-company-options"
                    value={expForm.company_name}
                    onChange={(e) => setExpForm((p) => ({ ...p, company_name: e.target.value }))}
                    placeholder={zh ? '输入或选择公司名称' : 'Zadajte alebo vyberte firmu'}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                  <datalist id="expense-company-options">
                    {invoiceCompanies.map((ic) => (
                      <option key={ic.id} value={ic.name} />
                    ))}
                  </datalist>
                </label>

                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '发票号码' : 'Číslo faktúry'}
                  </span>
                  <input
                    type="text"
                    name="invoice_no"
                    value={expForm.invoice_no}
                    onChange={(e) => setExpForm((p) => ({ ...p, invoice_no: e.target.value }))}
                    placeholder="INV-2026-001"
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '开票日期' : 'Dátum vystavenia'}
                  </span>
                  <input
                    type="date"
                    name="invoice_date"
                    value={expForm.invoice_date}
                    onChange={(e) => handleInvoiceDateChange(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>

                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '到期日期（默认等于开票日期）' : 'Dátum splatnosti'}
                  </span>
                  <input
                    type="date"
                    name="due_date"
                    value={expForm.due_date}
                    onChange={(e) =>
                      setExpForm((p) => ({
                        ...p,
                        due_date: e.target.value,
                        dueDateTouched: e.target.value !== p.invoice_date,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '增值税税率 (%)' : 'DPH %'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="vat_rate"
                    value={expForm.vat_rate}
                    onChange={(e) => handleVatRateChange(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '不含税金额' : 'Základ EUR'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="net_amount"
                    value={expForm.net_amount}
                    onChange={(e) => handleNetChange(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '增值税金额（自动计算）' : 'DPH EUR (auto)'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="vat_amount"
                    value={expForm.vat_amount}
                    onChange={(e) => {
                      const v = Number(e.target.value || 0);
                      const n = Number(expForm.net_amount || 0);
                      setExpForm((p) => ({
                        ...p,
                        vat_amount: e.target.value,
                        total_amount: String(roundCurrency(n + v)),
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '含税总额' : 'Spolu s DPH'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="total_amount"
                    value={expForm.total_amount}
                    onChange={(e) => handleTotalChange(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-numbers font-bold rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '付款方式' : 'Spôsob platby'}
                  </span>
                  <select
                    name="pay_method"
                    value={expForm.pay_method}
                    onChange={(e) => setExpForm((p) => ({ ...p, pay_method: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="bank">{zh ? '银行转账' : 'Prevod'}</option>
                    <option value="cash">{zh ? '现金' : 'Hotovosť'}</option>
                    <option value="card">{zh ? '刷卡' : 'Karta'}</option>
                    <option value="other">{zh ? '其他' : 'Iné'}</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '付款状态' : 'Stav úhrady'}
                  </span>
                  <select
                    name="pay_status"
                    value={expForm.pay_status}
                    onChange={(e) => setExpForm((p) => ({ ...p, pay_status: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="unpaid">{zh ? '待付款' : 'Neuhradené'}</option>
                    <option value="paid">{zh ? '已付款' : 'Uhradené'}</option>
                    <option value="overdue">{zh ? '已逾期' : 'Po splatnosti'}</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-sm font-semibold text-slate-700 mb-1">
                    {zh ? '支出类型（可选）' : 'Typ výdavku'}
                  </span>
                  <select
                    name="expense_type_id"
                    value={expForm.expense_type_id}
                    onChange={(e) => setExpForm((p) => ({ ...p, expense_type_id: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="">{zh ? '-- 选择支出类型 --' : '-- Vyberte typ --'}</option>
                    {expenseTypes.map((et) => (
                      <option key={et.id} value={et.id}>
                        {et.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="block text-sm font-semibold text-slate-700 mb-1">
                  {zh ? '备注' : 'Poznámka'}
                </span>
                <input
                  type="text"
                  name="note"
                  value={expForm.note}
                  onChange={(e) => setExpForm((p) => ({ ...p, note: e.target.value }))}
                  placeholder={zh ? '费用说明、凭证号等' : 'Popis výdavku'}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
                />
              </label>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                >
                  {zh ? '取消' : 'Zrušiť'}
                </button>
                <button
                  type="submit"
                  data-testid="expense-submit-btn"
                  disabled={savingExp}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingExp && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{zh ? '保存' : 'Uložiť'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
