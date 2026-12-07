import { fetchReceivingPrices, isReceivingLookupBarcode } from './utils/receivingPriceLookup';
import { ReceivingStoreResults } from './components/ReceivingStoreResults';
import { ReloadButton } from './components/ims/ReloadButton';
import React, { useState, useEffect, useMemo } from 'react';
import {
  PurchaseItem,
  PurchaseOrder,
  OrderMetrics,
  calculateOrderMetrics,
  calculateItemStatus,
  checkPriceDiscrepancy,
  isOrderCompleted,
} from './utils/reconciliation';
import { ReceivingCategoryPicker, uncategorizedReceivingCode, type ReceivingCategory } from './components/ReceivingCategoryPicker';
import { downloadImsXlsx, imsFetch } from './utils/imsApi';
import { Sidebar, AppActiveView, AppWorkspaceTab, AppFinanceTab } from './components/Sidebar';
import { OrdersTableView } from './components/OrdersTableView';
import { ExportDropdown } from './components/ExportDropdown';
import { QuickScanView, type QuickScanResult } from './components/QuickScanView';
import { MetricsOverview, ReceivingFilters } from './components/MetricsOverview';
import { ScannerBar } from './components/ScannerBar';
import { PdaListView } from './components/PdaListView';
import { ImportModal } from './components/ImportModal';
import { ReceivingPriceReview } from './components/ReceivingPriceReview';
import { ItemDetailDrawer } from './components/ItemDetailDrawer';
import { AuditReportView } from './components/AuditReportView';
import { ArrowLeft, Languages, LayoutGrid, Plus, Store, Loader2, ShieldAlert, X, User as UserIcon } from 'lucide-react';
import { ImsProvider, StoreSummary, useIms } from './context/ImsContext';
import { InventoryModule } from './components/ims/InventoryModule';
import { StocktakeModule } from './components/ims/StocktakeModule';
import { SalesAnalyticsModule } from './components/ims/SalesAnalyticsModule';
import { LeaveRegisterView } from './components/ims/finance/LeaveRegisterView';
import { FinanceModule } from './components/ims/finance/FinanceModule';
import { DbSettingsModule } from './components/ims/DbSettingsModule';
import { AdminWorkspace } from './components/ims/AdminWorkspace';
import { StoreLoginScreen } from './components/ims/StoreLoginScreen';
import { StoreSelectScreen } from './components/ims/StoreSelectScreen';
import { StoreSwitchModal } from './components/ims/StoreSwitchModal';
import { SessionUnlockDialog } from './components/ims/SessionUnlockDialog';
import {
  ModuleSelectScreen,
  ModuleSelectionTarget,
} from './components/ims/ModuleSelectScreen';
import { canDeleteReceivingOrder, getFirstPermittedWorkspace, isWorkspacePermitted } from './core/auth/permissions';

import { useReceivingOrders } from './modules/receiving/useReceivingOrders';
import type { ConfirmPendingReceivingOrder, PendingImportLine, PendingReceivingOrder, ReceivingChanges, ReceivingLine, ReceivingMode } from './modules/receiving/types';

type WorkspaceTab = AppWorkspaceTab;

const priceBasis = 'discountPrice';


function AuthenticatedWorkspace({
  currentStore,
  initialModuleSelection,
  onBackToModuleSelect,
}: {
  currentStore: StoreSummary;
  initialModuleSelection?: ModuleSelectionTarget | null;
  onBackToModuleSelect?: () => void;
}) {
  const { lang, toggleLang, t, user, hasPerm, registerSettingsNavigator, showToast, reauthRequired } = useIms();
  const say = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const canDeleteOrder = canDeleteReceivingOrder(user);
  const firstPermittedWorkspace = getFirstPermittedWorkspace(user);
  const moduleDomain = initialModuleSelection?.domain;

  const [workspace, setWorkspace] = useState<WorkspaceTab>(() => {
    if (initialModuleSelection) {
      return initialModuleSelection.workspace;
    }
    return firstPermittedWorkspace || 'receiving';
  });
  const [isSwitchModalOpen, setIsSwitchModalOpen] = useState(false);
  const {
    orders, loadState, pendingOrders, pendingLoadState, refresh, savePendingImport, confirmPendingOrder,
    removePendingOrder, removeOrder, setOrderDirectImport, editLine, adjustLine, importLineToStore, saveArrival, saveShortage,
  } =
    useReceivingOrders(currentStore.id, !reauthRequired && workspace === 'receiving' && hasPerm('receiving'));

  // Keep workspace within permitted bounds when permissions update
  useEffect(() => {
    if (!isWorkspacePermitted(user, workspace)) {
      const next = getFirstPermittedWorkspace(user);
      if (next && next !== workspace) {
        setWorkspace(next);
      }
    }
  }, [user, workspace]);

  useEffect(() => {
    registerSettingsNavigator(() => {
      if (user) {
        setWorkspace('settings');
      }
    });
  }, [registerSettingsNavigator, user]);

  const [activeView, setActiveView] = useState<AppActiveView>(() => {
    if (initialModuleSelection?.domain === 'warehouse' && initialModuleSelection.workspace === 'receiving') {
      return initialModuleSelection.activeView;
    }
    return 'orders';
  });
  const [financeView, setFinanceView] = useState<AppFinanceTab>(() => {
    if (initialModuleSelection?.domain === 'finance' && initialModuleSelection.workspace === 'finance') {
      return initialModuleSelection.financeView;
    }
    return 'income';
  });
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [switchingDirectImport, setSwitchingDirectImport] = useState(false);
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);

  const [activeFilter, setActiveFilter] = useState<'all' | 'discrepancy' | 'pending' | 'partial' | 'matched'>('all');

  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [lastScannedItem, setLastScannedItem] = useState<{
    item: PurchaseItem;
    message: string;
    timestamp: number;
  } | null>(null);
  const [quickScanResults, setQuickScanResults] = useState<QuickScanResult[]>([]);

  const [selectedItemForDetail, setSelectedItemForDetail] = useState<ReceivingLine | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [orderList, setOrderList] = useState<'receiving' | 'pending'>('receiving');
  const [reviewOrder, setReviewOrder] = useState<PendingReceivingOrder | null>(null);
  const [deletingPendingId, setDeletingPendingId] = useState<string | null>(null);

  const safeOrders = useMemo(() => (Array.isArray(orders) ? orders : []), [orders]);

  const allOrdersItems: ReceivingLine[] = useMemo(() => {
    return safeOrders.flatMap((order) =>
      (Array.isArray(order?.items) ? order.items : []).map((item) => ({
        ...item,
        orderId: order.id,
        directStoreImport: order.directStoreImport === true,
        orderTitle: order.title,
      }))
    );
  }, [safeOrders]);

  const selectedOrder = useMemo(() => {
    if (!selectedOrderId) return safeOrders[0] || null;
    return safeOrders.find((o) => o.id === selectedOrderId) || safeOrders[0] || null;
  }, [safeOrders, selectedOrderId]);

  const currentOrderItems: ReceivingLine[] = useMemo(() => {
    if (!selectedOrder) return [];
    return (Array.isArray(selectedOrder.items) ? selectedOrder.items : []).map((item) => ({
      ...item,
      orderId: selectedOrder.id,
      directStoreImport: selectedOrder.directStoreImport === true,
      orderTitle: selectedOrder.title,
    }));
  }, [selectedOrder]);

  const lookupItems = workspace === 'receiving' && loadState === 'ready'
    ? activeView === 'items' ? currentOrderItems : activeView === 'scan' ? allOrdersItems : []
    : [];
  const lookupBarcodes = [...new Set(lookupItems.map(item => item.barcode).filter(isReceivingLookupBarcode))].sort().join(',');
  const receivedBarcodes = [...new Set(lookupItems.filter(item => item.storeImported).map(item => item.barcode))].sort().join(',');
  const inventoryLookupKey = lookupBarcodes ? `${currentStore.id}:${lookupBarcodes}:${receivedBarcodes}` : '';
  const [inventoryLookup, setInventoryLookup] = useState<{ key: string; missing: Set<string> } | null>(null);
  useEffect(() => {
    if (!inventoryLookupKey) return;
    const controller = new AbortController();
    const barcodes = lookupBarcodes.split(',');
    void fetchReceivingPrices(barcodes, currentStore.id, controller.signal).then(matches => {
      if (!controller.signal.aborted) {
        setInventoryLookup({ key: inventoryLookupKey, missing: new Set(barcodes.filter(code => !matches.has(code))) });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setInventoryLookup(null);
    });
    return () => controller.abort();
  }, [inventoryLookupKey, lookupBarcodes, currentStore.id]);
  const newBarcodes = inventoryLookup?.key === inventoryLookupKey ? inventoryLookup.missing : undefined;

  const categoryOrderId = workspace === 'receiving' && activeView === 'items' ? selectedOrder?.id : undefined;
  const categoryLookupKey = categoryOrderId
    ? JSON.stringify([currentStore.id, categoryOrderId, currentOrderItems.map(item => [item.id, item.barcode, item.chineseName, item.name])])
    : '';
  const [categoryLookup, setCategoryLookup] = useState<{ key: string; categories: Map<string, ReceivingCategory> | null }>();
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  const [categorySelection, setCategorySelection] = useState<{ orderId: string; code: string } | null>(null);
  useEffect(() => {
    if (!categoryOrderId) return;
    const controller = new AbortController();
    void imsFetch<ReceivingCategory[]>(`/api/receiving/orders/${categoryOrderId}/categories`, {
      headers: { 'X-Store-Id': String(currentStore.id) },
      signal: controller.signal,
    }).then(rows => {
      if (!controller.signal.aborted) {
        setCategoryLookup({ key: categoryLookupKey, categories: new Map(rows.map(row => [row.lineId.toLowerCase(), row])) });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setCategoryLookup({ key: categoryLookupKey, categories: null });
    });
    return () => controller.abort();
  }, [categoryOrderId, currentStore.id, categoryLookupKey, categoryAttempt]);
  const categories = categoryLookup?.key === categoryLookupKey ? categoryLookup.categories : undefined;

  const selectedCategory = categorySelection?.orderId === categoryOrderId ? categorySelection?.code ?? null : null;
  const selectedCategoryInfo = selectedCategory && categories
    ? [...categories.values()].find(category => category.code === selectedCategory)
    : undefined;
  const selectedCategoryName = selectedCategory === uncategorizedReceivingCode
    ? say('未分类', 'Bez kategórie')
    : selectedCategoryInfo
      ? (lang === 'sk' ? selectedCategoryInfo.nameSk : selectedCategoryInfo.nameZh)
      : selectedCategory;
  const categoryItems = useMemo(() => {
    if (!categories || selectedCategory === null) return currentOrderItems;
    return currentOrderItems.filter(item =>
      (categories.get(item.id.toLowerCase())?.code ?? uncategorizedReceivingCode) === selectedCategory);
  }, [categories, currentOrderItems, selectedCategory]);

  const currentMetrics: OrderMetrics = useMemo(() => {
    const targetItems = activeView === 'items' ? currentOrderItems : allOrdersItems;
    return calculateOrderMetrics(targetItems, priceBasis);
  }, [activeView, currentOrderItems, allOrdersItems]);

  const filterMetrics = useMemo(() => categoryItems === currentOrderItems ? currentMetrics
    : calculateOrderMetrics(categoryItems, priceBasis), [categoryItems, currentOrderItems, currentMetrics]);

  const filteredCurrentOrderItems = useMemo(() => {
    return categoryItems.filter(item => {
      const status = calculateItemStatus(item.expectedQty, item.receivedQty);
      const priceCheck = checkPriceDiscrepancy(item, priceBasis);
      const hasPriceDiscrepancy = priceCheck.status === 'discrepancy';
      const hasDamaged = (item.damagedQty || 0) > 0;

      if (activeFilter === 'all') return true;
      if (activeFilter === 'discrepancy') {
        return status !== 'matched' || hasPriceDiscrepancy || hasDamaged;
      }
      if (activeFilter === 'pending') return status === 'pending';
      if (activeFilter === 'partial') return status === 'partial';
      if (activeFilter === 'matched') return status === 'matched';
      return true;
    });
  }, [categoryItems, activeFilter]);

  const currentBatchTitle = useMemo(() => {
    if (activeView === 'items' && selectedOrder) {
      return selectedOrder.title;
    }
    return lang === 'zh'
      ? `全部进货单 (${safeOrders.length}张货单 · 共${allOrdersItems.length}款)`
      : `Všetky príjemky (doklady: ${safeOrders.length} · položky: ${allOrdersItems.length})`;
  }, [activeView, selectedOrder, safeOrders.length, allOrdersItems.length, lang]);

  const handleSelectOrder = (order: PurchaseOrder) => {
    setSelectedOrderId(order.id);
    setCategorySelection(null);
    setSelectedItemForDetail(null);
    setActiveView('items');
  };

  const handleUpdateItem = async (item: ReceivingLine, updates: ReceivingChanges) => {
    try {
      await editLine(item.id, updates, item.version);
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : say('验货明细保存失败', 'Nepodarilo sa uložiť údaje o príjme.'), 'error');
      return false;
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    if (!canDeleteOrder || deletingOrderId) return;
    const order = safeOrders.find((entry) => entry.id === orderId);
    if (!order || !confirm(say(`确定删除「${order.title}」及其全部商品明细和验货记录吗？`, `Odstrániť doklad „${order.title}“ vrátane všetkých položiek a záznamov o kontrole?`))) return;
    setDeletingOrderId(orderId);
    try {
      await removeOrder(order);
      if (selectedOrderId === orderId) {
        setSelectedOrderId(null);
        setActiveView('orders');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : say('进货单删除失败', 'Príjemku sa nepodarilo odstrániť.'), 'error');
    } finally {
      setDeletingOrderId(null);
    }
  };

  const handleScanMatch = async (matchedItem: PurchaseItem) => {
    const stepQty = 1;
    let updatedItem: ReceivingLine;
    try {
      updatedItem = await adjustLine(matchedItem.id, stepQty, true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : say('扫码保存失败', 'Sken sa nepodarilo uložiť.'), 'error');
      openItemDetail(matchedItem);
      return;
    }
    const newQty = updatedItem.receivedQty;
    const expectedQty = updatedItem.expectedQty;
    const isDone = newQty === expectedQty;
    const isEx = newQty > expectedQty;
    const message = isDone
      ? say(`足量到货（新增 ${stepQty} 件）`, `Prijaté celé množstvo (+${stepQty})`)
      : isEx
      ? say(`超收 ${newQty - expectedQty} 件（实收 ${newQty} 件）`, `Prijaté nad plán (+${stepQty}, stav ${newQty}/${expectedQty})`)
      : say(`已登记实收，尚缺 ${expectedQty - newQty} 件`, `Príjem zaznamenaný (+${stepQty}, chýba ${expectedQty - newQty} ks)`);

    const scan = {
      item: { ...updatedItem, orderTitle: matchedItem.orderTitle },
      message,
      timestamp: Date.now(),
    };
    setLastScannedItem(scan);
    setSelectedItemForDetail(scan.item);
    setHighlightedItemId(matchedItem.id);
    setTimeout(() => {
      const el = document.getElementById(`pda-item-${matchedItem.id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 50);

    setTimeout(() => {
      setHighlightedItemId((cur) => (cur === matchedItem.id ? null : cur));
    }, 2500);
  };

  const handleQuickScan = (matchedItems: ReceivingLine[]) => {
    const timestamp = Date.now();
    const matches = new Set(matchedItems.map(item => item.id));
    const scanned = matchedItems.map(item => ({ item, timestamp }));
    setQuickScanResults(previous => [...scanned, ...previous.filter(entry => !matches.has(entry.item.id))]);
  };

  const handleQuickReceipt = (line: ReceivingLine, missingQty: number, newPrice: number | null) => {
    if (!hasPerm('inventory')) return saveShortage(line.id, missingQty, line.version);
    if (line.storeImportPending) {
      return importLineToStore(line.id, line.version, newPrice);
    }
    if (!line.directStoreImport && !line.storeReceiptPending && !line.arrivalConfirmed && !line.storeImported) {
      return saveShortage(line.id, missingQty, line.version);
    }
    const input = line.storeReceiptPending ?? { operationId: crypto.randomUUID(), missingQty, newPrice };
    return saveArrival(line.id, { ...input, version: line.version });
  };

  const handleRetryStoreReceipt = async (line: ReceivingLine) => {
    const failure = line.storeFailure;
    try {
      if (line.storeReceiptPending) return await saveArrival(line.id, { ...line.storeReceiptPending, version: line.version });
      if (line.storeImportPending) return await importLineToStore(line.id, line.version,
        line.storeImportPending === 'adjust' ? line.storeImportPrice ?? null : null);
      if (failure?.operationId && failure.missingQty !== undefined) return await saveArrival(line.id, {
        operationId: failure.operationId, missingQty: failure.missingQty, newPrice: failure.newPrice, version: line.version,
      });
      if (failure) return await importLineToStore(line.id, line.version, failure.newPrice);
    } finally { void refresh(); }
  };

  const toggleOrderDirectImport = async () => {
    if (!selectedOrder || switchingDirectImport) return;
    setSwitchingDirectImport(true);
    try {
      await setOrderDirectImport(selectedOrder, !selectedOrder.directStoreImport);
    } catch (error) {
      showToast(error instanceof Error ? error.message : say('直接入库设置保存失败', 'Nastavenie importu sa nepodarilo uložiť.'), 'error');
    } finally {
      setSwitchingDirectImport(false);
    }
  };

  const handleFullReceipt = async (item: ReceivingLine, updates: ReceivingChanges = {}) => {
    try {
      const latest = allOrdersItems.find(line => line.id === item.id);
      if (latest?.storeReceiptPending || latest?.storeImportPending) {
        await handleQuickReceipt(latest, 0, latest.storeImportPrice ?? null);
        return true;
      }
      const current = Object.keys(updates).length ? await editLine(item.id, updates, item.version) : item;
      setSelectedItemForDetail(previous => previous?.id === item.id && current !== item
        ? { ...current, orderTitle: previous.orderTitle } : previous);
      await handleQuickReceipt(current, 0, current.storeImportPending === 'adjust' ? current.storeImportPrice ?? null : null);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : say('收货保存失败', 'Príjem sa nepodarilo uložiť.'), 'error');
      return false;
    }
  };

  const exportOrders = (format: 'pos' | 'audit', filename: string, order?: PurchaseOrder) => {
    const path = order ? `/${encodeURIComponent(order.id)}` : '';
    const date = new Date().toISOString().slice(0, 10);
    void downloadImsXlsx(`/api/receiving/orders${path}/export/${format}`, `${filename}_${date}.xlsx`, {
      headers: { 'X-Store-Id': String(currentStore.id) },
    }).catch(error => showToast(error instanceof Error ? error.message : say('导出失败', 'Export zlyhal'), 'error'));
  };
  const handleExportSingleOrderPos = (order: PurchaseOrder) =>
    exportOrders('pos', `${order.title}_${say('POS导入模板', 'import-POS')}`, order);
  const handleExportSingleOrderAudit = (order: PurchaseOrder) =>
    exportOrders('audit', `${order.title}_${say('差异核对表', 'rozdiely')}`, order);
  const handleExportAllOrdersPos = () => exportOrders('pos', say('全部进货单_POS导入汇总', 'vsetky-prijemky_import-POS'));
  const handleExportAllOrdersAudit = () => exportOrders('audit', say('全部进货单_差异核验汇总', 'vsetky-prijemky_rozdiely'));

  const handleImportItems = async (items: PendingImportLine[], title: string, mode: ReceivingMode) => {
    if (mode === 'replace' && !canDeleteOrder) {
      throw new Error(say('仅经理有权替换已有进货单', 'Príjemku môže nahradiť iba riaditeľ.'));
    }
    const target = mode === 'new_order' ? undefined : selectedOrder ?? undefined;
    if (mode !== 'new_order' && !target) throw new Error(say('请先选择要更新的货单', 'Najprv vyberte doklad, ktorý chcete aktualizovať.'));
    await savePendingImport(items, title, mode, target);
    setOrderList('pending');
    setActiveView('orders');
    return true;
  };

  const handlePriceConfirmation = async (pending: PendingReceivingOrder, prices: Omit<ConfirmPendingReceivingOrder, 'operationId'>) => {
    if (pending.mode === 'replace') {
      const target = safeOrders.find(order => order.id === pending.orderId);
      if (!canDeleteOrder) throw new Error(say('仅经理有权替换已有进货单', 'Príjemku môže nahradiť iba riaditeľ.'));
      if (!target) throw new Error(say('要替换的货单已不存在，请重新导入', 'Doklad, ktorý chcete nahradiť, už neexistuje. Znova ho importujte.'));
      if (!confirm(say(`确定替换「${target.title}」的全部明细和验货记录吗？`, `Nahradiť všetky položky a záznamy o kontrole dokladu „${target.title}“?`))) return;
    }
    const order = await confirmPendingOrder(pending.id, prices);
    setReviewOrder(null);
    setSelectedOrderId(order.id);
    setOrderList('receiving');
    setActiveView('orders');
  };

  const handleDeletePending = async (pending: PendingReceivingOrder) => {
    if (!canDeleteOrder || deletingPendingId || !confirm(say(`确定删除待比价货单「${pending.title}」吗？`, `Odstrániť neporovnaný doklad „${pending.title}“?`))) return;
    setDeletingPendingId(pending.id);
    try {
      await removePendingOrder(pending.id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : say('待比价货单删除失败', 'Doklad sa nepodarilo odstrániť.'), 'error');
    } finally {
      setDeletingPendingId(null);
    }
  };

  const openItemDetail = (item: PurchaseItem) => {
    setSelectedItemForDetail(allOrdersItems.find((entry) => entry.id === item.id) ?? null);
  };

  const handleNavigateToItem = (itemId: string) => {
    const parentOrder = safeOrders.find((o) =>
      Array.isArray(o?.items) && o.items.some((it) => it.id === itemId)
    );
    if (parentOrder) {
      setSelectedOrderId(parentOrder.id);
    }
    setActiveView('items');
    setCategorySelection(null);
    setHighlightedItemId(itemId);
    setTimeout(() => {
      const el = document.getElementById(`pda-item-${itemId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 100);
  };

  const isQuickScan = workspace === 'receiving' && activeView === 'scan'
    && hasPerm('receiving') && loadState === 'ready';

  return (
    <div className="app-viewport w-full bg-slate-50 flex flex-col text-slate-900 overflow-hidden">
      {/* Header stays above the scrolling content. */}
      <header className="shrink-0 z-30 bg-white border-b border-slate-200 shadow-2xs">
        <div className="max-w-[1280px] mx-auto px-3 sm:px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
          {/* Left: Brand Title + Module Domain + Current Workspace Label */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <h1 className="text-sm font-bold text-slate-900 [overflow-wrap:anywhere]">
              {t('appTitle')}
            </h1>
            {moduleDomain && moduleDomain !== 'leave' && (
              <>
                <span className="text-slate-300 text-xs select-none hidden md:inline">/</span>
                <span className="text-xs font-medium text-slate-600 whitespace-nowrap hidden md:inline">
                  {moduleDomain === 'finance' ? t('moduleFinanceTitle') : t('moduleWarehouseTitle')}
                </span>
              </>
            )}
            <span className="text-slate-300 text-xs select-none hidden sm:inline">/</span>
            <span className="app-nav-label font-semibold text-indigo-700 whitespace-nowrap hidden sm:inline">
              {workspace === 'receiving'
                ? activeView === 'report'
                  ? t('navReport')
                  : t('workspaceReceiving')
                : workspace === 'inventory'
                ? t('workspaceInventory')
                : workspace === 'stocktake'
                ? t('workspaceStocktake')
                : workspace === 'leave'
                ? t(hasPerm('attendance') ? (hasPerm('leave') ? 'moduleEmployeeTitle' : 'moduleAttendanceTitle') : 'moduleLeaveTitle')
                : workspace === 'finance'
                ? financeView === 'summary'
                  ? (lang === 'zh' ? '收支总览' : t('navFinanceSummary'))
                  : financeView === 'expense'
                  ? (lang === 'zh' ? '支出' : t('navFinanceExpense'))
                  : (lang === 'zh' ? '收入' : t('navFinanceIncome'))
                : workspace === 'settings'
                ? t('workspaceSettings')
                : t('workspaceSales')}
            </span>
          </div>

          {/* Right: Module Switcher (Director) + User + Active Store Switcher + Bilingual Switcher */}
          <div className="app-header-actions flex min-w-0 flex-wrap items-center gap-2">
            {onBackToModuleSelect && (
              <button
                type="button"
                data-testid="header-back-module-select-btn"
                onClick={onBackToModuleSelect}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 whitespace-nowrap shrink-0 transition-colors"
                title={t('moduleBackToSelect')}
              >
                <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                <span>{t('moduleBackToSelect')}</span>
              </button>
            )}
            {user && (
              <span
                data-testid="header-user-badge"
                className="hidden sm:inline-flex items-center gap-1 text-xs font-medium text-slate-600 max-w-[120px] truncate whitespace-nowrap"
                title={`${user.displayName} (${user.username})`}
              >
                <UserIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="truncate">{user.displayName}</span>
              </span>
            )}

            {currentStore && (
              <span
                data-testid="header-store-badge"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                title={`${currentStore.storeName} (${currentStore.storeCode})`}
              >
                <Store className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="max-w-[110px] sm:max-w-[160px] truncate">
                  {currentStore.storeName}
                </span>
                <span className="font-mono-numbers text-sm text-slate-500 hidden md:inline">
                  ({currentStore.storeCode})
                </span>
              </span>
            )}

            <button
              type="button"
              onClick={toggleLang}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              aria-label={say('切换语言', 'Zmeniť jazyk')}
            >
              <Languages className="w-3.5 h-3.5 text-indigo-600" />
              <span>{lang === 'zh' ? '中文' : 'SK'}</span>
            </button>
            <ReloadButton />
          </div>
        </div>
      </header>

      {/* Independent Scrollable Content Viewport — keeps <nav> perpetually pinned at bottom */}
      <div className={`flex-1 min-h-0 ${isQuickScan ? 'overflow-hidden' : 'overflow-y-auto overscroll-y-contain pb-24'}`}>
        <main className={`max-w-[1280px] w-full mx-auto px-3 sm:px-4 lg:px-6 py-3 sm:py-4 space-y-4 flex flex-col ${isQuickScan ? 'h-full' : ''}`}>
          {!firstPermittedWorkspace && (
            <div className="bg-white rounded-xl border border-amber-200 p-8 text-center space-y-2">
              <ShieldAlert className="w-7 h-7 text-amber-600 mx-auto" />
              <p className="text-sm font-bold text-slate-900">{t('userNoPermAssigned')}</p>
            </div>
          )}

          {workspace === 'inventory' && hasPerm('inventory') && <InventoryModule key={currentStore?.id} />}
          {workspace === 'stocktake' && hasPerm('stocktake') && <StocktakeModule />}
          {workspace === 'sales' && hasPerm('sales') && <SalesAnalyticsModule key={currentStore?.id} />}
          {workspace === 'leave' && (hasPerm('leave') || hasPerm('attendance')) && <LeaveRegisterView />}
          {workspace === 'finance' && hasPerm('finance') && (
            <FinanceModule activeTab={financeView} onChangeTab={setFinanceView} />
          )}
          {workspace === 'settings' && <DbSettingsModule />}

          {workspace === 'receiving' && hasPerm('receiving') && activeView === 'orders' && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav aria-label={say('货单列表', 'Zoznam dokladov')} className="flex gap-1 rounded-lg border border-slate-200 bg-white p-1">
                {(['receiving', 'pending'] as const).map(list => (
                  <button key={list} type="button" aria-pressed={orderList === list}
                    className={`app-section-tab rounded-md px-3 py-2 ${orderList === list ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600'}`}
                    onClick={() => setOrderList(list)}>
                    {list === 'receiving' ? say('对货列表', 'Doklady na kontrolu príjmu') : `${say('待比价', 'Na porovnanie cien')}${pendingLoadState === 'ready' && pendingOrders.length ? ` (${pendingOrders.length})` : ''}`}
                  </button>
                ))}
              </nav>
              {orderList === 'pending' && <button type="button" onClick={() => setIsImportModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                <Plus className="size-4" aria-hidden="true" /> {say('新建/导入新货单', 'Nový doklad alebo import')}
              </button>}
            </div>
          )}
          {workspace === 'receiving' && hasPerm('receiving') && activeView === 'orders' && orderList === 'pending' && (
            <section aria-label={say('待比价列表', 'Doklady na porovnanie cien')} className="rounded-xl border border-slate-200 bg-white">
              {pendingLoadState === 'loading' && <p role="status" className="p-4 text-sm text-slate-500">{say('正在读取待比价货单…', 'Načítavajú sa doklady na porovnanie cien…')}</p>}
              {pendingLoadState === 'error' && (
                <div role="alert" className="flex gap-3 p-4 text-sm text-rose-700">
                  <span>{say('无法读取待比价货单', 'Nepodarilo sa načítať doklady na porovnanie cien.')}</span>
                  <button type="button" className="font-semibold underline" onClick={refresh}>{say('重试', 'Skúsiť znova')}</button>
                </div>
              )}
              {pendingLoadState === 'ready' && (pendingOrders.length ? (
                <ul className="divide-y divide-slate-100">
                  {pendingOrders.map(pending => {
                    const targetTitle = safeOrders.find(order => order.id === pending.orderId)?.title;
                    const missingPrices = pending.items.filter(item => item.unitPrice === null).length;
                    const mode = pending.mode === 'replace' ? say('替换', 'Nahradiť') : pending.mode === 'append' ? say('追加', 'Pripojiť') : '';
                    return (
                      <li key={pending.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div className="min-w-0 flex-1">
                          <h2 className="text-sm font-bold text-slate-900 [overflow-wrap:anywhere]">{pending.title}</h2>
                          <p className="mt-1 break-words text-xs text-slate-500">
                            {pending.createdAt.slice(0, 10)} · {say(`${pending.items.length} 项`, `Položky: ${pending.items.length}`)}{missingPrices > 0 && <span className="text-amber-800"> · {say(`${missingPrices} 项待补单价`, `Chýbajúce ceny: ${missingPrices}`)}</span>}{mode && ` · ${mode}${targetTitle ? ' · ' + targetTitle : ''}`}
                          </p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          {canDeleteOrder && <button type="button" disabled={Boolean(deletingPendingId)}
                            className="rounded-lg px-2 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                            onClick={() => void handleDeletePending(pending)} aria-label={say(`删除待比价货单 ${pending.title}`, `Odstrániť doklad ${pending.title}`)}>
                            {deletingPendingId === pending.id ? say('删除中…', 'Odstraňuje sa…') : say('删除', 'Odstrániť')}
                          </button>}
                          <button type="button" disabled={deletingPendingId === pending.id}
                            className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 disabled:opacity-50"
                            onClick={() => setReviewOrder(pending)}>{say('开始比价', 'Porovnať ceny')}</button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="p-4 text-sm text-slate-500">{say('暂无待比价货单', 'Žiadne doklady na porovnanie cien.')}</p>)}
            </section>
          )}
          {workspace === 'receiving' && hasPerm('receiving') && (activeView !== 'orders' || orderList === 'receiving') && loadState === 'loading' && (
            <p role="status" className="text-sm text-slate-500">{say('正在读取门店进货单…', 'Načítavajú sa príjemky…')}</p>
          )}
          {workspace === 'receiving' && hasPerm('receiving') && (activeView !== 'orders' || orderList === 'receiving') && loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm text-rose-700">
              <span>{say('无法读取门店进货单', 'Nepodarilo sa načítať príjemky.')}</span>
              <button type="button" className="font-semibold underline" onClick={refresh}>{say('重试', 'Skúsiť znova')}</button>
            </div>
          )}
          {workspace === 'receiving' && hasPerm('receiving') && loadState === 'ready' && (
            <>
              {activeView === 'orders' && orderList === 'receiving' && (
                <OrdersTableView
                  orders={safeOrders}
                  onSelectOrder={handleSelectOrder}
                  onExportOrderPos={handleExportSingleOrderPos}
                  onExportOrderAudit={handleExportSingleOrderAudit}
                  onAddNewOrder={() => setIsImportModalOpen(true)}
                  onDeleteOrder={canDeleteOrder ? handleDeleteOrder : undefined}
                  deletingOrderId={deletingOrderId}
                />
              )}

              {activeView === 'items' && selectedOrder && (
                <div className="space-y-3 sm:space-y-4">
                  <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex w-full min-w-0 items-start gap-2 sm:w-auto sm:flex-1 sm:gap-3">
                      <button
                        type="button"
                        onClick={() => setActiveView('orders')}
                        className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 rounded-lg transition-colors flex shrink-0 items-center gap-1 text-xs font-semibold whitespace-nowrap"
                        title={say('返回货单列表', 'Späť na zoznam dokladov')}
                      >
                        <ArrowLeft className="w-4 h-4" />
                        <span>{say('返回货单列表', 'Späť na zoznam dokladov')}</span>
                      </button>
                      <span className="mt-1 shrink-0 text-slate-300">|</span>
                      <div className="min-w-0 flex-1">
                        <h2 className="text-sm sm:text-base font-bold text-slate-900 flex flex-wrap items-start gap-x-2 gap-y-1">
                          <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">{selectedOrder.title}</span>
                          {isOrderCompleted(selectedOrder) ? (
                            <span className="px-2 py-0.5 rounded text-sm font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              {say('整单到齐', 'Prijaté celé množstvo')}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-sm font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              {say('验货中', 'Prebieha kontrola')}
                            </span>
                          )}
                        </h2>
                        <p className="text-sm text-slate-500 mt-0.5 [overflow-wrap:anywhere]">
                          {say('供应商', 'Dodávateľ')}: {selectedOrder.supplier || '-'} · {say('商品款数', 'Položky')}: {selectedOrder.items.length}
                          {selectedOrder.completedAt && say(` · 完成时间: ${selectedOrder.completedAt}`, ` · Dokončené: ${new Date(selectedOrder.completedAt).toLocaleString('sk-SK')}`)}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 self-end sm:self-auto">
                      {hasPerm('inventory') && (
                        <button type="button" role="switch" aria-checked={Boolean(selectedOrder.directStoreImport)}
                          aria-label={say('此货单直接入库', 'Priamy import tohto dokladu')}
                          disabled={switchingDirectImport}
                          onClick={() => void toggleOrderDirectImport()}
                          className="min-w-14 rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white aria-checked:bg-emerald-700 disabled:opacity-50">
                          {selectedOrder.directStoreImport ? 'ON' : 'Off'}
                        </button>
                      )}
                      <ExportDropdown
                        onExportPos={() => handleExportSingleOrderPos(selectedOrder)}
                        onExportAudit={() => handleExportSingleOrderAudit(selectedOrder)}
                        label={say('导出此单 (.xlsx)', 'Exportovať doklad (.xlsx)')}
                        align="right"
                      />
                    </div>
                  </div>

                  <ReceivingStoreResults key={selectedOrder.id} order={selectedOrder} storeName={currentStore.storeName}
                    onRetry={hasPerm('inventory') ? handleRetryStoreReceipt : undefined} />

                  <MetricsOverview metrics={currentMetrics} />

                  <ScannerBar
                    items={currentOrderItems}
                    onScanMatch={handleScanMatch}
                    onOpenItemModal={openItemDetail}
                    lastScannedItem={lastScannedItem}
                  />

                  <ReceivingFilters metrics={filterMetrics} activeFilter={activeFilter} onChangeFilter={setActiveFilter}
                    categoryControl={
                      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
                        <ReceivingCategoryPicker key={selectedOrder.id} items={currentOrderItems} categories={categories}
                          selected={selectedCategory}
                          onSelect={code => setCategorySelection(code === null ? null : { orderId: selectedOrder.id, code })}
                          onRetry={() => {
                            setCategoryLookup(undefined);
                            setCategoryAttempt(attempt => attempt + 1);
                          }}
                        />
                        {selectedCategoryName && <button type="button"
                          className="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800 hover:bg-indigo-100 pointer-coarse:min-h-11"
                          aria-label={say(`清除品类筛选：${selectedCategoryName}`, `Zrušiť filter kategórie: ${selectedCategoryName}`)}
                          onClick={() => setCategorySelection(null)}>
                          <span className="[overflow-wrap:anywhere]">{selectedCategoryName}</span>
                          <X className="size-4 shrink-0" aria-hidden="true" />
                        </button>}
                      </div>
                    }
                  />

                  <PdaListView
                    newBarcodes={newBarcodes}
                    items={filteredCurrentOrderItems}
                    priceBasis={priceBasis}
                    onUpdateItem={handleUpdateItem}
                    onConfirmFull={handleFullReceipt}
                    canImportToStore={hasPerm('inventory')}
                    onSelectItemForDetail={setSelectedItemForDetail}
                    highlightedItemId={highlightedItemId}
                  />
                </div>
              )}

              {activeView === 'scan' && (
                <QuickScanView
                  newBarcodes={newBarcodes}
                  items={allOrdersItems}
                  onScanMatch={handleQuickScan}
                  onConfirmReceipt={handleQuickReceipt}
                  canImportToStore={hasPerm('inventory')}
                  results={quickScanResults}
                  inputSuspended={reauthRequired || isImportModalOpen || Boolean(reviewOrder) || isSwitchModalOpen}
                />
              )}

              {activeView === 'report' && (
                <AuditReportView
                  items={allOrdersItems}
                  metrics={currentMetrics}
                  priceBasis={priceBasis}
                  onNavigateToItem={handleNavigateToItem}
                  onExportPos={handleExportAllOrdersPos}
                  onExportAudit={handleExportAllOrdersAudit}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Bottom Navigation Menu — Perpetually Pinned */}
      <Sidebar
        inFlow={isQuickScan}
        activeOrdersCount={safeOrders.filter((o) => !isOrderCompleted(o)).length}
        workspace={workspace}
        setWorkspace={setWorkspace}
        activeView={activeView}
        setActiveView={setActiveView}
        financeView={financeView}
        setFinanceView={setFinanceView}
        onOpenStoreSwitch={() => setIsSwitchModalOpen(true)}
        moduleDomain={moduleDomain}
        onBackToModuleSelect={onBackToModuleSelect}
      />

      {/* Modals & Drawers */}
      {isImportModalOpen && <ImportModal
        canReplaceOrder={canDeleteOrder}
        targetOrderTitle={selectedOrder?.title}
        onClose={() => setIsImportModalOpen(false)}
        onImportItems={handleImportItems}
      />}
      {reviewOrder && <ReceivingPriceReview
        key={reviewOrder.id}
        order={reviewOrder}
        storeId={currentStore.id}
        onClose={() => setReviewOrder(null)}
        onConfirm={(prices) => handlePriceConfirmation(reviewOrder, prices)}
      />}

      {workspace === 'receiving' && activeView === 'items' && selectedItemForDetail && <ItemDetailDrawer
        key={selectedItemForDetail.id}
        item={selectedItemForDetail}
        isNewProduct={newBarcodes?.has(selectedItemForDetail.barcode)}
        onClose={() => setSelectedItemForDetail(null)}
        onSave={handleUpdateItem}
        onConfirmFull={handleFullReceipt}
        canImportToStore={hasPerm('inventory')}
        priceBasis={priceBasis}
      />}

      {currentStore && (
        <StoreSwitchModal
          isOpen={isSwitchModalOpen}
          onClose={() => setIsSwitchModalOpen(false)}
        />
      )}
    </div>
  );
}

function AppGate() {
  const { authReady, user, currentStore, hasPerm, t } = useIms();
  const [adminModuleOwner, setAdminModuleOwner] = useState<number | null>(null);
  const [moduleSelection, setModuleSelection] = useState<ModuleSelectionTarget | null>(null);

  useEffect(() => setAdminModuleOwner(null), [user?.id]);

  // Reset module selector whenever user logs in/out or switches store
  useEffect(() => {
    setModuleSelection(null);
  }, [user?.id, currentStore?.id]);

  if (!authReady) {
    return (
      <div className="min-h-[100dvh] bg-slate-50 flex items-center justify-center text-xs text-slate-500 gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
        <span>{t('loading')}</span>
      </div>
    );
  }

  if (!user) {
    return <StoreLoginScreen />;
  }

  const isAdmin = user.role === 'admin';
  const canUseLeave = hasPerm('leave') || hasPerm('attendance');
  if (isAdmin && (!canUseLeave || adminModuleOwner !== user.id)) {
    return <AdminWorkspace key={user.id}
      onOpenModules={canUseLeave ? () => setAdminModuleOwner(user.id) : undefined} />;
  }

  if (!currentStore) {
    return <StoreSelectScreen />;
  }

  if (user.role === 'director' || canUseLeave) {
    if (!moduleSelection || !isWorkspacePermitted(user, moduleSelection.workspace)) {
      return (
        <ModuleSelectScreen
          currentStore={currentStore}
          onSelect={setModuleSelection}
          onOpenAdmin={isAdmin ? () => setAdminModuleOwner(null) : undefined}
        />
      );
    }

    return (
      <AuthenticatedWorkspace
        key={`${user.id}-${currentStore.id}-${moduleSelection.domain}`}
        currentStore={currentStore}
        initialModuleSelection={moduleSelection}
        onBackToModuleSelect={() => setModuleSelection(null)}
      />
    );
  }

  return <AuthenticatedWorkspace key={`${user.id}-${currentStore.id}`} currentStore={currentStore} />;
}

interface SessionWorkspaceProps {
  userId: number | null;
  locked: boolean;
}

class SessionWorkspace extends React.Component<SessionWorkspaceProps> {
  private workspaceOwner: number | null = null;
  private focusTarget: HTMLElement | null = null;
  private focusFrame = 0;

  componentDidMount() {
    if (!this.props.locked) this.workspaceOwner = this.props.userId;
  }

  getSnapshotBeforeUpdate(previous: SessionWorkspaceProps) {
    // Applying inert and opening a modal can clear the active element during the DOM update.
    const active = document.activeElement;
    return this.props.locked && !previous.locked && active instanceof HTMLElement ? active : null;
  }

  componentDidUpdate(previous: SessionWorkspaceProps, _state: unknown, snapshot: HTMLElement | null) {
    if (this.props.locked) {
      if (!previous.locked) {
        window.cancelAnimationFrame(this.focusFrame);
        this.focusTarget = snapshot;
      }
      return;
    }

    this.workspaceOwner = this.props.userId;
    if (!previous.locked) return;
    const target = this.focusTarget;
    this.focusTarget = null;
    if (this.props.userId === null || previous.userId !== this.props.userId || !target?.isConnected) return;
    this.focusFrame = window.requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
  }

  componentWillUnmount() {
    window.cancelAnimationFrame(this.focusFrame);
  }

  render() {
    const { userId, locked } = this.props;
    return (
      <>
        <div inert={locked} aria-hidden={locked || undefined} className={locked ? 'opacity-0' : undefined}>
          {(!locked || this.workspaceOwner === userId) && <AppGate />}
        </div>
        {locked && <SessionUnlockDialog />}
      </>
    );
  }
}

function AppSessionGate() {
  const { user, reauthRequired } = useIms();
  return <SessionWorkspace userId={user?.id ?? null} locked={reauthRequired} />;
}

export default function App() {
  return (
    <ImsProvider>
      <AppSessionGate />
    </ImsProvider>
  );
}
