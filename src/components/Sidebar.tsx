import React, { useEffect, useRef, useState } from 'react';
import {
  Boxes,
  Scan,
  FileCheck2,
  Package,
  ClipboardCheck,
  TrendingUp,
  Settings,
  ChevronUp,
  ChevronDown,
  KeyRound,
  LogOut,
  Store,
  Wallet,
  ArrowDownCircle,
  ArrowUpCircle,
  PieChart,
  LayoutGrid,
  Download,
} from 'lucide-react';
import { useIms } from '../context/ImsContext';
import type { ManagerModuleDomain } from './ims/ModuleSelectScreen';

export type AppActiveView = 'orders' | 'items' | 'scan' | 'report';
export type AppWorkspaceTab = 'receiving' | 'inventory' | 'stocktake' | 'sales' | 'finance' | 'leave' | 'settings';
export type AppFinanceTab = 'income' | 'expense' | 'summary';

type NavGroupKey = 'receiving' | 'finance' | 'leave' | 'settings' | null;

interface BottomNavProps {
  inFlow?: boolean;
  currentBatchTitle?: string;
  activeOrdersCount: number;
  totalOrdersCount?: number;
  workspace: AppWorkspaceTab;
  setWorkspace: (workspace: AppWorkspaceTab) => void;
  activeView: AppActiveView;
  setActiveView: (view: AppActiveView) => void;
  financeView?: AppFinanceTab;
  setFinanceView?: (view: AppFinanceTab) => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenStoreSwitch?: () => void;
  moduleDomain?: ManagerModuleDomain;
  onBackToModuleSelect?: () => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  inFlow = false,
  activeOrdersCount,
  workspace,
  setWorkspace,
  activeView,
  setActiveView,
  financeView = 'income',
  setFinanceView,
  onOpenStoreSwitch,
  moduleDomain,
  onBackToModuleSelect,
}) => {
  const { lang, t, hasPerm, user, currentStore, selectStore, logout } = useIms();
  const [openGroup, setOpenGroup] = useState<NavGroupKey>(null);
  const navRef = useRef<HTMLElement>(null);

  const isFinanceDomain = moduleDomain === 'finance';
  const isWarehouseDomain = moduleDomain === 'warehouse';

  const isLeaveDomain = moduleDomain === 'leave';

  const canReceiving = !isLeaveDomain && !isFinanceDomain && hasPerm('receiving');
  const canInventory = !isLeaveDomain && !isFinanceDomain && hasPerm('inventory');
  const canStocktake = !isLeaveDomain && !isFinanceDomain && hasPerm('stocktake');
  const canSales = !isLeaveDomain && !isWarehouseDomain && hasPerm('sales');
  const canFinance = !isLeaveDomain && !isWarehouseDomain && hasPerm('finance');
  const canSettings = Boolean(user);

  const isReceivingGroupActive =
    workspace === 'receiving' && (activeView === 'orders' || activeView === 'items' || activeView === 'report');
  const isScanActive = workspace === 'receiving' && activeView === 'scan';
  const isStocktakeActive = workspace === 'stocktake';
  const isInventoryActive = workspace === 'inventory';
  const isSalesActive = workspace === 'sales';
  const isFinanceActive = workspace === 'finance';
  const isSettingsActive = workspace === 'settings';

  useEffect(() => {
    if (openGroup === 'receiving' && !canReceiving) setOpenGroup(null);
    if (openGroup === 'finance' && !canFinance) setOpenGroup(null);
  }, [openGroup, canReceiving, canFinance]);

  useEffect(() => {
    if (!openGroup) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(event.target as Node)) {
        setOpenGroup(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenGroup(null);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openGroup]);

  const handleSelectReceiving = (view: AppActiveView) => {
    setWorkspace('receiving');
    setActiveView(view);
    setOpenGroup(null);
  };

  const handleSelectWorkspace = (target: AppWorkspaceTab) => {
    setWorkspace(target);
    setOpenGroup(null);
  };

  const handleSelectFinance = (view: AppFinanceTab) => {
    setWorkspace('finance');
    if (setFinanceView) {
      setFinanceView(view);
    }
    setOpenGroup(null);
  };

  const toggleGroup = (group: Exclude<NavGroupKey, null>) => {
    setOpenGroup((prev) => (prev === group ? null : group));
  };

  const receivingSubLabel =
    isReceivingGroupActive && activeView === 'report'
      ? t('navReport')
      : isReceivingGroupActive && (activeView === 'orders' || activeView === 'items')
      ? t('navOrders')
      : t('navReceivingGroup');

  return (
    <nav
      ref={navRef}
      className={`${inFlow ? 'relative shrink-0' : 'fixed bottom-0 left-0 right-0'} z-50 transform-gpu bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-lg px-1 sm:px-4 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] select-none`}
      aria-label={t('bottomNavigation')}
    >
      {/* Upward Drawer for Combined Groups — single-column stacked layout */}
      <div
        id="bottom-nav-group-drawer"
        aria-hidden={!openGroup}
        inert={!openGroup}
        className={`max-w-md sm:max-w-lg lg:max-w-xl mx-auto transition-all motion-reduce:transition-none duration-200 ease-out ${
          openGroup
            ? `${(openGroup === 'settings' || openGroup === 'finance') ? 'max-h-[min(18rem,65vh)] overflow-y-auto' : 'max-h-60 overflow-hidden'} opacity-100 pb-2 mb-1.5 border-b border-slate-100`
            : 'max-h-0 overflow-hidden opacity-0 pointer-events-none'
        }`}
      >
        {openGroup === 'receiving' && canReceiving && (
          <div className="grid grid-cols-1 gap-2 pt-1 px-1">
            <button
              type="button"
              data-testid="nav-sub-orders"
              onClick={() => handleSelectReceiving('orders')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                workspace === 'receiving' && (activeView === 'orders' || activeView === 'items')
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Boxes className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('navOrders')}</span>
              {activeOrdersCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 bg-rose-500 text-white text-sm font-bold rounded-full leading-tight">
                  {activeOrdersCount}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="nav-sub-report"
              onClick={() => handleSelectReceiving('report')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                workspace === 'receiving' && activeView === 'report'
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <FileCheck2 className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('navReport')}</span>
            </button>
          </div>
        )}

        {openGroup === 'finance' && canFinance && (
          <div className="grid grid-cols-1 gap-2 pt-1 px-1">
            <button
              type="button"
              data-testid="nav-sub-finance-income"
              onClick={() => handleSelectFinance('income')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                workspace === 'finance' && financeView === 'income'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <ArrowDownCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('navFinanceIncome')}</span>
            </button>
            <button
              type="button"
              data-testid="nav-sub-finance-expense"
              onClick={() => handleSelectFinance('expense')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                workspace === 'finance' && financeView === 'expense'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <ArrowUpCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('navFinanceExpense')}</span>
            </button>
            <button
              type="button"
              data-testid="nav-sub-finance-summary"
              onClick={() => handleSelectFinance('summary')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                workspace === 'finance' && financeView === 'summary'
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <PieChart className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('navFinanceSummary')}</span>
            </button>
          </div>
        )}

        {openGroup === 'settings' && canSettings && (
          <div className="grid grid-cols-1 gap-2 pt-1 px-1">
            {onBackToModuleSelect && (
              <button
                type="button"
                data-testid="nav-sub-switch-module"
                onClick={() => {
                  setOpenGroup(null);
                  onBackToModuleSelect();
                }}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-xs font-semibold text-indigo-700 transition-all active:scale-95 whitespace-nowrap"
              >
                <LayoutGrid className="w-4 h-4 shrink-0" />
                <span className="truncate">{t('moduleBackToSelect')}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="nav-sub-settings"
              onClick={() => handleSelectWorkspace('settings')}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 whitespace-nowrap ${
                workspace === 'settings'
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200 shadow-2xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('workspaceSettings')}</span>
            </button>
            <a
              href="/downloads/op-inventory.apk"
              download="op-inventory.apk"
              data-testid="nav-sub-android-download"
              onClick={() => setOpenGroup(null)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:text-slate-900 text-xs font-semibold text-slate-700 transition-all active:scale-95"
            >
              <Download className="w-4 h-4 shrink-0 text-indigo-600" aria-hidden="true" />
              <span>{t('navAndroidDownload')}</span>
              <span className="text-sm font-medium text-slate-500">{t('navAndroidVersion')}</span>
            </a>
            <button
              type="button"
              data-testid="nav-sub-switch-store"
              onClick={() => {
                setOpenGroup(null);
                if (onOpenStoreSwitch) {
                  onOpenStoreSwitch();
                } else {
                  selectStore(null);
                }
              }}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:text-slate-900 text-xs font-semibold text-slate-700 transition-all active:scale-95 whitespace-nowrap"
            >
              <Store className="w-4 h-4 shrink-0 text-indigo-600" />
              <span className="truncate">
                {t('authSwitchStoreBtn')}
                {currentStore ? ` · ${currentStore.storeName}` : ''}
              </span>
            </button>
            <button
              type="button"
              data-testid="nav-sub-logout"
              onClick={() => {
                setOpenGroup(null);
                logout();
              }}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-rose-600 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-xs font-semibold text-white transition-all active:scale-95 whitespace-nowrap shadow-2xs"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('authLogoutBtn')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Main permission-filtered bottom bar */}
      <div className="max-w-md sm:max-w-lg lg:max-w-xl mx-auto flex items-center justify-around">
        {/* 1. 货单 (+ 差异审计抽屉) */}
        {canReceiving && (
          <button
            type="button"
            data-testid="nav-group-receiving"
            aria-expanded={openGroup === 'receiving'}
            aria-controls="bottom-nav-group-drawer"
            onClick={() => toggleGroup('receiving')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isReceivingGroupActive || openGroup === 'receiving'
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={`${t('navOrders')} / ${t('navReport')}`}
          >
            <div className="relative flex items-center gap-0.5">
              <Boxes
                className={`w-5 h-5 ${
                  isReceivingGroupActive || openGroup === 'receiving'
                    ? 'text-indigo-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              {openGroup === 'receiving' ? (
                <ChevronDown className="w-3 h-3 text-indigo-600" />
              ) : (
                <ChevronUp
                  className={`w-3 h-3 ${isReceivingGroupActive ? 'text-indigo-600' : 'text-slate-400'}`}
                />
              )}
              {activeOrdersCount > 0 && (
                <span className="absolute -top-1.5 -right-2 px-1.5 py-0.2 bg-rose-500 text-white text-sm font-bold rounded-full min-w-[16px] text-center leading-tight shadow-2xs">
                  {activeOrdersCount}
                </span>
              )}
            </div>
            <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {receivingSubLabel}
            </span>
            {isReceivingGroupActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}

        {/* 2. 盘点 */}
        {canStocktake && (
          <button
            type="button"
            data-testid="nav-stocktake"
            onClick={() => handleSelectWorkspace('stocktake')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isStocktakeActive
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={t('workspaceStocktake')}
          >
            <div className="relative flex items-center justify-center">
              <ClipboardCheck
                className={`w-5 h-5 ${
                  isStocktakeActive ? 'text-indigo-600 stroke-[2.3]' : 'text-slate-400'
                }`}
              />
            </div>
            <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {t('navStocktake')}
            </span>
            {isStocktakeActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}

        {/* 3. 扫码 (居中凸出主扫码按钮) */}
        {canReceiving && (
          <button
            type="button"
            data-testid="nav-scan"
            onClick={() => handleSelectReceiving('scan')}
            className="relative flex flex-col items-center justify-center flex-1 min-w-0 py-0.5 px-1 group active:scale-95 transition-transform"
            title={t('navScan')}
          >
            <div
              className={`w-11 h-11 -mt-4 rounded-full flex items-center justify-center shadow-md transition-all duration-150 border-2 ${
                isScanActive
                  ? 'bg-indigo-600 text-white border-white ring-2 ring-indigo-500/30 scale-105'
                  : 'bg-white text-indigo-600 border-indigo-100 hover:bg-indigo-50 shadow-sm'
              }`}
            >
              <Scan className="w-5 h-5" />
            </div>
            <span
              className={`text-sm mt-0.5 font-semibold tracking-tight truncate max-w-full whitespace-nowrap ${
                isScanActive ? 'text-indigo-600 font-bold' : 'text-slate-600'
              }`}
            >
              {t('navScan')}
            </span>
          </button>
        )}

        {/* 4. 库存 */}
        {canInventory && (
          <button
            type="button"
            data-testid="nav-inventory"
            onClick={() => handleSelectWorkspace('inventory')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isInventoryActive
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={t('workspaceInventory')}
          >
            <div className="relative flex items-center justify-center">
              <Package
                className={`w-5 h-5 ${
                  isInventoryActive ? 'text-indigo-600 stroke-[2.3]' : 'text-slate-400'
                }`}
              />
            </div>
            <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {t('navInventory')}
            </span>
            {isInventoryActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}

        {/* 财务管理专属 4 项直达菜单（仅在经理选择财务管理模块后显示）：收支总览 / 收入 / 支出 / 销售分析 */}
        {isFinanceDomain && canFinance && (
          <>
            <button
              type="button"
              data-testid="nav-finance-summary"
              onClick={() => handleSelectFinance('summary')}
              className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
                workspace === 'finance' && financeView === 'summary'
                  ? 'text-indigo-600 font-bold'
                  : 'text-slate-500 hover:text-slate-800 font-medium'
              }`}
            >
              <PieChart
                className={`w-5 h-5 ${
                  workspace === 'finance' && financeView === 'summary'
                    ? 'text-indigo-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
                {lang === 'zh' ? '收支总览' : t('navFinanceSummary')}
              </span>
              {workspace === 'finance' && financeView === 'summary' && (
                <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
              )}
            </button>

            <button
              type="button"
              data-testid="nav-finance-income"
              onClick={() => handleSelectFinance('income')}
              className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
                workspace === 'finance' && financeView === 'income'
                  ? 'text-emerald-600 font-bold'
                  : 'text-slate-500 hover:text-slate-800 font-medium'
              }`}
            >
              <ArrowDownCircle
                className={`w-5 h-5 ${
                  workspace === 'finance' && financeView === 'income'
                    ? 'text-emerald-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
                {lang === 'zh' ? '收入' : t('navFinanceIncome')}
              </span>
              {workspace === 'finance' && financeView === 'income' && (
                <span className="absolute bottom-0 w-7 h-0.5 bg-emerald-600 rounded-full" />
              )}
            </button>

            <button
              type="button"
              data-testid="nav-finance-expense"
              onClick={() => handleSelectFinance('expense')}
              className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
                workspace === 'finance' && financeView === 'expense'
                  ? 'text-rose-600 font-bold'
                  : 'text-slate-500 hover:text-slate-800 font-medium'
              }`}
            >
              <ArrowUpCircle
                className={`w-5 h-5 ${
                  workspace === 'finance' && financeView === 'expense'
                    ? 'text-rose-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
                {lang === 'zh' ? '支出' : t('navFinanceExpense')}
              </span>
              {workspace === 'finance' && financeView === 'expense' && (
                <span className="absolute bottom-0 w-7 h-0.5 bg-rose-600 rounded-full" />
              )}
            </button>
          </>
        )}

        {/* 4. 销售分析 */}
        {canSales && (
          <button
            type="button"
            data-testid="nav-sales"
            onClick={() => handleSelectWorkspace('sales')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-0.5 sm:px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isSalesActive
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={t('workspaceSales')}
          >
            <div className="relative">
              <TrendingUp
                className={`w-5 h-5 ${isSalesActive ? 'text-indigo-600 stroke-[2.3]' : 'text-slate-400'}`}
              />
            </div>
            <span className="text-sm sm:app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {t('workspaceSales')}
            </span>
            {isSalesActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}

        {/* 5. 收支管理（非经理角色直接拥有 finance 权限时保留折叠菜单） */}
        {!isFinanceDomain && canFinance && (
          <button
            type="button"
            data-testid="nav-group-finance"
            aria-expanded={openGroup === 'finance'}
            aria-controls="bottom-nav-group-drawer"
            onClick={() => toggleGroup('finance')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-0.5 sm:px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isFinanceActive || openGroup === 'finance'
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={t('workspaceFinance')}
          >
            <div className="relative flex items-center gap-0.5">
              <Wallet
                className={`w-5 h-5 ${
                  isFinanceActive || openGroup === 'finance'
                    ? 'text-indigo-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              {openGroup === 'finance' ? (
                <ChevronDown className="w-3 h-3 text-indigo-600" />
              ) : (
                <ChevronUp
                  className={`w-3 h-3 ${isFinanceActive ? 'text-indigo-600' : 'text-slate-400'}`}
                />
              )}
            </div>
            <span className="text-sm sm:app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {t('navFinanceGroup')}
            </span>
            {isFinanceActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}

        {/* 5. 设置 (带折叠菜单：账户设置 / 退出登录) */}
        {canSettings && (
          <button
            type="button"
            data-testid="nav-settings"
            aria-expanded={openGroup === 'settings'}
            aria-controls="bottom-nav-group-drawer"
            onClick={() => toggleGroup('settings')}
            className={`relative flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl transition-all duration-150 active:scale-95 ${
              isSettingsActive || openGroup === 'settings'
                ? 'text-indigo-600 font-bold'
                : 'text-slate-500 hover:text-slate-800 font-medium'
            }`}
            title={t('workspaceSettings')}
          >
            <div className="relative flex items-center gap-0.5">
              <Settings
                className={`w-5 h-5 ${
                  isSettingsActive || openGroup === 'settings'
                    ? 'text-indigo-600 stroke-[2.3]'
                    : 'text-slate-400'
                }`}
              />
              {openGroup === 'settings' ? (
                <ChevronDown className="w-3 h-3 text-indigo-600" />
              ) : (
                <ChevronUp
                  className={`w-3 h-3 ${isSettingsActive ? 'text-indigo-600' : 'text-slate-400'}`}
                />
              )}
            </div>
            <span className="app-nav-label mt-1 truncate max-w-full whitespace-nowrap">
              {t('navSettings')}
            </span>
            {isSettingsActive && (
              <span className="absolute bottom-0 w-7 h-0.5 bg-indigo-600 rounded-full" />
            )}
          </button>
        )}
      </div>
    </nav>
  );
};

// Export alias for compatibility
export const Sidebar = BottomNav;
