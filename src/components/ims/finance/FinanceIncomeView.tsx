import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  PencilLine,
  Trash2,
  RotateCcw,
  X,
  Loader2,
  Banknote,
} from 'lucide-react';
import { useIms } from '../../../context/ImsContext';
import { formatEur } from '../../../utils/imsApi';
import {
  computeIncomeVat,
  getFinanceDatePresetRange,
  getIncomeTotal,
  roundCurrency,
} from '../../../modules/finance/calculations';
import type { IncomeRecord } from '../../../modules/finance/types';

function getTodayIso(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getMonthStartIso(): string {
  const today = getTodayIso();
  return `${today.slice(0, 7)}-01`;
}

interface IncomeFormState {
  txn_date: string;
  cash_amount: string;
  card_amount: string;
  public_revenue: string;
  vat_rate: string;
}

const EMPTY_FORM = (): IncomeFormState => ({
  txn_date: getTodayIso(),
  cash_amount: '0',
  card_amount: '0',
  public_revenue: '0',
  vat_rate: '23',
});

export const FinanceIncomeView: React.FC = () => {
  const { lang, apiCall, showToast } = useIms();
  const zh = lang === 'zh';

  const [from, setFrom] = useState(getMonthStartIso);
  const [to, setTo] = useState(getTodayIso);

  const monthRange = getFinanceDatePresetRange('month');
  const yearRange = getFinanceDatePresetRange('year');
  const isThisMonth = from === monthRange.from && to === monthRange.to;
  const isThisYear = from === yearRange.from && to === yearRange.to;

  const [rows, setRows] = useState<IncomeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<IncomeRecord | null>(null);
  const [form, setForm] = useState<IncomeFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteInModal, setConfirmDeleteInModal] = useState(false);

  const loadIncome = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      const res = await apiCall<{ rows: IncomeRecord[] }>(`/api/finance/income?${p.toString()}`);
      setRows(res.rows);
    } catch (err: any) {
      setErrorMsg(err?.message || (zh ? '加载收入数据失败' : 'Nepodarilo sa načítať príjmy'));
    } finally {
      setLoading(false);
    }
  }, [from, to, apiCall, zh]);

  useEffect(() => {
    loadIncome();
  }, [loadIncome]);

  const kpis = useMemo(() => {
    let cash = 0;
    let card = 0;
    let pub = 0;
    let vat = 0;
    for (const r of rows) {
      cash += r.cash_amount || 0;
      card += r.card_amount || 0;
      pub += r.public_revenue || 0;
      vat += r.vat_amount || 0;
    }
    return {
      cash: roundCurrency(cash),
      card: roundCurrency(card),
      pub: roundCurrency(pub),
      vat: roundCurrency(vat),
      total: roundCurrency(cash + card),
    };
  }, [rows]);

  const openCreateModal = () => {
    setEditingRow(null);
    setConfirmDeleteInModal(false);
    setForm(EMPTY_FORM());
    setIsModalOpen(true);
  };

  const openEditModal = (row: IncomeRecord) => {
    setEditingRow(row);
    setConfirmDeleteInModal(false);
    setForm({
      txn_date: row.txn_date,
      cash_amount: String(row.cash_amount),
      card_amount: String(row.card_amount),
      public_revenue: String(row.public_revenue),
      vat_rate: String(roundCurrency((row.vat_rate || 0) * 100)),
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const publicRevenue = Number(form.public_revenue || 0);
      const vatRate = (Number(form.vat_rate || 0) || 0) / 100;
      const payload = {
        txn_date: form.txn_date,
        cash_amount: Number(form.cash_amount || 0),
        card_amount: Number(form.card_amount || 0),
        public_revenue: publicRevenue,
        vat_rate: vatRate,
        vat_amount: computeIncomeVat(publicRevenue, vatRate),
      };
      if (editingRow) {
        await apiCall(`/api/finance/income/${editingRow.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(zh ? '收入记录已更新' : 'Príjem bol aktualizovaný', 'success');
      } else {
        await apiCall('/api/finance/income', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast(zh ? '收入记录已登记' : 'Príjem bol zaevidovaný', 'success');
      }
      setIsModalOpen(false);
      await loadIncome();
    } catch (err: any) {
      showToast(err?.message || (zh ? '保存失败' : 'Uloženie zlyhalo'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteEditingRow = async () => {
    if (!editingRow) return;
    setDeleting(true);
    try {
      await apiCall(`/api/finance/income/${editingRow.id}`, { method: 'DELETE' });
      setConfirmDeleteInModal(false);
      setIsModalOpen(false);
      setEditingRow(null);
      showToast(zh ? '收入记录已删除' : 'Záznam odstránený', 'success');
      await loadIncome();
    } catch (err: any) {
      showToast(err?.message || (zh ? '删除失败' : 'Vymazanie zlyhalo'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div data-testid="finance-income-view" className="space-y-4">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
          <div className="text-xs text-slate-500">{zh ? '筛选期总收入' : 'Celkové príjmy'}</div>
          <div
            data-testid="income-kpi-total"
            className="mt-1 text-lg sm:text-xl font-bold text-slate-900 font-mono-numbers"
          >
            {formatEur(kpis.total)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {rows.length} {zh ? '笔记录' : 'záznamov'}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
          <div className="text-xs text-slate-500">{zh ? '现金收入 (Cash)' : 'Hotovosť'}</div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-emerald-700 font-mono-numbers">
            {formatEur(kpis.cash)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">{zh ? '收银台现金收款' : 'Pokladničná hotovosť'}</div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
          <div className="text-xs text-slate-500">{zh ? '刷卡收入 (Card)' : 'Karta / POS'}</div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-indigo-700 font-mono-numbers">
            {formatEur(kpis.card)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">{zh ? 'POS 刷卡与电子支付' : 'Platobný terminál'}</div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4">
          <div className="text-xs text-slate-500">{zh ? '对公收入 / 销项 VAT' : 'Verejný príjem / DPH'}</div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-slate-900 font-mono-numbers">
            {formatEur(kpis.pub)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono-numbers">
            VAT: {formatEur(kpis.vat)}
          </div>
        </div>
      </div>

      {/* Filter & Primary Action Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadIncome();
        }}
        className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3"
      >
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
              data-testid="income-preset-month"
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
              data-testid="income-preset-year"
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
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{zh ? '全部' : 'Všetko'}</span>
          </button>
        </div>

        <button
          type="button"
          data-testid="add-income-btn"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{zh ? '登记收入' : 'Pridať príjem'}</span>
        </button>
      </form>

      {/* Income Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
            <span>{zh ? '正在加载收入流水...' : 'Načítavajú sa príjmy...'}</span>
          </div>
        ) : errorMsg ? (
          <div className="p-8 text-center space-y-2">
            <p className="text-xs text-rose-600 font-medium">{errorMsg}</p>
            <button
              type="button"
              onClick={loadIncome}
              className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {zh ? '重试' : 'Skúsiť znova'}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Banknote className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-800">
                {zh ? '当前区间暂无收入记录' : 'Žiadne záznamy príjmov'}
              </p>
              <p className="text-xs text-slate-500">
                {zh ? '登记每日现金、刷卡与对公营收后，将自动汇总至收支报表。' : 'Zaevidujte denné tržby v hotovosti, kartou alebo prevodom.'}
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '登记第一笔收入' : 'Zaevidovať prvý príjem'}</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-600">
                  <th className="py-2.5 px-3 whitespace-nowrap">{zh ? '交易日期' : 'Dátum'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '现金收入' : 'Hotovosť'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '刷卡收入' : 'Karta'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '对公收入' : 'Verejný príjem'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '合计收入' : 'Spolu'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? 'VAT 税额' : 'DPH EUR'}</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">{zh ? '操作' : 'Akcie'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {rows.map((row) => (
                  <tr key={row.id} data-testid={`income-row-${row.id}`} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono-numbers font-medium text-slate-900 whitespace-nowrap">
                      {row.txn_date}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-numbers text-emerald-700 whitespace-nowrap">
                      {formatEur(row.cash_amount)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-numbers text-indigo-700 whitespace-nowrap">
                      {formatEur(row.card_amount)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-numbers text-slate-700 whitespace-nowrap">
                      {formatEur(row.public_revenue)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-numbers font-bold text-slate-900 whitespace-nowrap">
                      {formatEur(getIncomeTotal(row))}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-numbers text-slate-700 whitespace-nowrap">
                      {formatEur(row.vat_amount)}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEditModal(row)}
                        aria-label={`编辑收入 ${row.txn_date}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                      >
                        <PencilLine className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Income Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[70] bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="income-modal-title"
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 id="income-modal-title" className="text-sm font-bold text-slate-900">
                {editingRow ? (zh ? '编辑收入记录' : 'Upraviť príjem') : zh ? '登记每日收入' : 'Nový záznam príjmu'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="关闭弹窗"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {zh ? '交易日期 (txn_date)' : 'Dátum (txn_date)'}
                  </span>
                  <input
                    type="date"
                    name="txn_date"
                    value={form.txn_date}
                    onChange={(e) => setForm((p) => ({ ...p, txn_date: e.target.value }))}
                    required
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>

                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {zh ? 'VAT 税率 % (vat_rate)' : 'Sadzba DPH %'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    name="vat_rate"
                    value={form.vat_rate}
                    onChange={(e) => setForm((p) => ({ ...p, vat_rate: e.target.value }))}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {zh ? '现金收入 EUR' : 'Hotovosť EUR'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="cash_amount"
                    value={form.cash_amount}
                    onChange={(e) => setForm((p) => ({ ...p, cash_amount: e.target.value }))}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>

                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {zh ? '刷卡收入 EUR' : 'Karta EUR'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="card_amount"
                    value={form.card_amount}
                    onChange={(e) => setForm((p) => ({ ...p, card_amount: e.target.value }))}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>

                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {zh ? '对公收入 EUR' : 'Verejný príjem EUR'}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="public_revenue"
                    value={form.public_revenue}
                    onChange={(e) => setForm((p) => ({ ...p, public_revenue: e.target.value }))}
                    className="w-full px-3 py-2 text-xs font-mono-numbers rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </label>
              </div>

              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <div>
                  {editingRow && (
                    confirmDeleteInModal ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="income-modal-confirm-delete-btn"
                          disabled={deleting || saving}
                          onClick={handleDeleteEditingRow}
                          className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>{zh ? '确认删除' : 'Potvrdiť vymazanie'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => setConfirmDeleteInModal(false)}
                          className="px-2.5 py-2 rounded-lg text-xs font-medium border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        >
                          {zh ? '取消' : 'Zrušiť'}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        data-testid="income-modal-delete-btn"
                        disabled={saving}
                        onClick={() => setConfirmDeleteInModal(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{zh ? '删除' : 'Vymazať'}</span>
                      </button>
                    )
                  )}
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={saving || deleting}
                    onClick={() => setIsModalOpen(false)}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  >
                    {zh ? '取消' : 'Zrušiť'}
                  </button>
                  <button
                    type="submit"
                    data-testid="income-submit-btn"
                    disabled={saving || deleting}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{zh ? '保存' : 'Uložiť'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
