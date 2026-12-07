import { Router, type Request, type Response } from 'express';
import * as XLSX from 'xlsx';
import { GoogleGenAI, Type } from '@google/genai';
import type { StoreSessionInfo, UserSessionInfo } from '../../core/db/metaStore';
import {
  asyncHandler,
  conflictError,
  forbiddenError,
  notFoundError,
  sendSuccess,
  validationError,
} from '../../core/http/envelope';
import { buildFinanceSummary, getIncomeTotal } from './calculations';
import {
  classifyPaymentRow,
  enrichParsedRowsWithStoreMatches,
  extractPdfTokensFromBuffer,
  inferPeriodMonthFromSymbols,
  parsePaymentOrderTokens,
  parseSlovakDate,
  paymentOrderFileMaxBytes,
  type ParsedPaymentOrderResult,
  type ParsedPaymentOrderRow,
} from './paymentOrderParser';
import { buildFinanceOverview, previousFinancePeriod } from './overview';
import { FinanceStore } from './store';
import { financeClosingMonth, initFinanceClosing, saveFinanceClosing } from './closing';


const paymentOrderBatchMaxBytes = 7 * 1024 * 1024;
const paymentOrderBatchMaxFiles = 8;
let paymentOrderParseBusy = false;

function exclusivePaymentOrderParse(handler: (req: Request, res: Response) => Promise<void>) {
  return asyncHandler(async (req, res) => {
    if (paymentOrderParseBusy) throw conflictError('正在解析另一批付款文件，请稍后重试。');
    paymentOrderParseBusy = true;
    try {
      await handler(req, res);
    } finally {
      paymentOrderParseBusy = false;
    }
  });
}

function validatePaymentOrderFiles(rawFiles: unknown[]) {
  if (!rawFiles.length || rawFiles.length > paymentOrderBatchMaxFiles) {
    throw validationError('每次请上传 1 至 8 个付款单 PDF 或图片文件。');
  }
  let bytes = 0;
  return rawFiles.map((value) => {
    if (!value || typeof value !== 'object') throw validationError('付款文件格式无效。');
    const item = value as { fileName?: unknown; mimeType?: unknown; dataBase64?: unknown };
    const fileName = typeof item.fileName === 'string' ? item.fileName.trim().slice(0, 255) : '';
    const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
    const rawB64 = typeof item.dataBase64 === 'string'
      ? item.dataBase64.replace(/^data:[^;]{1,100};base64,/i, '').trim()
      : '';
    if (!rawB64 || rawB64.length > 4 * Math.ceil(paymentOrderFileMaxBytes / 3) ||
        rawB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawB64)) {
      throw validationError('付款文件编码无效或超过单个文件 6 MiB 的限制。');
    }
    const fileBytes = rawB64.length / 4 * 3 - (rawB64.endsWith('==') ? 2 : rawB64.endsWith('=') ? 1 : 0);
    bytes += fileBytes;
    if (fileBytes > paymentOrderFileMaxBytes || bytes > paymentOrderBatchMaxBytes) {
      throw validationError('单个付款文件不能超过 6 MiB，每批总大小不能超过 7 MiB。');
    }
    const isPdf = mimeType === 'application/pdf' || mimeType === 'application/x-pdf' ||
      /\.pdf$/i.test(fileName) || (!mimeType && !fileName);
    if (!isPdf && mimeType && !/^image\/[a-z0-9.+-]{1,40}$/.test(mimeType)) {
      throw validationError('请上传付款单 PDF 或图片文件。');
    }
    return { fileName: fileName || (isPdf ? 'payment-order.pdf' : 'payment-order-image'), mimeType, rawB64, isPdf };
  });
}

export function getTodayBratislava(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getDefaultFromBratislava(): string {
  const d = new Date(Date.now() - 29 * 86400_000);
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function parsePositiveId(raw: string, label = 'ID'): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw validationError(`无效的 ${label}`);
  }
  return id;
}

function parseDateFilter(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw validationError('日期筛选格式必须为 YYYY-MM-DD');
  }
  return s;
}

function runValidated<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err: any) {
    if (err?.statusCode) throw err;
    throw validationError(err?.message || '参数校验失败');
  }
}

export function createFinanceRouter(financeStore: FinanceStore): Router {
  const router = Router();

  const resolveContext = (req: any) => {
    const store = req.storeSession as StoreSessionInfo;
    const userSession = req.userSession as UserSessionInfo;
    financeStore.syncStoresList(userSession.availableStores);
    financeStore.ensureStore(store.storeId, store.storeName);
    return { store, userSession };
  };

  initFinanceClosing(financeStore.db);
  router.get('/closing', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, financeClosingMonth(financeStore, store.storeId, req.query.month, getTodayBratislava()));
  }));
  router.post('/closing/:month', asyncHandler(async (req, res) => {
    const { store, userSession } = resolveContext(req);
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, saveFinanceClosing(financeStore, store.storeId, userSession.user.id,
      req.params.month, getTodayBratislava(), req.body ?? {}));
  }));

  // ===== Summary & Export =====

  router.get(
    '/summary',
    asyncHandler(async (req, res) => {
      const { store, userSession } = resolveContext(req);
      const from = parseDateFilter(req.query.from) || getDefaultFromBratislava();
      const to = parseDateFilter(req.query.to) || getTodayBratislava();
      previousFinancePeriod(from, to);
      const granularity = req.query.granularity === 'month' ? 'month' : 'day';
      const scopeAll = req.query.storeScope === 'all';
      const storeIds = scopeAll
        ? userSession.availableStores.map((s) => s.id)
        : [store.storeId];

      const incomes = financeStore.listIncome({ storeIds, from, to });
      const expenses = financeStore.listExpense({ storeIds, from, to });
      const expenseTypes = financeStore.listExpenseTypes();
      const payrolls = financeStore.listPayroll({ storeIds, from, to });
      const insurancePayments = financeStore.listInsurancePayments({ storeIds, from, to });
      const taxPayments = financeStore.listTaxPayments({ storeIds, from, to });
      const leaves = financeStore.listLeave({ storeIds, from, to });

      const summary = buildFinanceSummary({
        from,
        to,
        granularity,
        todayIso: getTodayBratislava(),
        incomes,
        expenses,
        expenseTypes,
        payrolls,
        insurancePayments,
        taxPayments,
        leaves,
      });

      const stores = userSession.availableStores.filter(item => storeIds.includes(item.id));
      res.set('Cache-Control', 'no-store');
      sendSuccess(res, {
        ...summary,
        overview: buildFinanceOverview(financeStore, stores, from, to, getTodayBratislava(), incomes, expenses),
        storeScope: scopeAll ? 'all' : 'current',
        storeCount: storeIds.length,
      });
    })
  );

  router.get('/summary/detail', asyncHandler(async (req, res) => {
    const { store, userSession } = resolveContext(req);
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    previousFinancePeriod(from, to);
    const storeIds = req.query.storeScope === 'all' ? userSession.availableStores.map(item => item.id) : [store.storeId];
    res.set('Cache-Control', 'no-store');
    if (req.query.kind === 'income') {
      sendSuccess(res, { rows: financeStore.listIncome({ storeIds, from, to }) });
    } else if (req.query.kind === 'expense') {
      sendSuccess(res, { rows: financeStore.listExpense({ storeIds, from, to }) });
    } else {
      throw validationError('请选择收入或支出明细');
    }
  }));

  router.get(
    '/export',
    asyncHandler(async (req, res) => {
      const { store, userSession } = resolveContext(req);
      const from = parseDateFilter(req.query.from) || getDefaultFromBratislava();
      const to = parseDateFilter(req.query.to) || getTodayBratislava();
      previousFinancePeriod(from, to);
      const scopeAll = req.query.storeScope === 'all';
      const storeIds = scopeAll ? userSession.availableStores.map((s) => s.id) : [store.storeId];

      const incomes = financeStore.listIncome({ storeIds, from, to });
      const expenses = financeStore.listExpense({ storeIds, from, to });
      const expenseTypes = financeStore.listExpenseTypes();
      const payrolls = financeStore.listPayroll({ storeIds, from, to });
      const insurancePayments = financeStore.listInsurancePayments({ storeIds, from, to });
      const taxPayments = financeStore.listTaxPayments({ storeIds, from, to });
      const leaves = financeStore.listLeave({ storeIds, from, to });

      const summary = buildFinanceSummary({
        from,
        to,
        granularity: 'month',
        todayIso: getTodayBratislava(),
        incomes,
        expenses,
        expenseTypes,
        payrolls,
        insurancePayments,
        taxPayments,
        leaves,
      });

      const stores = userSession.availableStores.filter(item => storeIds.includes(item.id));
      const overview = buildFinanceOverview(financeStore, stores, from, to, getTodayBratislava(), incomes, expenses, true);
      const storeNames = new Map(stores.map(item => [item.id, item.storeName]));
      const wb = XLSX.utils.book_new();

      const summaryRows = [
        { 指标: '统计区间', 数值: `${from} ~ ${to}` },
        { 指标: '门店范围', 数值: stores.map(item => item.storeName).join('、') },
        { 指标: '对比期间', 数值: `${overview.comparison.from} ~ ${overview.comparison.to}` },
        { 指标: '登记收入（现金＋刷卡） (EUR)', 数值: summary.kpis.totalIncome },
        { 指标: '对比期登记收入 (EUR)', 数值: overview.comparison.hasData ? overview.comparison.income : '' },
        { 指标: '对比期含税支出 (EUR)', 数值: overview.comparison.hasData ? overview.comparison.expense : '' },
        { 指标: '对比期收支差额 (EUR)', 数值: overview.comparison.hasData ? overview.comparison.balance : '' },
        { 指标: '现金收入 (EUR)', 数值: summary.kpis.cashIncome },
        { 指标: '刷卡收入 (EUR)', 数值: summary.kpis.cardIncome },
        { 指标: '对公收入（单独统计） (EUR)', 数值: summary.kpis.publicRevenue },
        { 指标: '销项 VAT (EUR)', 数值: summary.kpis.outputVat },
        { 指标: '含税支出（按单据日期） (EUR)', 数值: summary.kpis.totalExpense },
        { 指标: '未税支出净额 (EUR)', 数值: summary.kpis.expenseNet },
        { 指标: '进项 VAT (EUR)', 数值: summary.kpis.inputVat },
        { 指标: '收支差额 (EUR)', 数值: summary.kpis.netBalance },
        { 指标: '当前待付款查询日期', 数值: overview.asOf },
        { 指标: '当前待付款（含以前期间） (EUR)', 数值: overview.payableTotal },
        { 指标: '工资发放合计 (EUR)', 数值: summary.kpis.payrollTotal },
        { 指标: '保险缴费合计 (EUR)', 数值: summary.kpis.insuranceTotal },
        { 指标: '税款缴纳合计 (EUR)', 数值: summary.kpis.taxPaymentsTotal },
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), '收支总结');

      const incomeRows = incomes.map((r) => ({
        ID: r.id,
        门店: storeNames.get(r.store_id) ?? r.store_id,
        日期: r.txn_date,
        现金: r.cash_amount,
        刷卡: r.card_amount,
        对公收入: r.public_revenue,
        合计收入: getIncomeTotal(r),
        VAT税额: r.vat_amount,
        备注: r.note,
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(incomeRows), '收入明细');

      const expenseRows = expenses.map((r) => ({
        ID: r.id,
        门店ID: r.store_id,
        发票日期: r.invoice_date,
        支出类型: r.expense_type_name || '',
        往来公司: r.invoice_company_name || '',
        发票号: r.invoice_no,
        未税金额: r.net_amount,
        VAT税率: r.vat_rate,
        VAT税额: r.vat_amount,
        含税总额: r.total_amount,
        付款方式: r.pay_method,
        付款状态: r.pay_status,
        到期日期: r.due_date,
        备注: r.note,
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenseRows), '支出明细');

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(overview.stores.map(row => ({
        门店: row.storeName, 登记收入: row.income, 对公收入: row.publicIncome, 含税支出: row.expense,
        收支差额: row.balance, 当前待付款: row.payable, 日结待处理天数: row.openDays,
      }))), '分店对比');
      const groups = { overdue: '已逾期', dueSoon: '7 天内到期', later: '稍后到期', noDate: '未填到期日' };
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(overview.awaitingPayment.map(row => ({
        门店: storeNames.get(row.store_id), 对方: row.invoice_company_name || row.expense_type_name,
        单据编号: row.invoice_no || row.id, 到期日期: row.due_date, 到期分组: groups[row.group], 待付金额: row.total_amount,
      }))), '当前待付款');
      const statuses = { missing: '收入未登记', pending: '日结待确认', changed: '日结待复核', rest: '休息日', confirmed: '已确认' };
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(overview.closingDetails.map(({ storeId, day }) => ({
        门店: storeNames.get(storeId), 日期: day.date, 状态: statuses[day.status],
        现金收入: day.cash === null ? '' : day.cash / 100, 刷卡收入: day.card === null ? '' : day.card / 100,
        对公收入: day.publicIncome === null ? '' : day.publicIncome / 100, 含税支出: day.expense / 100,
        收银机留存: day.drawer === null ? '' : day.drawer / 100, 取走现金: day.take === null ? '' : day.take / 100,
      }))), '日结明细');

      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="finance_${store.storeCode}_${from}_${to}.xlsx"`
      );
      res.send(buf);
    })
  );

  // ===== Income =====

  router.get(
    '/income',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const from = parseDateFilter(req.query.from);
      const to = parseDateFilter(req.query.to);
      const q = req.query.q ? String(req.query.q) : undefined;
      const rows = financeStore.listIncome({ storeIds: [store.storeId], from, to, q });
      sendSuccess(res, { rows });
    })
  );

  router.post(
    '/income',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const created = runValidated(() => financeStore.createIncome(store.storeId, req.body));
      sendSuccess(res, created, 201);
    })
  );

  router.patch(
    '/income/:id',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const id = parsePositiveId(req.params.id, '收入记录 ID');
      const updated = runValidated(() => financeStore.updateIncome(id, store.storeId, req.body));
      if (!updated) throw notFoundError('收入记录不存在或不属于当前门店');
      sendSuccess(res, updated);
    })
  );

  router.delete(
    '/income/:id',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const id = parsePositiveId(req.params.id, '收入记录 ID');
      const ok = financeStore.deleteIncome(id, store.storeId);
      if (!ok) throw notFoundError('收入记录不存在或不属于当前门店');
      sendSuccess(res, { deleted: true });
    })
  );

  // ===== Expense =====

  router.get(
    '/expense',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const from = parseDateFilter(req.query.from);
      const to = parseDateFilter(req.query.to);
      const expenseTypeId = req.query.expenseTypeId ? Number(req.query.expenseTypeId) : null;
      const payStatus = req.query.payStatus ? String(req.query.payStatus).trim() : undefined;
      const payMethod = req.query.payMethod ? String(req.query.payMethod).trim() : undefined;
      const q = req.query.q ? String(req.query.q) : undefined;
      const rows = financeStore.listExpense({
        storeIds: [store.storeId],
        from,
        to,
        expenseTypeId,
        payStatus,
        payMethod,
        q,
      });
      sendSuccess(res, { rows });
    })
  );

  router.post(
    '/expense',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const created = runValidated(() => financeStore.createExpense(store.storeId, req.body));
      sendSuccess(res, created, 201);
    })
  );

  router.patch(
    '/expense/:id',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const id = parsePositiveId(req.params.id, '支出记录 ID');
      const updated = runValidated(() => financeStore.updateExpense(id, store.storeId, req.body));
      if (!updated) throw notFoundError('支出记录不存在或不属于当前门店');
      sendSuccess(res, updated);
    })
  );

  router.delete(
    '/expense/:id',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const id = parsePositiveId(req.params.id, '支出记录 ID');
      const ok = financeStore.deleteExpense(id, store.storeId);
      if (!ok) throw notFoundError('支出记录不存在或不属于当前门店');
      sendSuccess(res, { deleted: true });
    })
  );

  // ===== Expense Types =====

  router.get('/expense-types', asyncHandler(async (req, res) => {
    resolveContext(req);
    sendSuccess(res, { rows: financeStore.listExpenseTypes() });
  }));

  router.post('/expense-types', asyncHandler(async (req, res) => {
    resolveContext(req);
    const created = runValidated(() => financeStore.createExpenseType(req.body));
    sendSuccess(res, created, 201);
  }));

  router.patch('/expense-types/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '支出类型 ID');
    const updated = runValidated(() => financeStore.updateExpenseType(id, req.body));
    if (!updated) throw notFoundError('支出类型不存在');
    sendSuccess(res, updated);
  }));

  router.delete('/expense-types/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '支出类型 ID');
    if (!financeStore.deleteExpenseType(id)) throw notFoundError('支出类型不存在');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Tax Types =====

  router.get('/tax-types', asyncHandler(async (req, res) => {
    resolveContext(req);
    sendSuccess(res, { rows: financeStore.listTaxTypes() });
  }));

  router.post('/tax-types', asyncHandler(async (req, res) => {
    resolveContext(req);
    const created = runValidated(() => financeStore.createTaxType(req.body));
    sendSuccess(res, created, 201);
  }));

  router.patch('/tax-types/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '税务种类 ID');
    const updated = runValidated(() => financeStore.updateTaxType(id, req.body));
    if (!updated) throw notFoundError('税务种类不存在');
    sendSuccess(res, updated);
  }));

  router.delete('/tax-types/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '税务种类 ID');
    if (!financeStore.deleteTaxType(id)) throw notFoundError('税务种类不存在');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Invoice Companies =====

  router.get('/invoice-companies', asyncHandler(async (req, res) => {
    resolveContext(req);
    sendSuccess(res, { rows: financeStore.listInvoiceCompanies() });
  }));

  router.post('/invoice-companies', asyncHandler(async (req, res) => {
    resolveContext(req);
    const created = runValidated(() => financeStore.createInvoiceCompany(req.body));
    sendSuccess(res, created, 201);
  }));

  router.patch('/invoice-companies/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '发票往来公司 ID');
    const updated = runValidated(() => financeStore.updateInvoiceCompany(id, req.body));
    if (!updated) throw notFoundError('发票往来公司不存在');
    sendSuccess(res, updated);
  }));

  router.delete('/invoice-companies/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '发票往来公司 ID');
    if (!financeStore.deleteInvoiceCompany(id)) throw notFoundError('发票往来公司不存在');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Insurance Companies & Payments =====

  router.get('/insurance-companies', asyncHandler(async (req, res) => {
    resolveContext(req);
    sendSuccess(res, { rows: financeStore.listInsuranceCompanies() });
  }));

  router.post('/insurance-companies', asyncHandler(async (req, res) => {
    resolveContext(req);
    const created = runValidated(() => financeStore.createInsuranceCompany(req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/insurance-companies/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '保险公司 ID');
    if (!financeStore.deleteInsuranceCompany(id)) throw notFoundError('保险公司不存在');
    sendSuccess(res, { deleted: true });
  }));

  router.get('/insurance-payments', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const rows = financeStore.listInsurancePayments({ storeIds: [store.storeId] });
    sendSuccess(res, { rows });
  }));

  router.post('/insurance-payments', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const created = runValidated(() => financeStore.createInsurancePayment(store.storeId, req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/insurance-payments/:id', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '保险缴费记录 ID');
    if (!financeStore.deleteInsurancePayment(id, store.storeId)) throw notFoundError('保险缴费记录不存在');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Employees, Leave & Payroll =====

  router.get('/employees', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    sendSuccess(res, { rows: financeStore.listEmployees([store.storeId]) });
  }));

  router.post('/employees', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const created = runValidated(() => financeStore.createEmployee(store.storeId, req.body));
    sendSuccess(res, created, 201);
  }));

  router.patch('/employees/:id', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '员工 ID');
    const updated = runValidated(() => financeStore.updateEmployee(id, store.storeId, req.body));
    if (!updated) throw notFoundError('员工档案不存在或不属于当前门店');
    sendSuccess(res, updated);
  }));

  router.delete('/employees/:id', asyncHandler(async (req, res) => {
    const { store, userSession } = resolveContext(req);
    if (userSession.user.role !== 'admin') throw forbiddenError('仅系统管理员可永久删除员工档案');
    const id = parsePositiveId(req.params.id, '员工 ID');
    if (!financeStore.getEmployeeById(id, store.storeId) || !financeStore.deleteEmployeeById(id)) {
      throw notFoundError('员工档案不存在或不属于当前门店');
    }
    sendSuccess(res, { deleted: true });
  }));

  router.patch('/employees/:id/status', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '员工 ID');
    const active: unknown = req.body?.active;
    if (typeof active !== 'boolean') throw validationError('无效的档案状态');
    if (!financeStore.setEmployeeActive(id, active, store.storeId)) {
      throw notFoundError('员工档案不存在或不属于当前门店');
    }
    sendSuccess(res, { active });
  }));

  router.get('/leave', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    sendSuccess(res, { rows: financeStore.listLeave({ storeIds: [store.storeId] }) });
  }));

  router.post('/leave', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const created = runValidated(() => financeStore.createLeave(store.storeId, req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/leave/:id', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '请假记录 ID');
    if (!financeStore.deleteLeave(id, store.storeId)) throw notFoundError('请假记录不存在或不属于当前门店');
    sendSuccess(res, { deleted: true });
  }));

  router.get('/payroll', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const month = req.query.month ? String(req.query.month).trim() : undefined;
    sendSuccess(res, { rows: financeStore.listPayroll({ storeIds: [store.storeId], month }) });
  }));

  router.post('/payroll', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const created = runValidated(() => financeStore.createPayroll(store.storeId, req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/payroll/:id', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '工资记录 ID');
    if (!financeStore.deletePayroll(id, store.storeId)) throw notFoundError('工资记录不存在或不属于当前门店');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Tax Payments =====

  router.get('/tax-payments', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    sendSuccess(res, { rows: financeStore.listTaxPayments({ storeIds: [store.storeId] }) });
  }));

  router.get('/tax-payments/legacy', asyncHandler(async (req, res) => {
    const { userSession } = resolveContext(req);
    if (userSession.user.role !== 'director' || !userSession.user.allStores) {
      throw forbiddenError('仅有全部门店权限的经理可以查看未归属门店的历史税款');
    }
    sendSuccess(res, { rows: financeStore.listLegacyTaxPayments() });
  }));

  router.post('/tax-payments', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const created = runValidated(() => financeStore.createTaxPayment(store.storeId, req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/tax-payments/:id', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const id = parsePositiveId(req.params.id, '税款记录 ID');
    if (!financeStore.deleteTaxPayment(id, store.storeId)) throw notFoundError('税款记录不存在或不属于当前门店');
    sendSuccess(res, { deleted: true });
  }));

  // ===== 3-Level Categories =====

  router.get('/categories', asyncHandler(async (req, res) => {
    resolveContext(req);
    sendSuccess(res, { rows: financeStore.listCategories() });
  }));

  router.post('/categories', asyncHandler(async (req, res) => {
    resolveContext(req);
    const created = runValidated(() => financeStore.createCategory(req.body));
    sendSuccess(res, created, 201);
  }));

  router.delete('/categories/:id', asyncHandler(async (req, res) => {
    resolveContext(req);
    const id = parsePositiveId(req.params.id, '三级分类 ID');
    if (!financeStore.deleteCategory(id)) throw notFoundError('分类记录不存在');
    sendSuccess(res, { deleted: true });
  }));

  // ===== Store Finance Profile (stores table) =====

  router.get('/store-profile', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    sendSuccess(res, financeStore.getStoreProfile(store.storeId, store.storeName));
  }));

  router.patch('/store-profile', asyncHandler(async (req, res) => {
    const { store } = resolveContext(req);
    const updated = financeStore.updateStoreProfile(
      store.storeId,
      {
        tax_id: req.body?.tax_id,
        contact: req.body?.contact,
        note: req.body?.note,
      },
      store.storeName
    );
    sendSuccess(res, updated);
  }));

  // ===== Payment Order PDF / Image Parse & Batch Commit =====

  router.post(
    '/payment-order/parse',
    exclusivePaymentOrderParse(async (req, res) => {
      const defaultPayStatus = req.body?.defaultPayStatus === 'unpaid' ? 'unpaid' : 'paid';
      const rawFiles = Array.isArray(req.body?.files)
        ? req.body.files
        : req.body?.dataBase64
        ? [req.body]
        : [];

      const files = validatePaymentOrderFiles(rawFiles);
      const { store } = resolveContext(req);
      const disconnect = new AbortController();
      res.once('close', () => disconnect.abort());
      const deadline = AbortSignal.any([disconnect.signal, AbortSignal.timeout(45_000)]);

      const employees = financeStore.listEmployees([store.storeId]);
      const insuranceCompanies = financeStore.listInsuranceCompanies();

      const results: Array<{
        fileName: string;
        template: string;
        templateLabel: string;
        payerName: string;
        payerIban: string;
        dueDate: string;
        issueDate: string;
        currency: string;
        declaredTotal: number | null;
        computedTotal: number;
        rowCount: number;
        warning?: string;
      }> = [];

      const collectedRows: ParsedPaymentOrderRow[] = [];
      let rowCounter = 1;

      for (const { fileName, mimeType, rawB64, isPdf } of files) {
        let parsed: ParsedPaymentOrderResult | null = null;
        let warning: string | undefined;

        if (deadline.aborted) {
          warning = '付款文件解析已取消或达到批次时限，请分批上传。';
        } else if (isPdf) {
          try {
            const pages = await extractPdfTokensFromBuffer(Buffer.from(rawB64, 'base64'), deadline);
            parsed = parsePaymentOrderTokens(pages, defaultPayStatus);
          } catch (error) {
            warning = error instanceof Error ? error.message : '无法读取付款 PDF，请手动填写。';
          }
        }

        // Keep failed or over-limit local PDFs out of the optional cloud fallback.
        const needsFallback = !parsed || parsed.template === 'unknown' || parsed.rows.length === 0;
        if (!warning && !deadline.aborted && needsFallback && process.env.GEMINI_API_KEY) {
          try {
            const ai = new GoogleGenAI({
              apiKey: process.env.GEMINI_API_KEY,
              httpOptions: {
                headers: {
                  'User-Agent': 'aistudio-build',
                },
              },
            });
            const prompt = `你是斯洛伐克企业银行批量付款单与工资单识别助手。请从上传的文件中提取付款明细行和汇总信息。
规则：
1. amount 必须是数字（例如 809.54），不要货币符号。
2. dueDate 为 ISO 日期 YYYY-MM-DD（如无则留空）。
3. 尽可能完整提取 recipientName（收款人/机构名称）、iban、bic、vs（Variabilný symbol）、ks（Konštantný symbol）、ss（Špecifický symbol）、message（Správa pre príjemcu / Text）。`;

            const response = await ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: [
                {
                  inlineData: {
                    mimeType: isPdf ? 'application/pdf' : mimeType || 'image/jpeg',
                    data: rawB64,
                  },
                },
                { text: prompt },
              ],
              config: {
                abortSignal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]),
                maxOutputTokens: 8192,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    payerName: { type: Type.STRING },
                    payerIban: { type: Type.STRING },
                    dueDate: { type: Type.STRING },
                    declaredTotal: { type: Type.NUMBER },
                    rows: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          recipientName: { type: Type.STRING },
                          amount: { type: Type.NUMBER },
                          iban: { type: Type.STRING },
                          bic: { type: Type.STRING },
                          vs: { type: Type.STRING },
                          ks: { type: Type.STRING },
                          ss: { type: Type.STRING },
                          message: { type: Type.STRING },
                        },
                        required: ['amount'],
                      },
                    },
                  },
                },
              },
            });

            const jsonText = response.text ? response.text.trim() : '';
            if (jsonText) {
              const aiData = JSON.parse(jsonText);
              const aiDueDate = parseSlovakDate(aiData.dueDate || '') || new Intl.DateTimeFormat('sv-SE', {
                timeZone: 'Europe/Bratislava',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              }).format(new Date());

              const aiRowsRaw: any[] = Array.isArray(aiData.rows) ? aiData.rows.slice(0, 200) : [];
              const mappedRows: ParsedPaymentOrderRow[] = aiRowsRaw
                .filter((r) => Number(r?.amount) > 0)
                .map((r, idx) => {
                  const rec = String(r.recipientName || '').trim();
                  const msg = String(r.message || '').trim();
                  const vs = String(r.vs || '').trim();
                  const ks = String(r.ks || '').trim();
                  const ss = String(r.ss || '').trim();
                  const iban = String(r.iban || '').trim();
                  const bic = String(r.bic || '').trim();
                  const classified = classifyPaymentRow({ recipientName: rec, message: msg, vs, ks });
                  const month = inferPeriodMonthFromSymbols(vs, ss, aiDueDate);
                  const amount = Math.round((Number(r.amount) + Number.EPSILON) * 100) / 100;
                  const symStr = [vs ? `VS:${vs}` : '', ks ? `KS:${ks}` : '', ss ? `SS:${ss}` : ''].filter(Boolean).join(' ');
                  return {
                    tempId: `ai-row-${idx + 1}`,
                    selected: true,
                    category: classified.category,
                    recipient_name: classified.cleanRecipient,
                    amount,
                    iban,
                    bic,
                    vs,
                    ks,
                    ss,
                    message: msg,
                    payment_date: aiDueDate,
                    month,
                    pay_status: defaultPayStatus,
                    employee_id: null,
                    insurance_company_id: null,
                    insurance_type: classified.insuranceType,
                    tax_type: classified.taxType,
                    note: [msg, iban ? `IBAN ${iban}` : '', symStr].filter(Boolean).join(' · '),
                  };
                });

              parsed = {
                template: 'gemini_ai',
                templateLabel: 'AI 智能识别付款单',
                payerName: String(aiData.payerName || '').trim(),
                payerIban: String(aiData.payerIban || '').trim(),
                dueDate: aiDueDate,
                issueDate: aiDueDate,
                currency: 'EUR',
                declaredTotal:
                  typeof aiData.declaredTotal === 'number' && Number.isFinite(aiData.declaredTotal)
                    ? Math.round(aiData.declaredTotal * 100) / 100
                    : null,
                computedTotal:
                  Math.round(mappedRows.reduce((s, r) => s + r.amount, 0) * 100) / 100,
                rows: mappedRows,
              };
            }
          } catch {
            warning = 'AI 识别失败或超时，请检查文件清晰度或手动填写表格';
          }
        } else if (!warning && needsFallback) {
          warning = isPdf
            ? '未能匹配已知 PDF 模板（可能是扫描版 PDF），请直接在下方 Excel 表格中手动填写或粘贴录入'
            : '图片格式需配合 GEMINI_API_KEY 进行识别，请改传原版银行 PDF 或直接在表格中填写';
        }

        const safeParsed: ParsedPaymentOrderResult = parsed ?? {
          template: 'unknown',
          templateLabel: '未识别模板',
          payerName: '',
          payerIban: '',
          dueDate: '',
          issueDate: '',
          currency: 'EUR',
          declaredTotal: null,
          computedTotal: 0,
          rows: [],
        };

        for (const r of safeParsed.rows) {
          collectedRows.push({
            ...r,
            tempId: `po-row-${rowCounter++}`,
          });
        }

        results.push({
          fileName,
          template: safeParsed.template,
          templateLabel: safeParsed.templateLabel,
          payerName: safeParsed.payerName,
          payerIban: safeParsed.payerIban,
          dueDate: safeParsed.dueDate,
          issueDate: safeParsed.issueDate,
          currency: safeParsed.currency,
          declaredTotal: safeParsed.declaredTotal,
          computedTotal: safeParsed.computedTotal,
          rowCount: safeParsed.rows.length,
          warning,
        });
      }

      const enrichedRows = enrichParsedRowsWithStoreMatches(
        collectedRows,
        employees,
        insuranceCompanies
      );

      const totalComputed =
        Math.round(enrichedRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
      const allHaveDeclared = results.length > 0 && results.every((r) => r.declaredTotal !== null);
      const declaredTotal = allHaveDeclared
        ? Math.round(results.reduce((s, r) => s + (r.declaredTotal || 0), 0) * 100) / 100
        : null;

      sendSuccess(res, {
        results,
        rows: enrichedRows,
        totalComputed,
        declaredTotal,
        fileCount: results.length,
      });
    })
  );

  router.post(
    '/payment-order/commit',
    asyncHandler(async (req, res) => {
      const { store } = resolveContext(req);
      const rows = req.body?.rows;
      const summary = runValidated(() =>
        financeStore.commitPaymentOrderBatch(store.storeId, rows)
      );
      sendSuccess(res, summary, 201);
    })
  );

  return router;
}
