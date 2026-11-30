import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildFinanceSummary,
  computeDueDate,
  computeExpenseAmounts,
  computeIncomeVat,
  getFinanceDatePresetRange,
  getIncomeTotal,
  normalizeVatRate,
} from '../../src/modules/finance/calculations';
import { FinanceStore } from '../../src/modules/finance/store';

test('VAT & due-date pure calculation helpers', () => {
  assert.equal(normalizeVatRate(23), 0.23);
  assert.equal(normalizeVatRate(0.2), 0.2);
  assert.equal(normalizeVatRate(0), 0);

  // Public revenue 123 with 23% VAT -> 23.00 VAT (cash/card ignored)
  assert.equal(computeIncomeVat(123, 0.23), 23);
  assert.equal(computeIncomeVat(123, 0), 0);
  assert.equal(computeIncomeVat(0, 0.23), 0);

  // Total income equals cash + card only (public_revenue excluded)
  assert.equal(getIncomeTotal({ cash_amount: 500, card_amount: 730 }), 1230);
  assert.equal(
    getIncomeTotal({ cash_amount: 500, card_amount: 730, public_revenue: 100 } as any),
    1230
  );

  // Expense from net
  assert.deepEqual(computeExpenseAmounts({ vatRate: 0.23, netAmount: 100 }), {
    net_amount: 100,
    vat_amount: 23,
    total_amount: 123,
  });

  // Expense from total
  assert.deepEqual(computeExpenseAmounts({ vatRate: 0.23, totalAmount: 123 }), {
    net_amount: 100,
    vat_amount: 23,
    total_amount: 123,
  });

  // Due date offset
  assert.equal(computeDueDate('2026-03-01', 14), '2026-03-15');
  assert.equal(computeDueDate('2026-03-20', 0), '2026-03-20');

  // Date preset ranges (this month / this year) in Europe/Bratislava
  const sampleDate = new Date('2026-11-29T12:00:00Z');
  assert.deepEqual(getFinanceDatePresetRange('month', sampleDate), {
    from: '2026-11-01',
    to: '2026-11-29',
  });
  assert.deepEqual(getFinanceDatePresetRange('year', sampleDate), {
    from: '2026-01-01',
    to: '2026-11-29',
  });
});

test('buildFinanceSummary aggregates income, expense, VAT, overdue payables, and HR totals accurately', () => {
  const summary = buildFinanceSummary({
    from: '2026-03-01',
    to: '2026-03-31',
    granularity: 'day',
    todayIso: '2026-03-20',
    incomes: [
      {
        id: 1,
        store_id: 1,
        txn_date: '2026-03-10',
        cash_amount: 500,
        card_amount: 730,
        vat_rate: 0.23,
        vat_amount: 230,
        public_revenue: 100,
        note: '',
      },
    ],
    expenses: [
      {
        id: 1,
        store_id: 1,
        expense_type_id: 1,
        invoice_company_id: 1,
        insurance_company_id: null,
        invoice_no: 'INV-1',
        vat_rate: 0.23,
        net_amount: 400,
        vat_amount: 92,
        total_amount: 492,
        invoice_date: '2026-03-10',
        pay_method: 'bank',
        pay_status: 'paid',
        payroll_id: null,
        due_date: '2026-03-15',
        note: '',
      },
      {
        id: 2,
        store_id: 1,
        expense_type_id: 2,
        invoice_company_id: null,
        insurance_company_id: null,
        invoice_no: 'INV-2',
        vat_rate: 0,
        net_amount: 300,
        vat_amount: 0,
        total_amount: 300,
        invoice_date: '2026-03-11',
        pay_method: 'bank',
        pay_status: 'unpaid',
        payroll_id: null,
        due_date: '2026-03-18',
        note: '',
      },
    ],
    expenseTypes: [
      { id: 1, name: '货款采购' },
      { id: 2, name: '门店房租' },
    ],
    payrolls: [{ id: 1, employee_id: 1, month: '2026-03', net_wage: 1200 }],
    insurancePayments: [
      {
        id: 1,
        store_id: 1,
        month: '2026-03',
        insurance_type: '社保',
        insurance_company_id: 1,
        amount: 350,
        payment_date: '2026-03-12',
        note: '',
        expense_id: null,
      },
    ],
    taxPayments: [
      {
        id: 1,
        period_month: '2026-03',
        tax_type: 'VAT',
        amount: 150,
        payment_date: '2026-03-19',
        note: '',
      },
    ],
    leaves: [
      {
        id: 1,
        employee_id: 1,
        leave_date: '2026-03-08',
        all_day: 1,
        start_time: '',
        end_time: '',
        leave_type: '病假',
        reason: '',
      },
    ],
  });

  assert.equal(summary.kpis.totalIncome, 1230); // 500 + 730 (public_revenue 100 excluded)
  assert.equal(summary.kpis.publicRevenue, 100);
  assert.equal(summary.kpis.totalExpense, 792);
  assert.equal(summary.kpis.netBalance, 438);
  assert.equal(summary.timeseries[0].incomeTotal, 1230);
  assert.equal(summary.kpis.outputVat, 230);
  assert.equal(summary.kpis.inputVat, 92);
  assert.equal(summary.kpis.netVatPayable, 138);
  assert.equal(summary.kpis.paidExpense, 492);
  assert.equal(summary.kpis.unpaidExpense, 300);
  assert.equal(summary.kpis.overdueExpense, 300);
  assert.equal(summary.kpis.overdueCount, 1);
  assert.equal(summary.kpis.payrollTotal, 1200);
  assert.equal(summary.kpis.insuranceTotal, 350);
  assert.equal(summary.kpis.taxPaymentsTotal, 150);
  assert.equal(summary.kpis.leaveCount, 1);
  assert.equal(summary.expenseByType.length, 2);
  assert.equal(summary.unpaidExpenses[0].pay_status, 'overdue');
});

test('FinanceStore provisions exact 14 SQLite tables and columns from schema specification', () => {
  const store = new FinanceStore(':memory:', true);
  try {
    const tables = store.db
      .prepare(`SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name`)
      .all()
      .map((r: any) => String(r.name));

    const expectedTables = [
      'categories',
      'employees',
      'expense',
      'expense_types',
      'income',
      'insurance_companies',
      'insurance_payments',
      'invoice_companies',
      'leave',
      'payroll',
      'sqlite_sequence',
      'stores',
      'tax_payments',
      'users',
    ];
    for (const table of expectedTables) {
      assert.ok(tables.includes(table), `Missing required table: ${table}`);
    }

    const expectedColumns: Record<string, string[]> = {
      categories: ['id', 'level1', 'level2', 'level3'],
      employees: ['id', 'name', 'store_id', 'position', 'phone', 'start_date', 'note'],
      expense: [
        'id',
        'store_id',
        'expense_type_id',
        'invoice_company_id',
        'insurance_company_id',
        'invoice_no',
        'vat_rate',
        'net_amount',
        'vat_amount',
        'total_amount',
        'invoice_date',
        'pay_method',
        'pay_status',
        'payroll_id',
        'due_date',
        'note',
      ],
      expense_types: ['id', 'name'],
      income: ['id', 'store_id', 'txn_date', 'cash_amount', 'card_amount', 'vat_rate', 'vat_amount', 'public_revenue', 'note'],
      insurance_companies: ['id', 'name', 'note'],
      insurance_payments: [
        'id',
        'store_id',
        'month',
        'insurance_type',
        'insurance_company_id',
        'amount',
        'payment_date',
        'note',
        'expense_id',
      ],
      invoice_companies: ['id', 'name', 'tax_id', 'contact', 'payment_term', 'note'],
      leave: ['id', 'employee_id', 'leave_date', 'all_day', 'start_time', 'end_time', 'leave_type', 'reason'],
      payroll: ['id', 'employee_id', 'month', 'net_wage'],
      stores: ['id', 'name', 'tax_id', 'contact', 'note'],
      tax_payments: ['id', 'store_id', 'period_month', 'tax_type', 'amount', 'payment_date', 'note'],
      users: ['id', 'username', 'password_hash', 'role', 'employee_id', 'display_name'],
      sqlite_sequence: ['name', 'seq'],
    };

    for (const [table, cols] of Object.entries(expectedColumns)) {
      const actualCols = store.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c: any) => String(c.name));
      assert.deepEqual(actualCols, cols, `Column mismatch on table ${table}`);
    }
  } finally {
    store.close();
  }
});

test('tax migration preserves legacy records without assigning an unverified store', () => {
  const folder = mkdtempSync(join(tmpdir(), 'finance-tax-migration-'));
  const dbPath = join(folder, 'legacy.sqlite');
  try {
    const old = new DatabaseSync(dbPath);
    try {
      old.exec(`
        CREATE TABLE tax_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period_month TEXT NOT NULL,
          tax_type TEXT NOT NULL DEFAULT '',
          amount REAL NOT NULL DEFAULT 0,
          payment_date TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO tax_payments (id, period_month, tax_type, amount, payment_date, note)
        VALUES (5, '2026-10', 'VAT', 325, '2026-10-16', 'Prior record');
      `);
    } finally {
      old.close();
    }

    for (let pass = 0; pass < 2; pass++) {
      const store = new FinanceStore(dbPath, false);
      try {
        assert.deepEqual(store.listTaxPayments({ storeIds: [1, 2] }), []);
        assert.equal(store.deleteTaxPayment(5, 1), false);
        assert.deepEqual(
          store.listLegacyTaxPayments().map(({ id, amount, payment_date, note }) => [id, amount, payment_date, note]),
          [[5, 325, '2026-10-16', 'Prior record']],
        );
      } finally {
        store.close();
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('FinanceStore supports store-isolated CRUD and linked payroll/insurance expense creation', () => {
  const store = new FinanceStore(':memory:', false);
  try {
    store.ensureStore(1, 'Main Store');
    store.ensureStore(2, 'Second Store');

    const et = store.createExpenseType({ name: '工资成本' });
    assert.equal('default_vat_rate' in et, false);
    const co = store.createInvoiceCompany({ name: 'Supply Co', payment_term: 10 });
    const insCo = store.createInsuranceCompany({ name: 'Allianz' });

    const inc1 = store.createIncome(1, {
      txn_date: '2026-04-01',
      cash_amount: 1000,
      card_amount: 230,
      vat_rate: 0.23,
      public_revenue: 123,
      note: 'Day 1',
    });
    assert.equal(inc1.vat_amount, 23);

    // Updating cash/card does not alter VAT when public_revenue is unchanged
    const inc1UpdatedCash = store.updateIncome(inc1.id, 1, { cash_amount: 2000 });
    assert.equal(inc1UpdatedCash?.vat_amount, 23);

    // Updating public_revenue recalculates VAT strictly from public_revenue
    const inc1UpdatedPublic = store.updateIncome(inc1.id, 1, { public_revenue: 246 });
    assert.equal(inc1UpdatedPublic?.vat_amount, 46);

    const inc2 = store.createIncome(2, {
      txn_date: '2026-04-01',
      cash_amount: 500,
      card_amount: 0,
      vat_rate: 0,
    });
    assert.equal(store.listIncome({ storeIds: [1] }).length, 1);
    assert.equal(store.listIncome({ storeIds: [2] }).length, 1);
    assert.equal(store.listIncome({ storeIds: [1, 2] }).length, 2);

    const exp = store.createExpense(1, {
      expense_type_id: et.id,
      invoice_company_id: co.id,
      invoice_no: 'INV-100',
      vat_rate: 0.23,
      net_amount: 200,
      invoice_date: '2026-04-01',
      pay_method: 'bank',
      pay_status: 'unpaid',
    });
    assert.equal(exp.total_amount, 246);
    assert.equal(exp.due_date, '2026-04-11');

    // Expense created with free-text company_name resolves/creates invoice_companies entry
    const expByName = store.createExpense(1, {
      company_name: 'New Vendor s.r.o.',
      invoice_no: 'NV-001',
      invoice_date: '2026-04-02',
      due_date: '2026-04-02',
      vat_rate: 0.23,
      net_amount: 100,
      pay_method: 'cash',
      pay_status: 'paid',
      note: 'Cash purchase',
    });
    assert.equal(expByName.invoice_company_name, 'New Vendor s.r.o.');
    assert.equal(expByName.vat_amount, 23);
    assert.equal(expByName.total_amount, 123);
    assert.equal(expByName.due_date, '2026-04-02');
    assert.ok(store.deleteExpense(expByName.id, 1));

    const emp = store.createEmployee(1, {
      name: 'Anna',
      position: 'Cashier',
      start_date: '2026-01-01',
    });

    const payrollRes = store.createPayroll(1, {
      employee_id: emp.id,
      month: '2026-04',
      net_wage: 950,
      create_expense: true,
    });
    assert.ok(payrollRes.id);

    const insRes = store.createInsurancePayment(1, {
      month: '2026-04',
      insurance_type: '社保',
      insurance_company_id: insCo.id,
      amount: 310,
      payment_date: '2026-04-05',
      create_expense: true,
    });
    assert.ok(insRes.expense_id);

    // 3 expenses in store 1: manual + payroll + insurance
    assert.equal(store.listExpense({ storeIds: [1] }).length, 3);
    assert.equal(store.listExpense({ storeIds: [2] }).length, 0);

    // Cannot delete store 2 income using store 1 id
    assert.equal(store.deleteIncome(inc2.id, 1), false);
    assert.equal(store.deleteIncome(inc2.id, 2), true);
  } finally {
    store.close();
  }
});
