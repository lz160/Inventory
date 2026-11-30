import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { createTestImsApp } from '../../src/imsApp';
import { MetaStore } from '../../src/core/db/metaStore';
import { SqliteSandbox } from '../../src/core/db/sqliteSandbox';
import { FinanceStore } from '../../src/modules/finance/store';

let server: http.Server;
let baseUrl = '';
let sandbox: SqliteSandbox;
let metaStore: MetaStore;
let financeStore: FinanceStore;
let adminToken = '';
let directorToken = '';
let staffToken = '';

async function reqJson(path: string, init: RequestInit = {}, tokenOverride?: string | null) {
  const token = tokenOverride === undefined ? directorToken : tokenOverride;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
  });
  const body = await res.json();
  return { status: res.status, body };
}

describe('Finance Module & Director (经理) Role E2E Integration Tests', () => {
  before(async () => {
    sandbox = new SqliteSandbox(':memory:', true);
    metaStore = new MetaStore(':memory:');
    financeStore = new FinanceStore(':memory:', false);

    const app = createTestImsApp({
      dbMode: 'sqlite-seed',
      sandbox,
      metaStore,
      financeStore,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const boot = await reqJson(
      '/api/auth/bootstrap',
      {
        method: 'POST',
        body: JSON.stringify({
          username: 'admin',
          displayName: 'System Admin',
          password: 'AdminPass123!',
          storeCode: 'MAIN01',
          storeName: 'Test Main Store',
        }),
      },
      null
    );
    assert.equal(boot.status, 201);
    adminToken = boot.body.data.token;

    // Create a Director (经理) user without manually passing permissions -> should get default full ops + finance
    const createDirector = await reqJson(
      '/api/users',
      {
        method: 'POST',
        body: JSON.stringify({
          username: 'director01',
          displayName: '总经理',
          password: 'DirPass123!!',
          role: 'director',
          allStores: true,
          assignedStoreIds: [],
          isActive: true,
        }),
      },
      adminToken
    );
    assert.equal(createDirector.status, 201);
    assert.equal(createDirector.body.data.role, 'director');
    assert.deepEqual(createDirector.body.data.permissions, [
      'receiving',
      'inventory',
      'stocktake',
      'sales',
      'finance',
    ]);

    // Create a Staff user without finance permission
    const createStaff = await reqJson(
      '/api/users',
      {
        method: 'POST',
        body: JSON.stringify({
          username: 'staff01',
          displayName: '店员',
          password: 'StaffPass123!',
          role: 'staff',
          allStores: false,
          assignedStoreIds: [1],
          isActive: true,
        }),
      },
      adminToken
    );
    assert.equal(createStaff.status, 201);

    const dirLogin = await reqJson(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username: 'director01', password: 'DirPass123!!' }),
      },
      null
    );
    assert.equal(dirLogin.status, 200);
    directorToken = dirLogin.body.data.token;

    const dirStore = await reqJson(
      '/api/auth/select-store',
      {
        method: 'POST',
        body: JSON.stringify({ storeId: 1 }),
      },
      directorToken
    );
    assert.equal(dirStore.status, 200);

    const staffLogin = await reqJson(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username: 'staff01', password: 'StaffPass123!' }),
      },
      null
    );
    staffToken = staffLogin.body.data.token;
    await reqJson(
      '/api/auth/select-store',
      {
        method: 'POST',
        body: JSON.stringify({ storeId: 1 }),
      },
      staffToken
    );
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    financeStore.close();
    metaStore.close();
    sandbox.close();
  });

  it('AC-RBAC-DIR: Director has receiving/inventory/stocktake/sales/finance and is blocked from db_settings & user_mgmt', async () => {
    // Allowed operational modules
    assert.equal((await reqJson('/api/g1/products?page=1&pageSize=5')).status, 200);
    assert.equal((await reqJson('/api/stocktakes')).status, 200);
    assert.equal((await reqJson('/api/sales/summary?from=2026-01-01&to=2026-01-31')).status, 200);
    assert.equal((await reqJson('/api/finance/summary?from=2026-01-01&to=2026-12-31')).status, 200);

    // Forbidden admin modules
    assert.equal((await reqJson('/api/ims/db-config')).status, 403);
    assert.equal((await reqJson('/api/users')).status, 403);
    assert.equal((await reqJson('/api/employees')).status, 403);
    assert.equal(
      (
        await reqJson('/api/stores', {
          method: 'POST',
          body: JSON.stringify({ storeCode: 'X99', storeName: 'Unauthorized' }),
        })
      ).status,
      403
    );

    // Admin can manage employees via /api/employees without activeStore selected
    const adminEmpCreate = await reqJson(
      '/api/employees',
      {
        method: 'POST',
        body: JSON.stringify({
          store_id: 1,
          name: 'Admin Managed Employee',
          position: '收银员',
          phone: '+421 900 111 222',
          start_date: '2026-04-01',
          note: 'Admin created',
        }),
      },
      adminToken
    );
    assert.equal(adminEmpCreate.status, 201);
    assert.equal(adminEmpCreate.body.data.storeCode, 'MAIN01');
    const createdAdminEmpId = adminEmpCreate.body.data.id;

    // Finance view sees the employee created by Admin
    const financeEmpList = await reqJson('/api/finance/employees');
    assert.equal(financeEmpList.status, 200);
    assert.ok(financeEmpList.body.data.rows.some((r: any) => r.id === createdAdminEmpId));

    const adminEmpDel = await reqJson(`/api/employees/${createdAdminEmpId}`, { method: 'DELETE' }, adminToken);
    assert.equal(adminEmpDel.status, 200);

    // Staff without finance perm is blocked from /api/finance/* and /api/employees
    assert.equal((await reqJson('/api/finance/income', {}, staffToken)).status, 403);
    assert.equal((await reqJson('/api/finance/summary', {}, staffToken)).status, 403);
    assert.equal((await reqJson('/api/employees', {}, staffToken)).status, 403);
  });

  it('AC-FIN-01..06: Full CRUD across Income, Expense, HR, Insurance, Tax, Dictionaries, Summary & XLSX export', async () => {
    // 1. Dictionaries: expense_types, invoice_companies, insurance_companies, categories, store-profile
    const etRes = await reqJson('/api/finance/expense-types', {
      method: 'POST',
      body: JSON.stringify({ name: '冷链运输费' }),
    });
    assert.equal(etRes.status, 201);
    assert.equal(etRes.body.data.name, '冷链运输费');
    assert.equal(etRes.body.data.default_vat_rate, undefined);
    const expenseTypeId = etRes.body.data.id;

    const invCoRes = await reqJson('/api/finance/invoice-companies', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bratislava Logistics', tax_id: 'SK202000111', payment_term: 15 }),
    });
    assert.equal(invCoRes.status, 201);
    const invoiceCompanyId = invCoRes.body.data.id;

    const insCoRes = await reqJson('/api/finance/insurance-companies', {
      method: 'POST',
      body: JSON.stringify({ name: 'Union Poisťovňa', note: '员工医疗险' }),
    });
    assert.equal(insCoRes.status, 201);
    const insuranceCompanyId = insCoRes.body.data.id;

    const catRes = await reqJson('/api/finance/categories', {
      method: 'POST',
      body: JSON.stringify({ level1: '物流费', level2: '干线配送', level3: '冷链车次' }),
    });
    assert.equal(catRes.status, 201);

    const profRes = await reqJson('/api/finance/store-profile', {
      method: 'PATCH',
      body: JSON.stringify({ tax_id: 'SK999888777', contact: '+421 900 123 456' }),
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.body.data.tax_id, 'SK999888777');

    // 2. Income CRUD (VAT computed strictly on public_revenue)
    const incCreate = await reqJson('/api/finance/income', {
      method: 'POST',
      body: JSON.stringify({
        txn_date: '2026-05-10',
        cash_amount: 1000,
        card_amount: 230,
        vat_rate: 0.23,
        public_revenue: 123,
        note: '5月10日收入',
      }),
    });
    assert.equal(incCreate.status, 201);
    assert.equal(incCreate.body.data.vat_amount, 23);
    const incomeId = incCreate.body.data.id;

    const incUpdate = await reqJson(`/api/finance/income/${incomeId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        txn_date: '2026-05-10',
        cash_amount: 1200,
        card_amount: 276,
        vat_rate: 0.23,
        public_revenue: 246,
        note: '5月10日复核收入',
      }),
    });
    assert.equal(incUpdate.status, 200);
    assert.equal(incUpdate.body.data.cash_amount, 1200);
    assert.equal(incUpdate.body.data.vat_amount, 46);

    // 3. Expense CRUD (separate interface endpoint)
    const expCreate = await reqJson('/api/finance/expense', {
      method: 'POST',
      body: JSON.stringify({
        expense_type_id: expenseTypeId,
        invoice_company_id: invoiceCompanyId,
        invoice_no: 'BL-2026-09',
        vat_rate: 0.23,
        net_amount: 500,
        invoice_date: '2026-05-01',
        pay_method: 'bank',
        pay_status: 'unpaid',
        note: '冷链发票',
      }),
    });
    assert.equal(expCreate.status, 201);
    assert.equal(expCreate.body.data.total_amount, 615);
    assert.equal(expCreate.body.data.due_date, '2026-05-16');
    const expenseId = expCreate.body.data.id;

    const expPay = await reqJson(`/api/finance/expense/${expenseId}`, {
      method: 'PATCH',
      body: JSON.stringify({ pay_status: 'paid' }),
    });
    assert.equal(expPay.status, 200);
    assert.equal(expPay.body.data.pay_status, 'paid');

    // 4. HR (employees, leave, payroll) + Insurance payment + Tax payment
    const empRes = await reqJson('/api/finance/employees', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Peter Novák',
        position: '仓库主管',
        phone: '+421 901 222 333',
        start_date: '2025-06-01',
      }),
    });
    assert.equal(empRes.status, 201);
    const employeeId = empRes.body.data.id;

    const leaveRes = await reqJson('/api/finance/leave', {
      method: 'POST',
      body: JSON.stringify({
        employee_id: employeeId,
        leave_date: '2026-05-12',
        all_day: 0,
        start_time: '09:00',
        end_time: '13:00',
        leave_type: '事假',
        reason: '体检',
      }),
    });
    assert.equal(leaveRes.status, 201);

    const payrollRes = await reqJson('/api/finance/payroll', {
      method: 'POST',
      body: JSON.stringify({
        employee_id: employeeId,
        month: '2026-05',
        net_wage: 1100,
        create_expense: true,
      }),
    });
    assert.equal(payrollRes.status, 201);
    assert.ok(payrollRes.body.data.id);

    const insPayRes = await reqJson('/api/finance/insurance-payments', {
      method: 'POST',
      body: JSON.stringify({
        month: '2026-05',
        insurance_type: '医保',
        insurance_company_id: insuranceCompanyId,
        amount: 280,
        payment_date: '2026-05-15',
        create_expense: true,
      }),
    });
    assert.equal(insPayRes.status, 201);
    assert.ok(insPayRes.body.data.expense_id);

    const taxRes = await reqJson('/api/finance/tax-payments', {
      method: 'POST',
      body: JSON.stringify({
        period_month: '2026-05',
        tax_type: 'VAT 增值税',
        amount: 420,
        payment_date: '2026-05-20',
      }),
    });
    assert.equal(taxRes.status, 201);

    // 5. Summary aggregation check (Summary interface endpoint)
    const sumRes = await reqJson('/api/finance/summary?from=2026-05-01&to=2026-05-31&granularity=day');
    assert.equal(sumRes.status, 200);
    const kpis = sumRes.body.data.kpis;
    assert.equal(kpis.totalIncome, 1476); // 1200 + 276 (public_revenue 246 excluded)
    assert.equal(kpis.publicRevenue, 246);
    assert.equal(kpis.totalExpense, 1995); // 615 + 1100 + 280
    assert.equal(kpis.payrollTotal, 1100);
    assert.equal(kpis.insuranceTotal, 280);
    assert.equal(kpis.taxPaymentsTotal, 420);
    assert.equal(kpis.leaveCount, 1);

    // 6. XLSX export check
    const exportRes = await fetch(`${baseUrl}/api/finance/export?from=2026-05-01&to=2026-05-31`, {
      headers: { Authorization: `Bearer ${directorToken}` },
    });
    assert.equal(exportRes.status, 200);
    const buf = Buffer.from(await exportRes.arrayBuffer());
    const wb = XLSX.read(buf, { type: 'buffer' });
    assert.ok(wb.SheetNames.includes('收支总结'));
    assert.ok(wb.SheetNames.includes('收入明细'));
    assert.ok(wb.SheetNames.includes('支出明细'));
    const incomeSheetRows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets['收入明细']);
    assert.equal(incomeSheetRows[0]?.合计收入, 1476);
    assert.equal('VAT税率' in (incomeSheetRows[0] || {}), false);
  });

  const paymentPdfFixtures = [
    'public/assets/aistudio/StandardnyQR_20261106_110529001_8adf2dcf.pdf',
    'public/assets/aistudio/Pri_kaz_k_u_hrade_6.2026_2869b55e.pdf',
  ].map(file => path.resolve(process.cwd(), file));

  it('parses both Slovak PDF payment orders and commits batch entries atomically', {
    skip: !paymentPdfFixtures.every(file => fs.existsSync(file)) && 'Requires local payment PDF fixtures',
  }, async () => {
    const [pdf1B64, pdf2B64] = paymentPdfFixtures.map(file => fs.readFileSync(file).toString('base64'));

    const parseRes = await reqJson('/api/finance/payment-order/parse', {
      method: 'POST',
      body: JSON.stringify({
        files: [
          { fileName: 'StandardnyQR.pdf', mimeType: 'application/pdf', dataBase64: pdf1B64 },
          { fileName: 'VUB.pdf', mimeType: 'application/pdf', dataBase64: pdf2B64 },
        ],
      }),
    });
    assert.equal(parseRes.status, 200);
    assert.equal(parseRes.body.data.fileCount, 2);
    assert.equal(parseRes.body.data.rows.length, 17);
    assert.equal(parseRes.body.data.totalComputed, 9855.49);
    assert.equal(parseRes.body.data.declaredTotal, 9855.49);

    // Create an employee matching one row (admin manages /api/employees) so payroll record linkage is tested end-to-end
    const empCreate = await reqJson(
      '/api/employees',
      {
        method: 'POST',
        body: JSON.stringify({
          store_id: 1,
          name: 'Nikola Slovíková',
          position: '店员',
        }),
      },
      adminToken
    );
    assert.equal(empCreate.status, 201);
    const nikolaId = empCreate.body.data.id;

    // Re-parse PDF1 alone to confirm employee auto-matching
    const reparseRes = await reqJson('/api/finance/payment-order/parse', {
      method: 'POST',
      body: JSON.stringify({
        fileName: 'StandardnyQR.pdf',
        mimeType: 'application/pdf',
        dataBase64: pdf1B64,
      }),
    });
    assert.equal(reparseRes.status, 200);
    const nikolaRow = reparseRes.body.data.rows.find((r: any) =>
      String(r.recipient_name).includes('NIKOLA')
    );
    assert.ok(nikolaRow);
    assert.equal(nikolaRow.employee_id, nikolaId);

    const insRow = reparseRes.body.data.rows.find((r: any) => r.category === 'insurance');
    const taxRow = reparseRes.body.data.rows.find((r: any) => r.category === 'tax');
    assert.ok(insRow);
    assert.ok(taxRow);

    const commitRes = await reqJson('/api/finance/payment-order/commit', {
      method: 'POST',
      body: JSON.stringify({
        rows: [
          nikolaRow,
          insRow,
          taxRow,
          {
            category: 'other',
            recipient_name: 'Manual Excel Entry s.r.o.',
            amount: 120.5,
            payment_date: '2026-11-06',
            month: '2026-11',
            pay_status: 'paid',
            note: '手动表格补录测试',
          },
        ],
      }),
    });
    assert.equal(commitRes.status, 201);
    assert.equal(commitRes.body.data.committedCount, 4);
    assert.equal(commitRes.body.data.payrollCount, 1);
    assert.equal(commitRes.body.data.insuranceCount, 1);
    assert.equal(commitRes.body.data.taxCount, 1);
    assert.equal(commitRes.body.data.otherCount, 1);

    const expectedCommittedTotal =
      Math.round((nikolaRow.amount + insRow.amount + taxRow.amount + 120.5) * 100) / 100;
    assert.equal(commitRes.body.data.totalAmount, expectedCommittedTotal);

    const expList = await reqJson('/api/finance/expense?from=2026-11-01&to=2026-11-30');
    assert.equal(expList.status, 200);
    assert.equal(expList.body.data.rows.length, 4);

    const payrollList = await reqJson('/api/finance/payroll?month=2026-11');
    assert.equal(payrollList.status, 200);
    assert.equal(payrollList.body.data.rows.length, 1);
    assert.equal(payrollList.body.data.rows[0].net_wage, nikolaRow.amount);

    const taxList = await reqJson('/api/finance/tax-payments');
    assert.equal(taxList.status, 200);
    assert.ok(taxList.body.data.rows.some((t: any) => t.amount === taxRow.amount));
  });

  it('supports seeded tax_types defaults and full CRUD operations', async () => {
    const seededStore = new FinanceStore(':memory:', true);
    assert.equal(seededStore.listTaxTypes().length, 4);
    seededStore.close();

    const listRes = await reqJson('/api/finance/tax-types');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.rows.length, 0);

    const createRes = await reqJson('/api/finance/tax-types', {
      method: 'POST',
      body: JSON.stringify({
        name: '地方环保税',
        code: 'EKO',
        default_rate: 0.05,
        keywords: 'EKO,环保税',
        note: '年度环保申报',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdId = createRes.body.data.id;
    assert.equal(createRes.body.data.name, '地方环保税');

    const patchRes = await reqJson(`/api/finance/tax-types/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: '地方环保与垃圾税',
        default_rate: 0.1,
        note: '已更新备注',
      }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.data.name, '地方环保与垃圾税');
    assert.equal(patchRes.body.data.default_rate, 0.1);

    const delRes = await reqJson(`/api/finance/tax-types/${createdId}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.deleted, true);
  });

  it('isolates tax payments in list, delete, summaries and exports while preserving read-only legacy rows', async () => {
    const secondStore = metaStore.createStore({ storeCode: 'TAX02', storeName: 'Second Tax Store' });
    const scopedUser = metaStore.createUser({
      username: 'scopedfinance',
      displayName: 'Single Store Finance',
      password: 'ScopedFinance123!',
      role: 'director',
      permissions: ['finance'],
      allStores: false,
      assignedStoreIds: [1],
    });
    const scopedToken = metaStore.createUserSession(scopedUser.id, 1).token;
    const legacyId = Number(financeStore.db.prepare(`
      INSERT INTO tax_payments (period_month, tax_type, amount, note)
      VALUES ('2026-12', 'VAT', 999, 'Legacy record')
    `).run().lastInsertRowid);
    const created = await reqJson('/api/finance/tax-payments', {
      method: 'POST',
      body: JSON.stringify({
        store_id: secondStore.id, period_month: '2026-12', tax_type: 'VAT', amount: 22,
      }),
    }, scopedToken);
    assert.equal(created.status, 201);

    financeStore.commitPaymentOrderBatch(secondStore.id, [{
      category: 'tax', amount: 77, payment_date: '2026-12-09', recipient_name: 'Tax Office',
    }]);
    const [secondTax] = financeStore.listTaxPayments({ storeIds: [secondStore.id] });
    assert.equal(secondTax.amount, 77);

    const list = await reqJson('/api/finance/tax-payments', {}, scopedToken);
    assert.equal(list.status, 200);
    const december = list.body.data.rows.filter((row: { period_month: string }) => row.period_month === '2026-12');
    assert.deepEqual(december.map((row: { id: number }) => row.id), [created.body.data.id]);
    assert.equal((await reqJson(`/api/finance/tax-payments/${secondTax.id}`, { method: 'DELETE' }, scopedToken)).status, 404);
    assert.equal((await reqJson(`/api/finance/tax-payments/${legacyId}`, { method: 'DELETE' })).status, 404);
    assert.equal((await reqJson('/api/finance/tax-payments/legacy', {}, scopedToken)).status, 403);
    const legacy = await reqJson('/api/finance/tax-payments/legacy');
    assert.equal(legacy.status, 200);
    assert.deepEqual(legacy.body.data.rows.map((row: { id: number }) => row.id), [legacyId]);

    const range = 'from=2026-12-01&to=2026-12-31';
    for (const { token, scope, total } of [
      { token: scopedToken, scope: 'all', total: 22 },
      { token: directorToken, scope: 'current', total: 22 },
      { token: directorToken, scope: 'all', total: 99 },
    ]) {
      const params = `${range}&storeScope=${scope}`;
      const summary = await reqJson(`/api/finance/summary?${params}`, {}, token);
      assert.equal(summary.status, 200);
      assert.equal(summary.body.data.kpis.taxPaymentsTotal, total);
      const exported = await fetch(`${baseUrl}/api/finance/export?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(exported.status, 200);
      const workbook = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });
      const rows = XLSX.utils.sheet_to_json<{ 指标: string; 数值: number }>(workbook.Sheets['收支总结']);
      assert.equal(rows.find((row) => row.指标 === '税款缴纳合计 (EUR)')?.数值, total);
    }

    assert.equal((await reqJson(`/api/finance/tax-payments/${created.body.data.id}`, { method: 'DELETE' }, scopedToken)).status, 200);
  });
});
