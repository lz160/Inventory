import React, { useState } from 'react';
import {
  Users,
  Building2,
  Landmark,
  Tags,
  Plus,
  PencilLine,
  Trash2,
  Check,
  X,
  Database,
  CirclePause,
  CirclePlay,
} from 'lucide-react';
import { formatDisplayDate } from '../formatDisplay';
import { useIms } from '../../../context/ImsContext';
import { roundCurrency } from '../../../modules/finance/calculations';
import type {
  EmployeeRecord,
  ExpenseTypeRecord,
  InvoiceCompanyRecord,
  TaxTypeRecord,
} from '../../../modules/finance/types';

type DbSectionFilter = 'all' | 'employees' | 'suppliers' | 'tax_types' | 'expense_types';

interface FinanceDatabaseViewProps {
  employees: EmployeeRecord[];
  invoiceCompanies: InvoiceCompanyRecord[];
  taxTypes: TaxTypeRecord[];
  expenseTypes: ExpenseTypeRecord[];
  onRefresh: () => Promise<void>;
}

export const FinanceDatabaseView: React.FC<FinanceDatabaseViewProps> = ({
  employees,
  invoiceCompanies,
  taxTypes,
  expenseTypes,
  onRefresh,
}) => {
  const { lang, apiCall, showToast } = useIms();
  const zh = lang === 'zh';

  const [activeFilter, setActiveFilter] = useState<DbSectionFilter>('all');

  // ===== 1. 人事 (Employees) =====
  const [empCreate, setEmpCreate] = useState({
    name: '',
    position: '',
    phone: '',
    start_date: '',
    note: '',
  });
  const [editingEmpId, setEditingEmpId] = useState<number | null>(null);
  const [empEdit, setEmpEdit] = useState({
    name: '',
    position: '',
    phone: '',
    start_date: '',
    note: '',
  });
  const [changingEmployeeStatus, setChangingEmployeeStatus] = useState(false);

  // ===== 2. 供应商 (Invoice Companies) =====
  const [supCreate, setSupCreate] = useState({
    name: '',
    tax_id: '',
    contact: '',
    payment_term: '14',
    note: '',
  });
  const [editingSupId, setEditingSupId] = useState<number | null>(null);
  const [supEdit, setSupEdit] = useState({
    name: '',
    tax_id: '',
    contact: '',
    payment_term: '14',
    note: '',
  });
  const [confirmDelSupId, setConfirmDelSupId] = useState<number | null>(null);

  // ===== 3. 税务种类 (Tax Types) =====
  const [taxCreate, setTaxCreate] = useState({
    name: '',
    code: '',
    default_rate: '0',
    keywords: '',
    note: '',
  });
  const [editingTaxId, setEditingTaxId] = useState<number | null>(null);
  const [taxEdit, setTaxEdit] = useState({
    name: '',
    code: '',
    default_rate: '0',
    keywords: '',
    note: '',
  });
  const [confirmDelTaxId, setConfirmDelTaxId] = useState<number | null>(null);

  // ===== 4. 支出类型 (Expense Types) =====
  const [etCreate, setEtCreate] = useState({
    name: '',
  });
  const [editingEtId, setEditingEtId] = useState<number | null>(null);
  const [etEdit, setEtEdit] = useState({
    name: '',
  });
  const [confirmDelEtId, setConfirmDelEtId] = useState<number | null>(null);

  // Handlers: Employees
  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiCall('/api/finance/employees', {
        method: 'POST',
        body: JSON.stringify(empCreate),
      });
      setEmpCreate({ name: '', position: '', phone: '', start_date: '', note: '' });
      showToast(zh ? '员工档案已创建' : 'Zamestnanec bol pridaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '创建员工失败' : 'Nepodarilo sa pridať'), 'error');
    }
  };

  const handleSaveEmployee = async (id: number) => {
    try {
      await apiCall(`/api/finance/employees/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(empEdit),
      });
      setEditingEmpId(null);
      showToast(zh ? '员工档案已更新' : 'Zamestnanec bol aktualizovaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '更新员工失败' : 'Úprava zlyhala'), 'error');
    }
  };

  const handleEmployeeStatus = async (employee: EmployeeRecord) => {
    const active = employee.is_active === 0;
    setChangingEmployeeStatus(true);
    try {
      await apiCall(`/api/finance/employees/${employee.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      showToast(active ? (zh ? '员工档案已启用' : 'Zamestnanec bol aktivovaný')
        : (zh ? '员工档案已停用' : 'Zamestnanec bol deaktivovaný'), 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '员工状态更新失败' : 'Nepodarilo sa zmeniť stav zamestnanca'), 'error');
    } finally {
      setChangingEmployeeStatus(false);
    }
  };

  // Handlers: Suppliers
  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiCall('/api/finance/invoice-companies', {
        method: 'POST',
        body: JSON.stringify({
          ...supCreate,
          payment_term: Number(supCreate.payment_term || 0) || 0,
        }),
      });
      setSupCreate({ name: '', tax_id: '', contact: '', payment_term: '14', note: '' });
      showToast(zh ? '供应商已创建' : 'Dodávateľ bol pridaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '创建供应商失败' : 'Nepodarilo sa pridať'), 'error');
    }
  };

  const handleSaveSupplier = async (id: number) => {
    try {
      await apiCall(`/api/finance/invoice-companies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...supEdit,
          payment_term: Number(supEdit.payment_term || 0) || 0,
        }),
      });
      setEditingSupId(null);
      showToast(zh ? '供应商信息已更新' : 'Dodávateľ bol aktualizovaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '更新供应商失败' : 'Úprava zlyhala'), 'error');
    }
  };

  const handleDeleteSupplier = async (id: number) => {
    try {
      await apiCall(`/api/finance/invoice-companies/${id}`, { method: 'DELETE' });
      setConfirmDelSupId(null);
      showToast(zh ? '供应商已删除' : 'Dodávateľ bol odstránený', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '删除失败' : 'Odstránenie zlyhalo'), 'error');
    }
  };

  // Handlers: Tax Types
  const handleCreateTaxType = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiCall('/api/finance/tax-types', {
        method: 'POST',
        body: JSON.stringify({
          ...taxCreate,
          default_rate: (Number(taxCreate.default_rate || 0) || 0) / 100,
        }),
      });
      setTaxCreate({ name: '', code: '', default_rate: '0', keywords: '', note: '' });
      showToast(zh ? '税务种类已创建' : 'Typ dane bol pridaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '创建税种失败' : 'Nepodarilo sa pridať'), 'error');
    }
  };

  const handleSaveTaxType = async (id: number) => {
    try {
      await apiCall(`/api/finance/tax-types/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...taxEdit,
          default_rate: (Number(taxEdit.default_rate || 0) || 0) / 100,
        }),
      });
      setEditingTaxId(null);
      showToast(zh ? '税务种类已更新' : 'Typ dane bol aktualizovaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '更新税种失败' : 'Úprava zlyhala'), 'error');
    }
  };

  const handleDeleteTaxType = async (id: number) => {
    try {
      await apiCall(`/api/finance/tax-types/${id}`, { method: 'DELETE' });
      setConfirmDelTaxId(null);
      showToast(zh ? '税务种类已删除' : 'Typ dane bol odstránený', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '删除失败' : 'Odstránenie zlyhalo'), 'error');
    }
  };

  // Handlers: Expense Types
  const handleCreateExpenseType = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiCall('/api/finance/expense-types', {
        method: 'POST',
        body: JSON.stringify({
          name: etCreate.name,
        }),
      });
      setEtCreate({ name: '' });
      showToast(zh ? '支出类型已创建' : 'Typ výdavku bol pridaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '创建支出类型失败' : 'Nepodarilo sa pridať'), 'error');
    }
  };

  const handleSaveExpenseType = async (id: number) => {
    try {
      await apiCall(`/api/finance/expense-types/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: etEdit.name,
        }),
      });
      setEditingEtId(null);
      showToast(zh ? '支出类型已更新' : 'Typ výdavku bol aktualizovaný', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '更新支出类型失败' : 'Úprava zlyhala'), 'error');
    }
  };

  const handleDeleteExpenseType = async (id: number) => {
    try {
      await apiCall(`/api/finance/expense-types/${id}`, { method: 'DELETE' });
      setConfirmDelEtId(null);
      showToast(zh ? '支出类型已删除' : 'Typ výdavku bol odstránený', 'success');
      await onRefresh();
    } catch (err: any) {
      showToast(err?.message || (zh ? '删除失败' : 'Odstránenie zlyhalo'), 'error');
    }
  };

  const showEmployees = activeFilter === 'all' || activeFilter === 'employees';
  const showSuppliers = activeFilter === 'all' || activeFilter === 'suppliers';
  const showTaxTypes = activeFilter === 'all' || activeFilter === 'tax_types';
  const showExpenseTypes = activeFilter === 'all' || activeFilter === 'expense_types';

  return (
    <div data-testid="finance-database-view" className="space-y-5">
      {/* Database Switcher Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Database className="w-4 h-4 text-indigo-600 shrink-0" />
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {zh ? '财务资料' : 'Databázy zamestnancov, dodávateľov, daní a typov'}
            </h3>
            <p className="text-sm text-slate-500">
              {zh
                ? '管理员工、供应商、税种和支出类型。这些资料会用于登记支出和识别工资单。'
                : 'Zobrazenie, pridávanie a úprava základných databáz pre výdavky a hromadné príkazy.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
          <button
            type="button"
            data-testid="db-filter-all"
            onClick={() => setActiveFilter('all')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              activeFilter === 'all' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {zh ? '全部' : 'Všetko'}
          </button>
          <button
            type="button"
            data-testid="db-filter-employees"
            onClick={() => setActiveFilter('employees')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              activeFilter === 'employees' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {zh ? `人事 (${employees.length})` : `Zamestnanci (${employees.length})`}
          </button>
          <button
            type="button"
            data-testid="db-filter-suppliers"
            onClick={() => setActiveFilter('suppliers')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              activeFilter === 'suppliers' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {zh ? `供应商 (${invoiceCompanies.length})` : `Dodávatelia (${invoiceCompanies.length})`}
          </button>
          <button
            type="button"
            data-testid="db-filter-tax-types"
            onClick={() => setActiveFilter('tax_types')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              activeFilter === 'tax_types' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {zh ? `税务种类 (${taxTypes.length})` : `Dane (${taxTypes.length})`}
          </button>
          <button
            type="button"
            data-testid="db-filter-expense-types"
            onClick={() => setActiveFilter('expense_types')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              activeFilter === 'expense_types' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {zh ? `支出类型 (${expenseTypes.length})` : `Výdavky (${expenseTypes.length})`}
          </button>
        </div>
      </div>

      {/* 1. 人事数据库 (employees) */}
      {showEmployees && (
        <section data-testid="db-section-employees" className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-600" />
              <h4 className="text-sm font-bold text-slate-900">
                {zh ? '人事数据库 (employees)' : 'Databáza zamestnancov'}
              </h4>
              <span className="text-xs font-mono-numbers text-slate-500">({employees.length})</span>
            </div>
          </div>

          <form onSubmit={handleCreateEmployee} className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <input
              type="text"
              required
              data-testid="emp-create-name"
              placeholder={zh ? '员工姓名 *' : 'Meno zamestnanca *'}
              value={empCreate.name}
              onChange={(e) => setEmpCreate((p) => ({ ...p, name: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="emp-create-position"
              placeholder={zh ? '职位（如店长/店员）' : 'Pozícia'}
              value={empCreate.position}
              onChange={(e) => setEmpCreate((p) => ({ ...p, position: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="emp-create-phone"
              placeholder={zh ? '联系电话' : 'Telefón'}
              value={empCreate.phone}
              onChange={(e) => setEmpCreate((p) => ({ ...p, phone: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="date"
              data-testid="emp-create-start-date"
              aria-label={zh ? '入职日期' : 'Dátum nástupu'}
              value={empCreate.start_date}
              onChange={(e) => setEmpCreate((p) => ({ ...p, start_date: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="emp-create-note"
              placeholder={zh ? '备注' : 'Poznámka'}
              value={empCreate.note}
              onChange={(e) => setEmpCreate((p) => ({ ...p, note: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <button
              type="submit"
              data-testid="emp-create-submit"
              className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '新增员工' : 'Pridať'}</span>
            </button>
          </form>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '姓名' : 'Meno'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '职位' : 'Pozícia'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '电话' : 'Telefón'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '入职日期' : 'Nástup'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '备注' : 'Poznámka'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right w-28">{zh ? '操作' : 'Akcie'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {employees.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      {zh ? '暂无员工档案' : 'Žiadni zamestnanci'}
                    </td>
                  </tr>
                ) : (
                  employees.map((emp) => {
                    const isEditing = editingEmpId === emp.id;
                    return (
                      <tr key={emp.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {isEditing ? (
                            <input
                              type="text"
                              value={empEdit.name}
                              onChange={(e) => setEmpEdit((p) => ({ ...p, name: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-indigo-400 bg-white"
                            />
                          ) : (
                            <>
                              {emp.name}
                              {emp.is_active === 0 && <span className="ml-2 rounded bg-slate-200 px-2 py-0.5 text-slate-700">
                                {zh ? '已停用' : 'Neaktívny'}
                              </span>}
                            </>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {isEditing ? (
                            <input
                              type="text"
                              value={empEdit.position}
                              onChange={(e) => setEmpEdit((p) => ({ ...p, position: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            emp.position || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono-numbers text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={empEdit.phone}
                              onChange={(e) => setEmpEdit((p) => ({ ...p, phone: e.target.value }))}
                              className="w-full px-2 py-1 text-xs font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            emp.phone || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono-numbers text-slate-600">
                          {isEditing ? (
                            <input
                              type="date"
                              value={empEdit.start_date}
                              onChange={(e) => setEmpEdit((p) => ({ ...p, start_date: e.target.value }))}
                              className="px-2 py-1 text-xs font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            formatDisplayDate(emp.start_date || '-', lang)
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={empEdit.note}
                              onChange={(e) => setEmpEdit((p) => ({ ...p, note: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            emp.note || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveEmployee(emp.id)}
                                aria-label={zh ? `保存员工 ${emp.name}` : `Uložiť zamestnanca ${emp.name}`}
                                className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingEmpId(null)}
                                aria-label={zh ? '取消编辑员工' : 'Zrušiť úpravy zamestnanca'}
                                className="p-1.5 rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEmpId(emp.id);
                                  setEmpEdit({
                                    name: emp.name,
                                    position: emp.position || '',
                                    phone: emp.phone || '',
                                    start_date: emp.start_date || '',
                                    note: emp.note || '',
                                  });
                                }}
                                aria-label={zh ? `编辑员工 ${emp.name}` : `Upraviť zamestnanca ${emp.name}`}
                                className="p-1.5 rounded text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                              >
                                <PencilLine className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={changingEmployeeStatus}
                                onClick={() => void handleEmployeeStatus(emp)}
                                aria-label={emp.is_active === 0
                                  ? (zh ? `启用员工 ${emp.name}` : `Aktivovať zamestnanca ${emp.name}`)
                                  : (zh ? `停用员工 ${emp.name}` : `Deaktivovať zamestnanca ${emp.name}`)}
                                className="p-1.5 rounded text-slate-500 hover:bg-slate-100 hover:text-indigo-700 disabled:opacity-50"
                              >
                                {emp.is_active === 0 ? <CirclePlay className="w-3.5 h-3.5" /> : <CirclePause className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 2. 供应商数据库 (invoice_companies) */}
      {showSuppliers && (
        <section data-testid="db-section-suppliers" className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4 text-indigo-600" />
              <h4 className="text-sm font-bold text-slate-900">
                {zh ? '供应商名单' : 'Databáza dodávateľov'}
              </h4>
              <span className="text-xs font-mono-numbers text-slate-500">({invoiceCompanies.length})</span>
            </div>
          </div>

          <form onSubmit={handleCreateSupplier} className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <input
              type="text"
              required
              data-testid="sup-create-name"
              placeholder={zh ? '供应商 / 公司名称 *' : 'Názov dodávateľa *'}
              value={supCreate.name}
              onChange={(e) => setSupCreate((p) => ({ ...p, name: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="sup-create-tax-id"
              placeholder={zh ? '税号 (DIČ / IČ DPH)' : 'DIČ / IČ DPH'}
              value={supCreate.tax_id}
              onChange={(e) => setSupCreate((p) => ({ ...p, tax_id: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="sup-create-contact"
              placeholder={zh ? '联系方式' : 'Kontakt'}
              value={supCreate.contact}
              onChange={(e) => setSupCreate((p) => ({ ...p, contact: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="number"
              min="0"
              data-testid="sup-create-payment-term"
              placeholder={zh ? '账期(天)' : 'Splatnosť (dni)'}
              value={supCreate.payment_term}
              onChange={(e) => setSupCreate((p) => ({ ...p, payment_term: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="sup-create-note"
              placeholder={zh ? '备注' : 'Poznámka'}
              value={supCreate.note}
              onChange={(e) => setSupCreate((p) => ({ ...p, note: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <button
              type="submit"
              data-testid="sup-create-submit"
              className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '新增供应商' : 'Pridať'}</span>
            </button>
          </form>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '供应商名称' : 'Názov firmy'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '税号 (DIČ / IČ DPH)' : 'DIČ / IČ DPH'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '联系方式' : 'Kontakt'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right">{zh ? '账期(天)' : 'Splatnosť'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '备注' : 'Poznámka'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right w-28">{zh ? '操作' : 'Akcie'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoiceCompanies.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      {zh ? '暂无供应商记录' : 'Žiadni dodávatelia'}
                    </td>
                  </tr>
                ) : (
                  invoiceCompanies.map((c) => {
                    const isEditing = editingSupId === c.id;
                    return (
                      <tr key={c.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {isEditing ? (
                            <input
                              type="text"
                              value={supEdit.name}
                              onChange={(e) => setSupEdit((p) => ({ ...p, name: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-indigo-400 bg-white"
                            />
                          ) : (
                            c.name
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono-numbers text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={supEdit.tax_id}
                              onChange={(e) => setSupEdit((p) => ({ ...p, tax_id: e.target.value }))}
                              className="w-full px-2 py-1 text-xs font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            c.tax_id || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {isEditing ? (
                            <input
                              type="text"
                              value={supEdit.contact}
                              onChange={(e) => setSupEdit((p) => ({ ...p, contact: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            c.contact || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-numbers text-slate-700">
                          {isEditing ? (
                            <input
                              type="number"
                              min="0"
                              value={supEdit.payment_term}
                              onChange={(e) => setSupEdit((p) => ({ ...p, payment_term: e.target.value }))}
                              className="w-20 px-2 py-1 text-xs text-right font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            `${c.payment_term} ${zh ? '天' : 'd'}`
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={supEdit.note}
                              onChange={(e) => setSupEdit((p) => ({ ...p, note: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            c.note || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveSupplier(c.id)}
                                aria-label={zh ? `保存供应商 ${c.name}` : `Uložiť dodávateľa ${c.name}`}
                                className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingSupId(null)}
                                aria-label={zh ? '取消编辑供应商' : 'Zrušiť úpravy dodávateľa'}
                                className="p-1.5 rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : confirmDelSupId === c.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteSupplier(c.id)}
                                className="px-2 py-1 rounded bg-rose-600 text-white text-sm font-semibold"
                              >
                                {zh ? '确认' : 'Áno'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelSupId(null)}
                                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-600 text-sm"
                              >
                                {zh ? '取消' : 'Nie'}
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingSupId(c.id);
                                  setSupEdit({
                                    name: c.name,
                                    tax_id: c.tax_id || '',
                                    contact: c.contact || '',
                                    payment_term: String(c.payment_term ?? 0),
                                    note: c.note || '',
                                  });
                                }}
                                aria-label={zh ? `编辑供应商 ${c.name}` : `Upraviť dodávateľa ${c.name}`}
                                className="p-1.5 rounded text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                              >
                                <PencilLine className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelSupId(c.id)}
                                aria-label={zh ? `删除供应商 ${c.name}` : `Vymazať dodávateľa ${c.name}`}
                                className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 3. 税务种类数据库 (tax_types) */}
      {showTaxTypes && (
        <section data-testid="db-section-tax-types" className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Landmark className="w-4 h-4 text-indigo-600" />
              <h4 className="text-sm font-bold text-slate-900">
                {zh ? '税种' : 'Databáza typov daní'}
              </h4>
              <span className="text-xs font-mono-numbers text-slate-500">({taxTypes.length})</span>
            </div>
          </div>

          <form onSubmit={handleCreateTaxType} className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <input
              type="text"
              required
              data-testid="tax-create-name"
              placeholder={zh ? '税务种类名称 *' : 'Názov dane *'}
              value={taxCreate.name}
              onChange={(e) => setTaxCreate((p) => ({ ...p, name: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="tax-create-code"
              placeholder={zh ? '代码 (如 DPH / PREDDAVOK)' : 'Kód'}
              value={taxCreate.code}
              onChange={(e) => setTaxCreate((p) => ({ ...p, code: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              data-testid="tax-create-rate"
              placeholder={zh ? '默认税率 %' : 'Sadzba %'}
              value={taxCreate.default_rate}
              onChange={(e) => setTaxCreate((p) => ({ ...p, default_rate: e.target.value }))}
              className="px-2.5 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="tax-create-keywords"
              placeholder={zh ? '自动匹配关键词（逗号分隔）' : 'Kľúčové slová'}
              value={taxCreate.keywords}
              onChange={(e) => setTaxCreate((p) => ({ ...p, keywords: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <input
              type="text"
              data-testid="tax-create-note"
              placeholder={zh ? '备注' : 'Poznámka'}
              value={taxCreate.note}
              onChange={(e) => setTaxCreate((p) => ({ ...p, note: e.target.value }))}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900"
            />
            <button
              type="submit"
              data-testid="tax-create-submit"
              className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '新增税种' : 'Pridať'}</span>
            </button>
          </form>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '税务种类' : 'Typ dane'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '代码' : 'Kód'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right">{zh ? '默认税率' : 'Sadzba'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '识别关键词' : 'Kľúčové slová'}</th>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '备注' : 'Poznámka'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right w-28">{zh ? '操作' : 'Akcie'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {taxTypes.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      {zh ? '暂无税务种类' : 'Žiadne typy daní'}
                    </td>
                  </tr>
                ) : (
                  taxTypes.map((tt) => {
                    const isEditing = editingTaxId === tt.id;
                    return (
                      <tr key={tt.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {isEditing ? (
                            <input
                              type="text"
                              value={taxEdit.name}
                              onChange={(e) => setTaxEdit((p) => ({ ...p, name: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-indigo-400 bg-white"
                            />
                          ) : (
                            tt.name
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono-numbers text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={taxEdit.code}
                              onChange={(e) => setTaxEdit((p) => ({ ...p, code: e.target.value }))}
                              className="w-full px-2 py-1 text-xs font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            tt.code || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-numbers text-slate-700">
                          {isEditing ? (
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={taxEdit.default_rate}
                              onChange={(e) => setTaxEdit((p) => ({ ...p, default_rate: e.target.value }))}
                              className="w-20 px-2 py-1 text-xs text-right font-mono-numbers rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            `${roundCurrency((tt.default_rate || 0) * 100)}%`
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono-numbers text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={taxEdit.keywords}
                              onChange={(e) => setTaxEdit((p) => ({ ...p, keywords: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            tt.keywords || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {isEditing ? (
                            <input
                              type="text"
                              value={taxEdit.note}
                              onChange={(e) => setTaxEdit((p) => ({ ...p, note: e.target.value }))}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                            />
                          ) : (
                            tt.note || '-'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveTaxType(tt.id)}
                                aria-label={zh ? `保存税种 ${tt.name}` : `Uložiť typ dane ${tt.name}`}
                                className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingTaxId(null)}
                                aria-label={zh ? '取消编辑税种' : 'Zrušiť úpravy typu dane'}
                                className="p-1.5 rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : confirmDelTaxId === tt.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteTaxType(tt.id)}
                                className="px-2 py-1 rounded bg-rose-600 text-white text-sm font-semibold"
                              >
                                {zh ? '确认' : 'Áno'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelTaxId(null)}
                                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-600 text-sm"
                              >
                                {zh ? '取消' : 'Nie'}
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTaxId(tt.id);
                                  setTaxEdit({
                                    name: tt.name,
                                    code: tt.code || '',
                                    default_rate: String(roundCurrency((tt.default_rate || 0) * 100)),
                                    keywords: tt.keywords || '',
                                    note: tt.note || '',
                                  });
                                }}
                                aria-label={zh ? `编辑税种 ${tt.name}` : `Upraviť typ dane ${tt.name}`}
                                className="p-1.5 rounded text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                              >
                                <PencilLine className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelTaxId(tt.id)}
                                aria-label={zh ? `删除税种 ${tt.name}` : `Vymazať typ dane ${tt.name}`}
                                className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 4. 支出类型数据库 (expense_types) */}
      {showExpenseTypes && (
        <section data-testid="db-section-expense-types" className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Tags className="w-4 h-4 text-indigo-600" />
              <h4 className="text-sm font-bold text-slate-900">
                {zh ? '支出类型' : 'Databáza typov výdavkov'}
              </h4>
              <span className="text-xs font-mono-numbers text-slate-500">({expenseTypes.length})</span>
            </div>
          </div>

          <form onSubmit={handleCreateExpenseType} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              required
              data-testid="et-create-name"
              placeholder={zh ? '支出类型名称 *' : 'Názov typu *'}
              value={etCreate.name}
              onChange={(e) => setEtCreate({ name: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 w-64"
            />
            <button
              type="submit"
              data-testid="et-create-submit"
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '新增类型' : 'Pridať'}</span>
            </button>
          </form>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">{zh ? '支出类型名称' : 'Názov typu'}</th>
                  <th className="px-3 py-2.5 font-semibold text-right w-28">{zh ? '操作' : 'Akcie'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expenseTypes.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-3 py-6 text-center text-slate-500">
                      {zh ? '暂无支出类型' : 'Žiadne typy výdavkov'}
                    </td>
                  </tr>
                ) : (
                  expenseTypes.map((et) => {
                    const isEditing = editingEtId === et.id;
                    return (
                      <tr key={et.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {isEditing ? (
                            <input
                              type="text"
                              value={etEdit.name}
                              onChange={(e) => setEtEdit({ name: e.target.value })}
                              className="w-full max-w-xs px-2 py-1 text-xs rounded border border-indigo-400 bg-white"
                            />
                          ) : (
                            et.name
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveExpenseType(et.id)}
                                aria-label={zh ? `保存支出类型 ${et.name}` : `Uložiť typ výdavku ${et.name}`}
                                className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingEtId(null)}
                                aria-label={zh ? '取消编辑支出类型' : 'Zrušiť úpravy typu výdavku'}
                                className="p-1.5 rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : confirmDelEtId === et.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteExpenseType(et.id)}
                                className="px-2 py-1 rounded bg-rose-600 text-white text-sm font-semibold"
                              >
                                {zh ? '确认' : 'Áno'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelEtId(null)}
                                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-600 text-sm"
                              >
                                {zh ? '取消' : 'Nie'}
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEtId(et.id);
                                  setEtEdit({
                                    name: et.name,
                                  });
                                }}
                                aria-label={zh ? `编辑支出类型 ${et.name}` : `Upraviť typ výdavku ${et.name}`}
                                className="p-1.5 rounded text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                              >
                                <PencilLine className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelEtId(et.id)}
                                aria-label={zh ? `删除支出类型 ${et.name}` : `Vymazať typ výdavku ${et.name}`}
                                className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
