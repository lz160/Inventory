import { ReloadButton } from './ReloadButton';
import React from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Boxes,
  ClipboardCheck,
  CalendarDays,
  FileCheck2,
  Languages,
  LogOut,
  Package,
  PieChart,
  Store,
  TrendingUp,
  Wallet,
  ArrowDownCircle,
  ArrowUpCircle,
} from 'lucide-react';
import { StoreSummary, useIms } from '../../context/ImsContext';

export type ManagerModuleDomain = 'finance' | 'warehouse' | 'leave';

export type ModuleSelectionTarget =
  | { domain: 'leave'; workspace: 'leave' }
  | { domain: 'finance'; workspace: 'finance'; financeView: 'summary' | 'income' | 'expense' }
  | { domain: 'finance'; workspace: 'sales' }
  | { domain: 'warehouse'; workspace: 'receiving'; activeView: 'orders' | 'report' }
  | { domain: 'warehouse'; workspace: 'inventory' | 'stocktake' };

interface ModuleSelectScreenProps {
  currentStore: StoreSummary;
  onSelect: (target: ModuleSelectionTarget) => void;
  onOpenAdmin?: () => void;
}

export const ModuleSelectScreen: React.FC<ModuleSelectScreenProps> = ({
  currentStore,
  onSelect,
  onOpenAdmin,
}) => {
  const { lang, toggleLang, t, user, hasPerm, selectStore, logout } = useIms();
  const zh = lang === 'zh';

  if (!user) return null;

  const canLeave = hasPerm('leave');
  const canAttendance = hasPerm('attendance');
  const canFinance = hasPerm('finance');
  const canSales = hasPerm('sales');
  const hasFinanceDomain = canFinance || canSales;

  const canReceiving = hasPerm('receiving');
  const canInventory = hasPerm('inventory');
  const canStocktake = hasPerm('stocktake');
  const hasWarehouseDomain = canReceiving || canInventory || canStocktake;

  const financeItems: Array<{
    key: string;
    label: string;
    detail: string;
    icon: React.ReactNode;
    visible: boolean;
    target: ModuleSelectionTarget;
  }> = [
    {
      key: 'summary',
      label: zh ? '收支总览' : 'Finančný súhrn',
      detail: zh ? '净现金流、VAT 净额与应付/逾期总览' : 'Čistý peňažný tok, DPH a záväzky',
      icon: <PieChart className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canFinance,
      target: { domain: 'finance', workspace: 'finance', financeView: 'summary' },
    },
    {
      key: 'income',
      label: zh ? '收入' : 'Príjmy',
      detail: zh ? '登记现金、刷卡、对公收入，查看增值税。' : 'Platby v hotovosti, kartou a na firemný účet',
      icon: <ArrowDownCircle className="w-4 h-4 text-emerald-600 shrink-0" />,
      visible: canFinance,
      target: { domain: 'finance', workspace: 'finance', financeView: 'income' },
    },
    {
      key: 'expense',
      label: zh ? '支出' : 'Výdavky',
      detail: zh ? '登记供应商发票、工资、保险和税款。' : 'Faktúry, mzdy, poistenie a dane',
      icon: <ArrowUpCircle className="w-4 h-4 text-rose-600 shrink-0" />,
      visible: canFinance,
      target: { domain: 'finance', workspace: 'finance', financeView: 'expense' },
    },
    {
      key: 'sales',
      label: zh ? '销售分析' : 'Analýza predaja',
      detail: zh ? '门店日/周/月销售趋势、品类占比与补货建议' : 'Trendy predaja, kategórie a návrhy',
      icon: <TrendingUp className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canSales,
      target: { domain: 'finance', workspace: 'sales' },
    },
  ];

  const warehouseItems: Array<{
    key: string;
    label: string;
    detail: string;
    icon: React.ReactNode;
    visible: boolean;
    target: ModuleSelectionTarget;
  }> = [
    {
      key: 'orders',
      label: t('navOrders'),
      detail: zh ? '进货单导入、逐品核对与快捷扫码验收' : 'Import dodacích listov a kontrola prijatého tovaru',
      icon: <Boxes className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canReceiving,
      target: { domain: 'warehouse', workspace: 'receiving', activeView: 'orders' },
    },
    {
      key: 'report',
      label: t('navReport'),
      detail: zh ? '查看货单的数量差异、破损和价格差异。' : 'Prehľad rozdielov množstva a cien',
      icon: <FileCheck2 className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canReceiving,
      target: { domain: 'warehouse', workspace: 'receiving', activeView: 'report' },
    },
    {
      key: 'inventory',
      label: t('navInventory'),
      detail: zh ? '查库存、看库存不足的商品，或用 Excel 批量导入。' : 'Zásoby, limity a hromadný import',
      icon: <Package className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canInventory,
      target: { domain: 'warehouse', workspace: 'inventory' },
    },
    {
      key: 'stocktake',
      label: t('workspaceStocktake'),
      detail: zh ? '扫码数货，保存后更新门店库存。' : 'Fyzická inventúra a aktualizácia zásob',
      icon: <ClipboardCheck className="w-4 h-4 text-indigo-600 shrink-0" />,
      visible: canStocktake,
      target: { domain: 'warehouse', workspace: 'stocktake' },
    },
  ];

  const visibleFinanceItems = financeItems.filter((item) => item.visible);
  const visibleWarehouseItems = warehouseItems.filter((item) => item.visible);

  const defaultFinanceTarget: ModuleSelectionTarget =
    visibleFinanceItems[0]?.target ?? {
      domain: 'finance',
      workspace: 'finance',
      financeView: 'summary',
    };

  const defaultWarehouseTarget: ModuleSelectionTarget =
    visibleWarehouseItems[0]?.target ?? {
      domain: 'warehouse',
      workspace: 'receiving',
      activeView: 'orders',
    };

  return (
    <div
      data-testid="manager-module-select-screen"
      className="min-h-[100dvh] bg-slate-50 flex flex-col text-slate-900"
    >
      {/* Top Bar Contract: single-row three-zone header */}
      <header className="shrink-0 bg-white border-b border-slate-200">
        <div className="max-w-[1200px] mx-auto px-3 sm:px-6 py-3 flex items-center justify-between gap-2 sm:gap-8">
          <h1 className="text-sm font-bold tracking-tight text-slate-900 truncate min-w-0">
            {t('appTitle')}
          </h1>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap truncate">
            <span>{user.displayName}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
              <Store className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>{currentStore.storeName}</span>
            </span>
            <span aria-hidden="true" className="text-slate-300">/</span>
            <span className="font-mono-numbers text-slate-500">{currentStore.storeCode}</span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {onOpenAdmin && (
              <button type="button" onClick={onOpenAdmin}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold">
                {t('adminConsoleTitle')}
              </button>
            )}
            <button
              type="button"
              data-testid="module-select-switch-store-btn"
              onClick={() => selectStore(null)}
              className="inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-600" />
              <span>{t('authSwitchStoreBtn')}</span>
            </button>
            <button
              type="button"
              onClick={toggleLang}
              aria-label={t('switchLanguage')}
              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Languages className="w-3.5 h-3.5 text-indigo-600" />
              <span className="hidden sm:inline">{lang === 'zh' ? '中文' : 'SK'}</span>
            </button>
            <ReloadButton />
            <button
              type="button"
              data-testid="module-select-logout-btn"
              aria-label={t('authLogoutBtn')}
              onClick={() => logout()}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('authLogoutBtn')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Full-Screen Module Selector */}
      <main className="flex-1 flex flex-col justify-center max-w-[1120px] w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
          {/* Option 1: 财务管理 */}
          {hasFinanceDomain && (
            <section
              data-testid="module-card-finance"
              className="bg-white rounded-2xl border border-slate-200 p-6 flex flex-col justify-between gap-6"
            >
              <div className="space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                    <Wallet className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-slate-900">
                      {t('moduleFinanceTitle')}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                      {t('moduleFinanceDesc')}
                    </p>
                  </div>
                </div>

                <div className="border-t border-b border-slate-100 divide-y divide-slate-100">
                  {visibleFinanceItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      data-testid={`module-entry-finance-${item.key}`}
                      onClick={() => onSelect(item.target)}
                      className="w-full py-3 px-2 -mx-2 rounded-lg flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {item.icon}
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900">{item.label}</div>
                          <div className="text-xs text-slate-500 truncate">{item.detail}</div>
                        </div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                data-testid="module-enter-finance-btn"
                onClick={() => onSelect(defaultFinanceTarget)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span>{t('moduleFinanceEnter')}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </section>
          )}

          {/* Option 2: 仓库管理 */}
          {hasWarehouseDomain && (
            <section
              data-testid="module-card-warehouse"
              className="bg-white rounded-2xl border border-slate-200 p-6 flex flex-col justify-between gap-6"
            >
              <div className="space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                    <Boxes className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-slate-900">
                      {t('moduleWarehouseTitle')}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                      {t('moduleWarehouseDesc')}
                    </p>
                  </div>
                </div>

                <div className="border-t border-b border-slate-100 divide-y divide-slate-100">
                  {visibleWarehouseItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      data-testid={`module-entry-warehouse-${item.key}`}
                      onClick={() => onSelect(item.target)}
                      className="w-full py-3 px-2 -mx-2 rounded-lg flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {item.icon}
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900">{item.label}</div>
                          <div className="text-xs text-slate-500 truncate">{item.detail}</div>
                        </div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                data-testid="module-enter-warehouse-btn"
                onClick={() => onSelect(defaultWarehouseTarget)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-xs font-semibold text-white transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span>{t('moduleWarehouseEnter')}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </section>
          )}
          {(canLeave || canAttendance) && (
            <section data-testid="module-card-leave"
              className="bg-white rounded-2xl border border-slate-200 p-6 flex flex-col justify-between gap-6">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                  <CalendarDays className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">{t(canAttendance ? (canLeave ? 'moduleEmployeeTitle' : 'moduleAttendanceTitle') : 'moduleLeaveTitle')}</h3>
                  <p className="mt-1 text-xs text-slate-500">{canLeave && t('moduleLeaveDesc')}{canAttendance && (canLeave ? ' ' : '') + t('moduleAttendanceDesc')}</p>
                </div>
              </div>
              <button type="button" data-testid="module-enter-leave-btn"
                onClick={() => onSelect({ domain: 'leave', workspace: 'leave' })}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-xs font-semibold text-white hover:bg-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-500">
                {canAttendance ? (zh ? '进入模块' : 'Otvoriť modul') : t('moduleLeaveEnter')}
                <ArrowRight className="w-4 h-4" />
              </button>
            </section>
          )}
        </div>
      </main>
    </div>
  );
};
