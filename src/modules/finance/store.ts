import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { conflictError } from '../../core/http/envelope';
import {
  assertIsoDate,
  assertNonNegativeNumber,
  assertOptionalIsoDate,
  assertYearMonth,
  computeDueDate,
  computeExpenseAmounts,
  computeIncomeVat,
  normalizeVatRate,
  roundCurrency,
} from './calculations';
import type {
  EmployeeRecord,
  EmployeeTransfer,
  ExpenseRecord,
  ExpenseTypeRecord,
  FinanceCategory,
  FinanceStoreProfile,
  IncomeRecord,
  InsuranceCompanyRecord,
  InsurancePaymentRecord,
  InvoiceCompanyRecord,
  LeaveRecord,
  PayrollRecord,
  TaxPaymentRecord,
  TaxTypeRecord,
} from './types';

export class FinanceStore {
  public readonly db: DatabaseSync;

  constructor(dbPath?: string, seed = true) {
    const resolved =
      dbPath || process.env.IMS_FINANCE_DB_PATH || path.resolve(process.cwd(), 'data', 'ims_finance.db');
    if (resolved !== ':memory:') {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.db = new DatabaseSync(resolved);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    const employeeColumns = this.db.prepare('PRAGMA table_info(employees)').all();
    if (!employeeColumns.some(column => column.name === 'is_active')) {
      this.db.exec('ALTER TABLE employees ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))');
    }
    if (seed) {
      this.seedDefaultsIfEmpty();
    }
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS stores (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        name    TEXT NOT NULL DEFAULT '',
        tax_id  TEXT NOT NULL DEFAULT '',
        contact TEXT NOT NULL DEFAULT '',
        note    TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS categories (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        level1 TEXT NOT NULL,
        level2 TEXT NOT NULL DEFAULT '',
        level3 TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS employees (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        store_id   INTEGER NOT NULL,
        position   TEXT NOT NULL DEFAULT '',
        phone      TEXT NOT NULL DEFAULT '',
        start_date TEXT NOT NULL DEFAULT '',
        note       TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS IX_employees_store ON employees(store_id);

      CREATE TABLE IF NOT EXISTS employee_store_transfers (
        id INTEGER PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
        from_store_id INTEGER NOT NULL,
        to_store_id INTEGER NOT NULL,
        actor_id INTEGER NOT NULL,
        transferred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        CHECK (from_store_id <> to_store_id)
      );
      CREATE INDEX IF NOT EXISTS IX_employee_store_transfers_employee
        ON employee_store_transfers(employee_id, id);

      CREATE TABLE IF NOT EXISTS expense_types (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE
      );

      CREATE TABLE IF NOT EXISTS tax_types (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL UNIQUE,
        code         TEXT NOT NULL DEFAULT '',
        default_rate REAL NOT NULL DEFAULT 0,
        keywords     TEXT NOT NULL DEFAULT '',
        note         TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS invoice_companies (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        tax_id       TEXT NOT NULL DEFAULT '',
        contact      TEXT NOT NULL DEFAULT '',
        payment_term INTEGER NOT NULL DEFAULT 0,
        note         TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS insurance_companies (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS payroll (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
        store_id    INTEGER NOT NULL,
        month       TEXT NOT NULL,
        net_wage    REAL NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS IX_payroll_employee_month ON payroll(employee_id, month);

      CREATE TABLE IF NOT EXISTS expense (
        id                   INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id             INTEGER NOT NULL,
        expense_type_id      INTEGER NULL REFERENCES expense_types(id) ON DELETE SET NULL,
        invoice_company_id   INTEGER NULL REFERENCES invoice_companies(id) ON DELETE SET NULL,
        insurance_company_id INTEGER NULL REFERENCES insurance_companies(id) ON DELETE SET NULL,
        invoice_no           TEXT NOT NULL DEFAULT '',
        vat_rate             REAL NOT NULL DEFAULT 0,
        net_amount           REAL NOT NULL DEFAULT 0,
        vat_amount           REAL NOT NULL DEFAULT 0,
        total_amount         REAL NOT NULL DEFAULT 0,
        invoice_date         TEXT NOT NULL,
        pay_method           TEXT NOT NULL DEFAULT '',
        pay_status           TEXT NOT NULL DEFAULT 'unpaid',
        payroll_id           INTEGER NULL REFERENCES payroll(id) ON DELETE SET NULL,
        due_date             TEXT NOT NULL DEFAULT '',
        note                 TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS IX_expense_store_date ON expense(store_id, invoice_date);

      CREATE TABLE IF NOT EXISTS income (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id       INTEGER NOT NULL,
        txn_date       TEXT NOT NULL,
        cash_amount    REAL NOT NULL DEFAULT 0,
        card_amount    REAL NOT NULL DEFAULT 0,
        vat_rate       REAL NOT NULL DEFAULT 0,
        vat_amount     REAL NOT NULL DEFAULT 0,
        public_revenue REAL NOT NULL DEFAULT 0,
        note           TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS IX_income_store_date ON income(store_id, txn_date);

      CREATE TABLE IF NOT EXISTS insurance_payments (
        id                   INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id             INTEGER NOT NULL,
        month                TEXT NOT NULL,
        insurance_type       TEXT NOT NULL DEFAULT '',
        insurance_company_id INTEGER NULL REFERENCES insurance_companies(id) ON DELETE SET NULL,
        amount               REAL NOT NULL DEFAULT 0,
        payment_date         TEXT NOT NULL DEFAULT '',
        note                 TEXT NOT NULL DEFAULT '',
        expense_id           INTEGER NULL REFERENCES expense(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS IX_insurance_payments_store_month ON insurance_payments(store_id, month);

      CREATE TABLE IF NOT EXISTS leave (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
        store_id    INTEGER NOT NULL,
        leave_date  TEXT NOT NULL,
        all_day     INTEGER NOT NULL DEFAULT 1,
        start_time  TEXT NOT NULL DEFAULT '',
        end_time    TEXT NOT NULL DEFAULT '',
        leave_type  TEXT NOT NULL DEFAULT '',
        reason      TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS IX_leave_employee_date ON leave(employee_id, leave_date);

      CREATE TABLE IF NOT EXISTS tax_payments (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id     INTEGER NULL,
        period_month TEXT NOT NULL,
        tax_type     TEXT NOT NULL DEFAULT '',
        amount       REAL NOT NULL DEFAULT 0,
        payment_date TEXT NOT NULL DEFAULT '',
        note         TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS IX_tax_payments_month ON tax_payments(period_month);

      CREATE TABLE IF NOT EXISTS users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL DEFAULT '',
        role          TEXT NOT NULL DEFAULT 'staff',
        employee_id   INTEGER NULL REFERENCES employees(id) ON DELETE SET NULL,
        display_name  TEXT NOT NULL DEFAULT ''
      );
    `);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const columns = this.db.prepare('PRAGMA table_info(tax_payments)').all();
      if (!columns.some((column) => column.name === 'store_id')) {
        // Older rows have no reliable link to a store or to the expense that created them.
        this.db.exec('ALTER TABLE tax_payments ADD COLUMN store_id INTEGER NULL');
      }
      if (!this.db.prepare('PRAGMA table_info(payroll)').all().some(column => column.name === 'store_id')) {
        this.db.exec('ALTER TABLE payroll ADD COLUMN store_id INTEGER');
      }
      if (!this.db.prepare('PRAGMA table_info(leave)').all().some(column => column.name === 'store_id')) {
        this.db.exec('ALTER TABLE leave ADD COLUMN store_id INTEGER');
      }
      this.db.exec(`
        UPDATE payroll SET store_id = COALESCE(
          (SELECT MIN(expense.store_id) FROM expense WHERE expense.payroll_id = payroll.id
            HAVING COUNT(DISTINCT expense.store_id) = 1),
          (SELECT employees.store_id FROM employees WHERE employees.id = payroll.employee_id)
        )
        WHERE store_id IS NULL;
        UPDATE leave SET store_id = (SELECT employees.store_id FROM employees WHERE employees.id = leave.employee_id)
        WHERE store_id IS NULL;
        CREATE INDEX IF NOT EXISTS IX_payroll_store_month ON payroll(store_id, month);
        CREATE INDEX IF NOT EXISTS IX_leave_store_date ON leave(store_id, leave_date);
        CREATE TRIGGER IF NOT EXISTS TR_payroll_store_required BEFORE INSERT ON payroll
          WHEN NEW.store_id IS NULL BEGIN SELECT RAISE(ABORT, 'payroll.store_id is required'); END;
        CREATE TRIGGER IF NOT EXISTS TR_leave_store_required BEFORE INSERT ON leave
          WHEN NEW.store_id IS NULL BEGIN SELECT RAISE(ABORT, 'leave.store_id is required'); END;
      `);
      this.db.exec('CREATE INDEX IF NOT EXISTS IX_tax_payments_store_month ON tax_payments(store_id, period_month)');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private seedDefaultsIfEmpty() {
    const etCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM expense_types`).get() as any)?.cnt || 0);
    if (etCount === 0) {
      const insertEt = this.db.prepare(`INSERT INTO expense_types (name) VALUES (?)`);
      insertEt.run('货款采购');
      insertEt.run('门店房租');
      insertEt.run('水电网络');
      insertEt.run('员工工资');
      insertEt.run('保险缴费');
      insertEt.run('物流运费');
      insertEt.run('设备耗材');
    }

    const ttCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM tax_types`).get() as any)?.cnt || 0);
    if (ttCount === 0) {
      const insertTt = this.db.prepare(
        `INSERT INTO tax_types (name, code, default_rate, keywords, note) VALUES (?, ?, ?, ?, ?)`
      );
      insertTt.run('代扣预缴所得税', 'PREDDAVOK', 0, 'PREDDAVOK,PREDDAVKOV,DAN - PREDDAVOK,所得税', '员工工资代扣及预缴所得税');
      insertTt.run('增值税', 'DPH / VAT', 0.23, 'DPH,VAT,增值税', '周期性 VAT 增值税申报缴纳');
      insertTt.run('其他税务', 'TAX', 0, 'DANOVY URAD,URAD,TAX,其他税务', '其他地方或企业税费');
      insertTt.run('政府罚款', 'POKUTA', 0, 'POKUTA,PENALE,政府罚款,罚款', '税务或行政部门罚金');
    }

    const catCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM categories`).get() as any)?.cnt || 0);
    if (catCount === 0) {
      const insertCat = this.db.prepare(`INSERT INTO categories (level1, level2, level3) VALUES (?, ?, ?)`);
      insertCat.run('日常运营', '门店场地', '房租与物业');
      insertCat.run('日常运营', '公用事业', '水电暖与网络');
      insertCat.run('商品采购', '供应商进货', '含税进货发票');
      insertCat.run('人力成本', '薪酬福利', '月度实发工资');
      insertCat.run('人力成本', '社保医保', '法定保险缴费');
      insertCat.run('税费缴纳', '流转税', 'VAT 增值税缴纳');
    }

    const invCoCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM invoice_companies`).get() as any)?.cnt || 0);
    if (invCoCount === 0) {
      const insertCo = this.db.prepare(
        `INSERT INTO invoice_companies (name, tax_id, contact, payment_term, note) VALUES (?, ?, ?, ?, ?)`
      );
      insertCo.run('Slovak Wholesale s.r.o.', 'SK2021456789', '+421 903 111 222', 14, '主供货商');
      insertCo.run('Orava Reality a.s.', 'SK2029876543', '+421 905 333 444', 7, '门店物业房东');
    }

    const insCoCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM insurance_companies`).get() as any)?.cnt || 0);
    if (insCoCount === 0) {
      const insertIns = this.db.prepare(`INSERT INTO insurance_companies (name, note) VALUES (?, ?)`);
      insertIns.run('Sociálna poisťovňa', '斯洛伐克社会保险局');
      insertIns.run('VšZP 医疗保险', '国家健康保险');
      insertIns.run('Allianz 商业保险', '门店财产与责任险');
    }

    // Seed sample operational transactions for Store 1 if both income & expense are empty
    const incCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM income`).get() as any)?.cnt || 0);
    const expCount = Number((this.db.prepare(`SELECT COUNT(*) AS cnt FROM expense`).get() as any)?.cnt || 0);
    if (incCount === 0 && expCount === 0) {
      this.ensureStore(1, '默认主店');
      const now = new Date();
      const fmtDay = (daysAgo: number) => {
        const d = new Date(now.getTime() - daysAgo * 86400_000);
        return d.toISOString().slice(0, 10);
      };
      const monthStr = now.toISOString().slice(0, 7);

      const insInc = this.db.prepare(
        `INSERT INTO income (store_id, txn_date, cash_amount, card_amount, vat_rate, vat_amount, public_revenue, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insInc.run(1, fmtDay(4), 680, 920, 0.23, computeIncomeVat(150, 0.23), 150, '周一门店营业与团购对公入账');
      insInc.run(1, fmtDay(2), 540, 1180, 0.23, computeIncomeVat(0, 0.23), 0, '周三日常零售');
      insInc.run(1, fmtDay(0), 790, 1340, 0.23, computeIncomeVat(240, 0.23), 240, '今日营业汇总结算');

      const insEmp = this.db.prepare(
        `INSERT INTO employees (name, store_id, position, phone, start_date, note) VALUES (?, ?, ?, ?, ?, ?)`
      );
      const emp1Id = Number(insEmp.run('张小玲', 1, '门店店长', '+421 911 220 331', '2024-03-01', '全职负责门店日常收银与盘点').lastInsertRowid);
      const emp2Id = Number(insEmp.run('Marek Kováč', 1, '理货店员', '+421 912 445 667', '2025-01-15', '早班货架补货').lastInsertRowid);

      const payId = Number(
        this.db.prepare('INSERT INTO payroll (employee_id, store_id, month, net_wage) VALUES (?, ?, ?, ?)').run(emp1Id, 1, monthStr, 1350).lastInsertRowid
      );

      this.db
        .prepare(
          `INSERT INTO leave (employee_id, store_id, leave_date, all_day, start_time, end_time, leave_type, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(emp2Id, 1, fmtDay(3), 1, '', '', '年假', '家庭事务休假一天');

      const insExp = this.db.prepare(
        `INSERT INTO expense (
          store_id, expense_type_id, invoice_company_id, insurance_company_id,
          invoice_no, vat_rate, net_amount, vat_amount, total_amount,
          invoice_date, pay_method, pay_status, payroll_id, due_date, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insExp.run(1, 1, 1, null, 'INV-2026-101', 0.23, 1200, 276, 1476, fmtDay(5), 'bank', 'paid', null, fmtDay(-9), '季节性日用百货补货发票');
      insExp.run(1, 2, 2, null, 'RENT-2026-11', 0.23, 1500, 345, 1845, fmtDay(3), 'bank', 'unpaid', null, fmtDay(-4), '本月门店租金及物业费');
      insExp.run(1, 4, null, null, `PAY-${monthStr}-01`, 0, 1350, 0, 1350, fmtDay(1), 'bank', 'paid', payId, fmtDay(1), '张小玲月度工资发放');

      const insExpId = Number(
        insExp.run(1, 5, null, 1, `INS-${monthStr}-01`, 0, 420, 0, 420, fmtDay(2), 'bank', 'paid', null, fmtDay(2), 'Sociálna poisťovňa 员工社保').lastInsertRowid
      );

      this.db
        .prepare(
          `INSERT INTO insurance_payments (store_id, month, insurance_type, insurance_company_id, amount, payment_date, note, expense_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(1, monthStr, '社会保险', 1, 420, fmtDay(2), '月度法定社保缴纳', insExpId);

      this.db
        .prepare(
          `INSERT INTO tax_payments (store_id, period_month, tax_type, amount, payment_date, note) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(1, monthStr, 'VAT 增值税', 385, fmtDay(1), '上期增值税申报缴纳');
    }
  }

  // ===== Store & User Synchronization Helpers =====

  ensureStore(storeId: number, name: string): FinanceStoreProfile {
    const existing = this.db
      .prepare(`SELECT id, name, tax_id, contact, note FROM stores WHERE id = ?`)
      .get(storeId) as unknown as FinanceStoreProfile | undefined;
    if (existing) {
      if (name && existing.name !== name) {
        this.db.prepare(`UPDATE stores SET name = ? WHERE id = ?`).run(name, storeId);
        return { ...existing, name };
      }
      return existing;
    }
    this.db
      .prepare(`INSERT INTO stores (id, name, tax_id, contact, note) VALUES (?, ?, '', '', '')`)
      .run(storeId, name);
    return { id: storeId, name, tax_id: '', contact: '', note: '' };
  }

  syncStoresList(stores: Array<{ id: number; storeName: string }>) {
    for (const st of stores) {
      this.ensureStore(st.id, st.storeName);
    }
  }

  getStoreProfile(storeId: number, fallbackName = ''): FinanceStoreProfile {
    return this.ensureStore(storeId, fallbackName);
  }

  updateStoreProfile(
    storeId: number,
    updates: { name?: string; tax_id?: string; contact?: string; note?: string },
    fallbackName = ''
  ): FinanceStoreProfile {
    const cur = this.ensureStore(storeId, fallbackName);
    const nextName = updates.name !== undefined ? String(updates.name).trim() || cur.name : cur.name;
    const nextTaxId = updates.tax_id !== undefined ? String(updates.tax_id).trim() : cur.tax_id;
    const nextContact = updates.contact !== undefined ? String(updates.contact).trim() : cur.contact;
    const nextNote = updates.note !== undefined ? String(updates.note).trim() : cur.note;
    this.db
      .prepare(`UPDATE stores SET name = ?, tax_id = ?, contact = ?, note = ? WHERE id = ?`)
      .run(nextName, nextTaxId, nextContact, nextNote, storeId);
    return { id: storeId, name: nextName, tax_id: nextTaxId, contact: nextContact, note: nextNote };
  }

  syncUser(input: {
    id: number;
    username: string;
    role: string;
    displayName: string;
    employeeId?: number | null;
  }) {
    const existing = this.db.prepare(`SELECT id FROM users WHERE id = ?`).get(input.id) as any;
    if (existing) {
      this.db
        .prepare(`UPDATE users SET username = ?, role = ?, display_name = ? WHERE id = ?`)
        .run(input.username, input.role, input.displayName, input.id);
    } else {
      this.db
        .prepare(
          `INSERT INTO users (id, username, password_hash, role, employee_id, display_name)
           VALUES (?, ?, '', ?, ?, ?)
           ON CONFLICT(username) DO UPDATE SET role = excluded.role, display_name = excluded.display_name`
        )
        .run(input.id, input.username, input.role, input.employeeId ?? null, input.displayName);
    }
  }

  // ===== Income =====

  listIncome(filters: { storeIds: number[]; from?: string; to?: string; q?: string }): IncomeRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds: string[] = [`store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];

    if (filters.from) {
      conds.push(`txn_date >= ?`);
      params.push(filters.from);
    }
    if (filters.to) {
      conds.push(`txn_date <= ?`);
      params.push(filters.to);
    }
    if (filters.q && filters.q.trim()) {
      conds.push(`note LIKE ?`);
      params.push(`%${filters.q.trim()}%`);
    }

    return this.db
      .prepare(
        `SELECT id, store_id, txn_date, cash_amount, card_amount, vat_rate, vat_amount, public_revenue, note
         FROM income
         WHERE ${conds.join(' AND ')}
         ORDER BY txn_date DESC, id DESC`
      )
      .all(...params) as unknown as IncomeRecord[];
  }

  createIncome(storeId: number, body: any): IncomeRecord {
    const txnDate = assertIsoDate(body?.txn_date, '交易日期');
    const cashAmount = assertNonNegativeNumber(body?.cash_amount, '现金收入', 0);
    const cardAmount = assertNonNegativeNumber(body?.card_amount, '刷卡收入', 0);
    const publicRevenue = assertNonNegativeNumber(body?.public_revenue, '对公收入', 0);
    const vatRate = normalizeVatRate(body?.vat_rate, 0.23);
    const vatAmount =
      body?.vat_amount !== undefined && body?.vat_amount !== null && body?.vat_amount !== ''
        ? assertNonNegativeNumber(body.vat_amount, 'VAT 税额', 0)
        : computeIncomeVat(publicRevenue, vatRate);
    const note = String(body?.note ?? '').trim();

    const info = this.db
      .prepare(
        `INSERT INTO income (store_id, txn_date, cash_amount, card_amount, vat_rate, vat_amount, public_revenue, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(storeId, txnDate, cashAmount, cardAmount, vatRate, vatAmount, publicRevenue, note);

    return this.getIncomeById(Number(info.lastInsertRowid), storeId)!;
  }

  getIncomeById(id: number, storeId: number): IncomeRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, store_id, txn_date, cash_amount, card_amount, vat_rate, vat_amount, public_revenue, note
         FROM income WHERE id = ? AND store_id = ?`
      )
      .get(id, storeId) as unknown as IncomeRecord | undefined;
    return row ?? null;
  }

  updateIncome(id: number, storeId: number, body: any): IncomeRecord | null {
    const existing = this.getIncomeById(id, storeId);
    if (!existing) return null;

    const txnDate = body?.txn_date !== undefined ? assertIsoDate(body.txn_date, '交易日期') : existing.txn_date;
    const cashAmount =
      body?.cash_amount !== undefined
        ? assertNonNegativeNumber(body.cash_amount, '现金收入', 0)
        : existing.cash_amount;
    const cardAmount =
      body?.card_amount !== undefined
        ? assertNonNegativeNumber(body.card_amount, '刷卡收入', 0)
        : existing.card_amount;
    const publicRevenue =
      body?.public_revenue !== undefined
        ? assertNonNegativeNumber(body.public_revenue, '对公收入', 0)
        : existing.public_revenue;
    const vatRate = body?.vat_rate !== undefined ? normalizeVatRate(body.vat_rate, existing.vat_rate) : existing.vat_rate;
    const vatAmount =
      body?.vat_amount !== undefined && body?.vat_amount !== ''
        ? assertNonNegativeNumber(body.vat_amount, 'VAT 税额', 0)
        : body?.public_revenue !== undefined || body?.vat_rate !== undefined
        ? computeIncomeVat(publicRevenue, vatRate)
        : existing.vat_amount;
    const note = body?.note !== undefined ? String(body.note).trim() : existing.note;

    this.db
      .prepare(
        `UPDATE income
         SET txn_date = ?, cash_amount = ?, card_amount = ?, vat_rate = ?, vat_amount = ?, public_revenue = ?, note = ?
         WHERE id = ? AND store_id = ?`
      )
      .run(txnDate, cashAmount, cardAmount, vatRate, vatAmount, publicRevenue, note, id, storeId);

    return this.getIncomeById(id, storeId);
  }

  deleteIncome(id: number, storeId: number): boolean {
    const res = this.db.prepare(`DELETE FROM income WHERE id = ? AND store_id = ?`).run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  // ===== Expense =====

  listExpense(filters: {
    storeIds: number[];
    from?: string;
    to?: string;
    expenseTypeId?: number | null;
    payStatus?: string;
    payMethod?: string;
    q?: string;
  }): ExpenseRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds: string[] = [`e.store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];

    if (filters.from) {
      conds.push(`e.invoice_date >= ?`);
      params.push(filters.from);
    }
    if (filters.to) {
      conds.push(`e.invoice_date <= ?`);
      params.push(filters.to);
    }
    if (filters.expenseTypeId) {
      conds.push(`e.expense_type_id = ?`);
      params.push(filters.expenseTypeId);
    }
    if (filters.payStatus) {
      conds.push(`e.pay_status = ?`);
      params.push(filters.payStatus);
    }
    if (filters.payMethod) {
      conds.push(`e.pay_method = ?`);
      params.push(filters.payMethod);
    }
    if (filters.q && filters.q.trim()) {
      const like = `%${filters.q.trim()}%`;
      conds.push(`(e.invoice_no LIKE ? OR e.note LIKE ? OR COALESCE(ic.name, '') LIKE ? OR COALESCE(et.name, '') LIKE ?)`);
      params.push(like, like, like, like);
    }

    return this.db
      .prepare(
        `SELECT e.*,
                COALESCE(et.name, '') AS expense_type_name,
                COALESCE(ic.name, '') AS invoice_company_name,
                COALESCE(ins.name, '') AS insurance_company_name
         FROM expense e
         LEFT JOIN expense_types et ON et.id = e.expense_type_id
         LEFT JOIN invoice_companies ic ON ic.id = e.invoice_company_id
         LEFT JOIN insurance_companies ins ON ins.id = e.insurance_company_id
         WHERE ${conds.join(' AND ')}
         ORDER BY e.invoice_date DESC, e.id DESC`
      )
      .all(...params) as unknown as ExpenseRecord[];
  }

  getExpenseById(id: number, storeId: number): ExpenseRecord | null {
    const row = this.db
      .prepare(
        `SELECT e.*,
                COALESCE(et.name, '') AS expense_type_name,
                COALESCE(ic.name, '') AS invoice_company_name,
                COALESCE(ins.name, '') AS insurance_company_name
         FROM expense e
         LEFT JOIN expense_types et ON et.id = e.expense_type_id
         LEFT JOIN invoice_companies ic ON ic.id = e.invoice_company_id
         LEFT JOIN insurance_companies ins ON ins.id = e.insurance_company_id
         WHERE e.id = ? AND e.store_id = ?`
      )
      .get(id, storeId) as unknown as ExpenseRecord | undefined;
    return row ?? null;
  }

  private resolveOptionalId(val: unknown): number | null {
    if (val === undefined || val === null || val === '') return null;
    const n = Number(val);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  private resolveOrCreateInvoiceCompanyByName(rawName: unknown): number | null {
    const name = String(rawName ?? '').trim();
    if (!name) return null;
    const existing = this.db
      .prepare(`SELECT id FROM invoice_companies WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1`)
      .get(name) as { id?: number } | undefined;
    if (existing?.id) return Number(existing.id);
    const created = this.createInvoiceCompany({ name, payment_term: 0 });
    return created.id;
  }

  createExpense(storeId: number, body: any): ExpenseRecord {
    const invoiceDate = assertIsoDate(body?.invoice_date, '开票日期');
    const expenseTypeId = this.resolveOptionalId(body?.expense_type_id);
    const payrollId = this.resolveOptionalId(body?.payroll_id);
    if (payrollId && !this.db.prepare('SELECT 1 FROM payroll WHERE id = ? AND store_id = ?').get(payrollId, storeId)) {
      throw new Error('工资记录不属于当前门店');
    }
    let invoiceCompanyId = this.resolveOptionalId(body?.invoice_company_id);
    if (body?.company_name !== undefined) {
      const resolvedId = this.resolveOrCreateInvoiceCompanyByName(body.company_name);
      invoiceCompanyId = resolvedId ?? invoiceCompanyId;
    }
    const insuranceCompanyId = this.resolveOptionalId(body?.insurance_company_id);

    const invCo = invoiceCompanyId ? this.getInvoiceCompanyById(invoiceCompanyId) : null;

    const vatRate = normalizeVatRate(body?.vat_rate, 0.23);
    const netRaw =
      body?.net_amount !== undefined && body?.net_amount !== null && body?.net_amount !== ''
        ? assertNonNegativeNumber(body.net_amount, '未税金额')
        : null;
    const vatRaw =
      body?.vat_amount !== undefined && body?.vat_amount !== null && body?.vat_amount !== ''
        ? assertNonNegativeNumber(body.vat_amount, 'VAT 税额')
        : null;
    const totalRaw =
      body?.total_amount !== undefined && body?.total_amount !== null && body?.total_amount !== ''
        ? assertNonNegativeNumber(body.total_amount, '含税总额')
        : null;

    const amounts = computeExpenseAmounts({
      vatRate,
      netAmount: netRaw,
      vatAmount: vatRaw,
      totalAmount: totalRaw,
    });

    const dueDate =
      body?.due_date && String(body.due_date).trim()
        ? assertIsoDate(body.due_date, '到期日期')
        : invCo
        ? computeDueDate(invoiceDate, invCo.payment_term)
        : invoiceDate;

    const invoiceNo = String(body?.invoice_no ?? '').trim();
    const payMethod = String(body?.pay_method ?? 'bank').trim() || 'bank';
    const payStatus = String(body?.pay_status ?? 'unpaid').trim() || 'unpaid';
    const note = String(body?.note ?? '').trim();

    const info = this.db
      .prepare(
        `INSERT INTO expense (
          store_id, expense_type_id, invoice_company_id, insurance_company_id,
          invoice_no, vat_rate, net_amount, vat_amount, total_amount,
          invoice_date, pay_method, pay_status, payroll_id, due_date, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        storeId,
        expenseTypeId,
        invoiceCompanyId,
        insuranceCompanyId,
        invoiceNo,
        vatRate,
        amounts.net_amount,
        amounts.vat_amount,
        amounts.total_amount,
        invoiceDate,
        payMethod,
        payStatus,
        payrollId,
        dueDate,
        note
      );

    return this.getExpenseById(Number(info.lastInsertRowid), storeId)!;
  }

  updateExpense(id: number, storeId: number, body: any): ExpenseRecord | null {
    const existing = this.getExpenseById(id, storeId);
    if (!existing) return null;

    const invoiceDate =
      body?.invoice_date !== undefined ? assertIsoDate(body.invoice_date, '开票日期') : existing.invoice_date;
    const expenseTypeId =
      body?.expense_type_id !== undefined ? this.resolveOptionalId(body.expense_type_id) : existing.expense_type_id;
    let invoiceCompanyId =
      body?.invoice_company_id !== undefined
        ? this.resolveOptionalId(body.invoice_company_id)
        : existing.invoice_company_id;
    if (body?.company_name !== undefined) {
      const trimmedCompany = String(body.company_name ?? '').trim();
      invoiceCompanyId = trimmedCompany ? this.resolveOrCreateInvoiceCompanyByName(trimmedCompany) : null;
    }
    const insuranceCompanyId =
      body?.insurance_company_id !== undefined
        ? this.resolveOptionalId(body.insurance_company_id)
        : existing.insurance_company_id;
    const payrollId = body?.payroll_id !== undefined ? this.resolveOptionalId(body.payroll_id) : existing.payroll_id;
    if (payrollId && payrollId !== existing.payroll_id &&
      !this.db.prepare('SELECT 1 FROM payroll WHERE id = ? AND store_id = ?').get(payrollId, storeId)) {
      throw new Error('工资记录不属于当前门店');
    }

    const vatRate =
      body?.vat_rate !== undefined ? normalizeVatRate(body.vat_rate, existing.vat_rate) : existing.vat_rate;

    const hasAmountChange =
      body?.net_amount !== undefined ||
      body?.vat_amount !== undefined ||
      body?.total_amount !== undefined ||
      body?.vat_rate !== undefined;

    let amounts = {
      net_amount: existing.net_amount,
      vat_amount: existing.vat_amount,
      total_amount: existing.total_amount,
    };

    if (hasAmountChange) {
      const netRaw =
        body?.net_amount !== undefined && body?.net_amount !== ''
          ? assertNonNegativeNumber(body.net_amount, '未税金额')
          : body?.net_amount === undefined && body?.total_amount === undefined
          ? existing.net_amount
          : null;
      const vatRaw =
        body?.vat_amount !== undefined && body?.vat_amount !== ''
          ? assertNonNegativeNumber(body.vat_amount, 'VAT 税额')
          : null;
      const totalRaw =
        body?.total_amount !== undefined && body?.total_amount !== ''
          ? assertNonNegativeNumber(body.total_amount, '含税总额')
          : null;

      amounts = computeExpenseAmounts({
        vatRate,
        netAmount: netRaw,
        vatAmount: vatRaw,
        totalAmount: totalRaw,
      });
    }

    const dueDate =
      body?.due_date !== undefined ? assertOptionalIsoDate(body.due_date, '到期日期') : existing.due_date;
    const invoiceNo = body?.invoice_no !== undefined ? String(body.invoice_no).trim() : existing.invoice_no;
    const payMethod = body?.pay_method !== undefined ? String(body.pay_method).trim() : existing.pay_method;
    const payStatus = body?.pay_status !== undefined ? String(body.pay_status).trim() : existing.pay_status;
    const note = body?.note !== undefined ? String(body.note).trim() : existing.note;

    this.db
      .prepare(
        `UPDATE expense
         SET expense_type_id = ?, invoice_company_id = ?, insurance_company_id = ?,
             invoice_no = ?, vat_rate = ?, net_amount = ?, vat_amount = ?, total_amount = ?,
             invoice_date = ?, pay_method = ?, pay_status = ?, payroll_id = ?, due_date = ?, note = ?
         WHERE id = ? AND store_id = ?`
      )
      .run(
        expenseTypeId,
        invoiceCompanyId,
        insuranceCompanyId,
        invoiceNo,
        vatRate,
        amounts.net_amount,
        amounts.vat_amount,
        amounts.total_amount,
        invoiceDate,
        payMethod,
        payStatus,
        payrollId,
        dueDate,
        note,
        id,
        storeId
      );

    return this.getExpenseById(id, storeId);
  }

  deleteExpense(id: number, storeId: number): boolean {
    const res = this.db.prepare(`DELETE FROM expense WHERE id = ? AND store_id = ?`).run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  // ===== Expense Types =====

  listExpenseTypes(): ExpenseTypeRecord[] {
    return this.db
      .prepare(`SELECT id, name FROM expense_types ORDER BY id ASC`)
      .all() as unknown as ExpenseTypeRecord[];
  }

  getExpenseTypeById(id: number): ExpenseTypeRecord | null {
    return (
      (this.db
        .prepare(`SELECT id, name FROM expense_types WHERE id = ?`)
        .get(id) as unknown as ExpenseTypeRecord | undefined) ?? null
    );
  }

  createExpenseType(body: any): ExpenseTypeRecord {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new Error('支出类型名称不能为空');
    const info = this.db
      .prepare(`INSERT INTO expense_types (name) VALUES (?)`)
      .run(name);
    return this.getExpenseTypeById(Number(info.lastInsertRowid))!;
  }

  updateExpenseType(id: number, body: any): ExpenseTypeRecord | null {
    const cur = this.getExpenseTypeById(id);
    if (!cur) return null;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    this.db
      .prepare(`UPDATE expense_types SET name = ? WHERE id = ?`)
      .run(name, id);
    return this.getExpenseTypeById(id);
  }

  deleteExpenseType(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM expense_types WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // ===== Tax Types =====

  listTaxTypes(): TaxTypeRecord[] {
    return this.db
      .prepare(`SELECT id, name, code, default_rate, keywords, note FROM tax_types ORDER BY id ASC`)
      .all() as unknown as TaxTypeRecord[];
  }

  getTaxTypeById(id: number): TaxTypeRecord | null {
    return (
      (this.db
        .prepare(`SELECT id, name, code, default_rate, keywords, note FROM tax_types WHERE id = ?`)
        .get(id) as unknown as TaxTypeRecord | undefined) ?? null
    );
  }

  createTaxType(body: any): TaxTypeRecord {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new Error('税务种类名称不能为空');
    const code = String(body?.code ?? '').trim();
    const defaultRate = normalizeVatRate(body?.default_rate, 0);
    const keywords = String(body?.keywords ?? '').trim();
    const note = String(body?.note ?? '').trim();
    const info = this.db
      .prepare(`INSERT INTO tax_types (name, code, default_rate, keywords, note) VALUES (?, ?, ?, ?, ?)`)
      .run(name, code, defaultRate, keywords, note);
    return this.getTaxTypeById(Number(info.lastInsertRowid))!;
  }

  updateTaxType(id: number, body: any): TaxTypeRecord | null {
    const cur = this.getTaxTypeById(id);
    if (!cur) return null;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const code = body?.code !== undefined ? String(body.code).trim() : cur.code;
    const defaultRate =
      body?.default_rate !== undefined
        ? normalizeVatRate(body.default_rate, cur.default_rate)
        : cur.default_rate;
    const keywords = body?.keywords !== undefined ? String(body.keywords).trim() : cur.keywords;
    const note = body?.note !== undefined ? String(body.note).trim() : cur.note;
    this.db
      .prepare(`UPDATE tax_types SET name = ?, code = ?, default_rate = ?, keywords = ?, note = ? WHERE id = ?`)
      .run(name, code, defaultRate, keywords, note, id);
    return this.getTaxTypeById(id);
  }

  deleteTaxType(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM tax_types WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // ===== Invoice Companies =====

  listInvoiceCompanies(): InvoiceCompanyRecord[] {
    return this.db
      .prepare(`SELECT id, name, tax_id, contact, payment_term, note FROM invoice_companies ORDER BY id DESC`)
      .all() as unknown as InvoiceCompanyRecord[];
  }

  getInvoiceCompanyById(id: number): InvoiceCompanyRecord | null {
    return (
      (this.db
        .prepare(`SELECT id, name, tax_id, contact, payment_term, note FROM invoice_companies WHERE id = ?`)
        .get(id) as unknown as InvoiceCompanyRecord | undefined) ?? null
    );
  }

  createInvoiceCompany(body: any): InvoiceCompanyRecord {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new Error('往来公司名称不能为空');
    const taxId = String(body?.tax_id ?? '').trim();
    const contact = String(body?.contact ?? '').trim();
    const paymentTerm = Math.max(0, Math.trunc(Number(body?.payment_term ?? 0) || 0));
    const note = String(body?.note ?? '').trim();
    const info = this.db
      .prepare(
        `INSERT INTO invoice_companies (name, tax_id, contact, payment_term, note) VALUES (?, ?, ?, ?, ?)`
      )
      .run(name, taxId, contact, paymentTerm, note);
    return this.getInvoiceCompanyById(Number(info.lastInsertRowid))!;
  }

  updateInvoiceCompany(id: number, body: any): InvoiceCompanyRecord | null {
    const cur = this.getInvoiceCompanyById(id);
    if (!cur) return null;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const taxId = body?.tax_id !== undefined ? String(body.tax_id).trim() : cur.tax_id;
    const contact = body?.contact !== undefined ? String(body.contact).trim() : cur.contact;
    const paymentTerm =
      body?.payment_term !== undefined
        ? Math.max(0, Math.trunc(Number(body.payment_term) || 0))
        : cur.payment_term;
    const note = body?.note !== undefined ? String(body.note).trim() : cur.note;
    this.db
      .prepare(
        `UPDATE invoice_companies SET name = ?, tax_id = ?, contact = ?, payment_term = ?, note = ? WHERE id = ?`
      )
      .run(name, taxId, contact, paymentTerm, note, id);
    return this.getInvoiceCompanyById(id);
  }

  deleteInvoiceCompany(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM invoice_companies WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // ===== Insurance Companies =====

  listInsuranceCompanies(): InsuranceCompanyRecord[] {
    return this.db
      .prepare(`SELECT id, name, note FROM insurance_companies ORDER BY id ASC`)
      .all() as unknown as InsuranceCompanyRecord[];
  }

  getInsuranceCompanyById(id: number): InsuranceCompanyRecord | null {
    return (
      (this.db
        .prepare(`SELECT id, name, note FROM insurance_companies WHERE id = ?`)
        .get(id) as unknown as InsuranceCompanyRecord | undefined) ?? null
    );
  }

  createInsuranceCompany(body: any): InsuranceCompanyRecord {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new Error('保险公司名称不能为空');
    const note = String(body?.note ?? '').trim();
    const info = this.db.prepare(`INSERT INTO insurance_companies (name, note) VALUES (?, ?)`).run(name, note);
    return this.getInsuranceCompanyById(Number(info.lastInsertRowid))!;
  }

  updateInsuranceCompany(id: number, body: any): InsuranceCompanyRecord | null {
    const cur = this.getInsuranceCompanyById(id);
    if (!cur) return null;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const note = body?.note !== undefined ? String(body.note).trim() : cur.note;
    this.db.prepare(`UPDATE insurance_companies SET name = ?, note = ? WHERE id = ?`).run(name, note, id);
    return this.getInsuranceCompanyById(id);
  }

  deleteInsuranceCompany(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM insurance_companies WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // ===== Insurance Payments =====

  listInsurancePayments(filters: { storeIds: number[]; from?: string; to?: string }): InsurancePaymentRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds: string[] = [`ip.store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];

    if (filters.from) {
      conds.push(`(ip.payment_date = '' OR ip.payment_date >= ?)`);
      params.push(filters.from);
    }
    if (filters.to) {
      conds.push(`(ip.payment_date = '' OR ip.payment_date <= ?)`);
      params.push(filters.to);
    }

    return this.db
      .prepare(
        `SELECT ip.*, COALESCE(ic.name, '') AS insurance_company_name
         FROM insurance_payments ip
         LEFT JOIN insurance_companies ic ON ic.id = ip.insurance_company_id
         WHERE ${conds.join(' AND ')}
         ORDER BY ip.month DESC, ip.id DESC`
      )
      .all(...params) as unknown as InsurancePaymentRecord[];
  }

  createInsurancePayment(storeId: number, body: any): InsurancePaymentRecord {
    const month = assertYearMonth(body?.month, '缴费月份');
    const insuranceType = String(body?.insurance_type ?? '').trim();
    const insuranceCompanyId = this.resolveOptionalId(body?.insurance_company_id);
    const amount = assertNonNegativeNumber(body?.amount, '缴费金额', 0);
    const paymentDate = assertOptionalIsoDate(body?.payment_date, '缴费日期');
    const note = String(body?.note ?? '').trim();
    let expenseId = this.resolveOptionalId(body?.expense_id);

    this.db.exec('BEGIN');
    try {
      if (body?.create_expense && !expenseId && amount > 0) {
        const expType = this.db
          .prepare(`SELECT id FROM expense_types WHERE name LIKE '%保险%' ORDER BY id ASC LIMIT 1`)
          .get() as any;
        const createdExp = this.createExpense(storeId, {
          expense_type_id: expType?.id ?? null,
          insurance_company_id: insuranceCompanyId,
          invoice_no: `INS-${month}`,
          vat_rate: 0,
          net_amount: amount,
          vat_amount: 0,
          total_amount: amount,
          invoice_date: paymentDate || `${month}-01`,
          pay_method: 'bank',
          pay_status: paymentDate ? 'paid' : 'unpaid',
          due_date: paymentDate || `${month}-01`,
          note: note || `保险缴费 · ${insuranceType || month}`,
        });
        expenseId = createdExp.id;
      }

      const info = this.db
        .prepare(
          `INSERT INTO insurance_payments (store_id, month, insurance_type, insurance_company_id, amount, payment_date, note, expense_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(storeId, month, insuranceType, insuranceCompanyId, amount, paymentDate, note, expenseId);

      this.db.exec('COMMIT');
      return this.db
        .prepare(
          `SELECT ip.*, COALESCE(ic.name, '') AS insurance_company_name
           FROM insurance_payments ip
           LEFT JOIN insurance_companies ic ON ic.id = ip.insurance_company_id
           WHERE ip.id = ?`
        )
        .get(Number(info.lastInsertRowid)) as unknown as InsurancePaymentRecord;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  deleteInsurancePayment(id: number, storeId: number): boolean {
    const res = this.db
      .prepare(`DELETE FROM insurance_payments WHERE id = ? AND store_id = ?`)
      .run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  // ===== Employees, Leave & Payroll =====

  listEmployees(storeIds: number[]): EmployeeRecord[] {
    if (storeIds.length === 0) return [];
    const placeholders = storeIds.map(() => '?').join(',');
    return this.db
      .prepare(
        `SELECT id, name, store_id, position, phone, start_date, note, is_active
         FROM employees WHERE store_id IN (${placeholders}) ORDER BY id ASC`
      )
      .all(...storeIds) as unknown as EmployeeRecord[];
  }

  getEmployeeById(id: number, storeId: number): EmployeeRecord | null {
    return (
      (this.db
        .prepare(
          `SELECT id, name, store_id, position, phone, start_date, note, is_active
           FROM employees WHERE id = ? AND store_id = ?`
        )
        .get(id, storeId) as unknown as EmployeeRecord | undefined) ?? null
    );
  }

  getEmployeeByIdAnyStore(id: number): EmployeeRecord | null {
    return (
      (this.db
        .prepare(
          `SELECT id, name, store_id, position, phone, start_date, note, is_active
           FROM employees WHERE id = ?`
        )
        .get(id) as unknown as EmployeeRecord | undefined) ?? null
    );
  }

  setEmployeeActive(id: number, active: boolean, storeId?: number): boolean {
    const filter = storeId === undefined ? [] : [storeId];
    return Number(this.db.prepare(`UPDATE employees SET is_active = ? WHERE id = ?${filter.length ? ' AND store_id = ?' : ''}`)
      .run(active ? 1 : 0, id, ...filter).changes) > 0;
  }

  createEmployee(storeId: number, body: any): EmployeeRecord {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new Error('员工姓名不能为空');
    const position = String(body?.position ?? '').trim();
    const phone = String(body?.phone ?? '').trim();
    const startDate = assertOptionalIsoDate(body?.start_date, '入职日期');
    const note = String(body?.note ?? '').trim();

    const info = this.db
      .prepare(
        `INSERT INTO employees (name, store_id, position, phone, start_date, note) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(name, storeId, position, phone, startDate, note);
    return this.getEmployeeById(Number(info.lastInsertRowid), storeId)!;
  }

  updateEmployee(id: number, storeId: number, body: any): EmployeeRecord | null {
    const cur = this.getEmployeeById(id, storeId);
    if (!cur) return null;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const position = body?.position !== undefined ? String(body.position).trim() : cur.position;
    const phone = body?.phone !== undefined ? String(body.phone).trim() : cur.phone;
    const startDate =
      body?.start_date !== undefined ? assertOptionalIsoDate(body.start_date, '入职日期') : cur.start_date;
    const note = body?.note !== undefined ? String(body.note).trim() : cur.note;
    this.db
      .prepare(
        `UPDATE employees SET name = ?, position = ?, phone = ?, start_date = ?, note = ? WHERE id = ? AND store_id = ?`
      )
      .run(name, position, phone, startDate, note, id, storeId);
    return this.getEmployeeById(id, storeId);
  }

  updateEmployeeById(id: number, body: any, actorId: number): EmployeeRecord | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const updated = this.writeEmployeeById(id, body, actorId);
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private writeEmployeeById(id: number, body: any, actorId: number): EmployeeRecord | null {
    const cur = this.getEmployeeByIdAnyStore(id);
    if (!cur) return null;
    const nextStoreId =
      body?.store_id !== undefined && Number.isInteger(Number(body.store_id)) && Number(body.store_id) > 0
        ? Number(body.store_id)
        : cur.store_id;
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const position = body?.position !== undefined ? String(body.position).trim() : cur.position;
    const phone = body?.phone !== undefined ? String(body.phone).trim() : cur.phone;
    const startDate =
      body?.start_date !== undefined ? assertOptionalIsoDate(body.start_date, '入职日期') : cur.start_date;
    const note = body?.note !== undefined ? String(body.note).trim() : cur.note;
    this.db
      .prepare(
        `UPDATE employees SET store_id = ?, name = ?, position = ?, phone = ?, start_date = ?, note = ? WHERE id = ?`
      )
      .run(nextStoreId, name, position, phone, startDate, note, id);
    if (nextStoreId !== cur.store_id) {
      this.db.prepare(`INSERT INTO employee_store_transfers (employee_id, from_store_id, to_store_id, actor_id)
        VALUES (?, ?, ?, ?)`).run(id, cur.store_id, nextStoreId, actorId);
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='attendance_employee_grants' AND type='table'").get()) {
        this.db.prepare('DELETE FROM attendance_employee_grants WHERE employee_id = ?').run(id);
      }
    }
    return this.getEmployeeByIdAnyStore(id);
  }

  listEmployeeTransfers(id: number): EmployeeTransfer[] {
    return this.db.prepare(`SELECT t.*, origin.name AS from_store_name, destination.name AS to_store_name
      FROM employee_store_transfers t
      LEFT JOIN stores origin ON origin.id = t.from_store_id
      LEFT JOIN stores destination ON destination.id = t.to_store_id
      WHERE t.employee_id = ? ORDER BY t.id DESC`).all(id) as unknown as EmployeeTransfer[];
  }

  deleteEmployeeById(id: number): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const historyTables = new Set(this.db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'
        AND name IN ('payroll', 'leave', 'leave_register', 'attendance_checkins', 'attendance_edit_audit', 'employee_store_transfers')`)
        .all().map(row => String(row.name)));
      for (const table of historyTables) {
        if (this.db.prepare(`SELECT 1 FROM ${table} WHERE employee_id = ? LIMIT 1`).get(id)) {
          throw conflictError('员工已有工资、请假、考勤或调店记录，只能停用');
        }
      }
      const deleted = this.db.prepare('DELETE FROM employees WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return Number(deleted.changes) > 0;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listLeave(filters: { storeIds: number[]; from?: string; to?: string }): LeaveRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds: string[] = [`l.store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];

    if (filters.from) {
      conds.push(`l.leave_date >= ?`);
      params.push(filters.from);
    }
    if (filters.to) {
      conds.push(`l.leave_date <= ?`);
      params.push(filters.to);
    }

    return this.db
      .prepare(
        `SELECT l.*, emp.name AS employee_name
         FROM leave l
         JOIN employees emp ON emp.id = l.employee_id
         WHERE ${conds.join(' AND ')}
         ORDER BY l.leave_date DESC, l.id DESC`
      )
      .all(...params) as unknown as LeaveRecord[];
  }

  createLeave(storeId: number, body: any): LeaveRecord {
    const employeeId = Number(body?.employee_id);
    const emp = Number.isInteger(employeeId) ? this.getEmployeeById(employeeId, storeId) : null;
    if (!emp) throw new Error('所选员工不属于当前门店或不存在');

    const leaveDate = assertIsoDate(body?.leave_date, '请假日期');
    const allDay = body?.all_day === undefined ? 1 : body.all_day ? 1 : 0;
    const startTime = allDay ? '' : String(body?.start_time ?? '').trim();
    const endTime = allDay ? '' : String(body?.end_time ?? '').trim();
    const leaveType = String(body?.leave_type ?? '事假').trim() || '事假';
    const reason = String(body?.reason ?? '').trim();

    const info = this.db
      .prepare(
        `INSERT INTO leave (employee_id, store_id, leave_date, all_day, start_time, end_time, leave_type, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(employeeId, storeId, leaveDate, allDay, startTime, endTime, leaveType, reason);

    return this.db
      .prepare(
        `SELECT l.*, emp.name AS employee_name
         FROM leave l JOIN employees emp ON emp.id = l.employee_id WHERE l.id = ?`
      )
      .get(Number(info.lastInsertRowid)) as unknown as LeaveRecord;
  }

  deleteLeave(id: number, storeId: number): boolean {
    const res = this.db
      .prepare(
        'DELETE FROM leave WHERE id = ? AND store_id = ?'
      )
      .run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  listPayroll(filters: { storeIds: number[]; month?: string; from?: string; to?: string }): PayrollRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds: string[] = [`p.store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];

    if (filters.month) {
      conds.push(`p.month = ?`);
      params.push(filters.month);
    } else {
      if (filters.from) {
        conds.push(`p.month >= ?`);
        params.push(filters.from.slice(0, 7));
      }
      if (filters.to) {
        conds.push(`p.month <= ?`);
        params.push(filters.to.slice(0, 7));
      }
    }

    return this.db
      .prepare(
        `SELECT p.*, emp.name AS employee_name,
                (SELECT e.id FROM expense e WHERE e.payroll_id = p.id AND e.store_id = p.store_id ORDER BY e.id LIMIT 1) AS expense_id
         FROM payroll p
         JOIN employees emp ON emp.id = p.employee_id
         WHERE ${conds.join(' AND ')}
         ORDER BY p.month DESC, p.id DESC`
      )
      .all(...params) as unknown as PayrollRecord[];
  }

  createPayroll(storeId: number, body: any): PayrollRecord {
    const employeeId = Number(body?.employee_id);
    const emp = Number.isInteger(employeeId) ? this.getEmployeeById(employeeId, storeId) : null;
    if (!emp) throw new Error('所选员工不属于当前门店或不存在');

    const month = assertYearMonth(body?.month, '工资月份');
    const netWage = assertNonNegativeNumber(body?.net_wage, '实发工资', 0);

    this.db.exec('BEGIN');
    try {
      const info = this.db
        .prepare('INSERT INTO payroll (employee_id, store_id, month, net_wage) VALUES (?, ?, ?, ?)')
        .run(employeeId, storeId, month, netWage);
      const payrollId = Number(info.lastInsertRowid);

      if (body?.create_expense && netWage > 0) {
        const expType = this.db
          .prepare(`SELECT id FROM expense_types WHERE name LIKE '%工资%' ORDER BY id ASC LIMIT 1`)
          .get() as any;
        const payDate = assertOptionalIsoDate(body?.payment_date, '发放日期') || `${month}-28`;
        this.createExpense(storeId, {
          expense_type_id: expType?.id ?? null,
          invoice_no: `PAY-${month}-${payrollId}`,
          vat_rate: 0,
          net_amount: netWage,
          vat_amount: 0,
          total_amount: netWage,
          invoice_date: payDate,
          pay_method: 'bank',
          pay_status: 'paid',
          payroll_id: payrollId,
          due_date: payDate,
          note: `${emp.name} ${month} 实发工资`,
        });
      }

      this.db.exec('COMMIT');
      return this.db
        .prepare(
          `SELECT p.*, emp.name AS employee_name,
                  (SELECT e.id FROM expense e WHERE e.payroll_id = p.id AND e.store_id = p.store_id ORDER BY e.id LIMIT 1) AS expense_id
           FROM payroll p JOIN employees emp ON emp.id = p.employee_id WHERE p.id = ?`
        )
        .get(payrollId) as unknown as PayrollRecord;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  deletePayroll(id: number, storeId: number): boolean {
    const res = this.db
      .prepare(
        'DELETE FROM payroll WHERE id = ? AND store_id = ?'
      )
      .run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  // ===== Tax Payments =====

  listTaxPayments(filters: { storeIds: number[]; from?: string; to?: string; periodMonth?: string }): TaxPaymentRecord[] {
    if (filters.storeIds.length === 0) return [];
    const placeholders = filters.storeIds.map(() => '?').join(',');
    const conds = [`store_id IN (${placeholders})`];
    const params: Array<string | number> = [...filters.storeIds];
    if (filters.periodMonth) {
      conds.push(`period_month = ?`);
      params.push(filters.periodMonth);
    } else {
      if (filters.from) {
        conds.push(`period_month >= ?`);
        params.push(filters.from.slice(0, 7));
      }
      if (filters.to) {
        conds.push(`period_month <= ?`);
        params.push(filters.to.slice(0, 7));
      }
    }
    return this.db
      .prepare(
        `SELECT id, period_month, tax_type, amount, payment_date, note
         FROM tax_payments WHERE ${conds.join(' AND ')} ORDER BY period_month DESC, id DESC`
      )
      .all(...params) as unknown as TaxPaymentRecord[];
  }

  listLegacyTaxPayments(): TaxPaymentRecord[] {
    return this.db.prepare(`
      SELECT id, period_month, tax_type, amount, payment_date, note
      FROM tax_payments WHERE store_id IS NULL ORDER BY period_month DESC, id DESC
    `).all() as unknown as TaxPaymentRecord[];
  }

  createTaxPayment(storeId: number, body: any): TaxPaymentRecord {
    const periodMonth = assertYearMonth(body?.period_month, '税款所属月份');
    const taxType = String(body?.tax_type ?? 'VAT 增值税').trim() || 'VAT 增值税';
    const amount = assertNonNegativeNumber(body?.amount, '缴税金额', 0);
    const paymentDate = assertOptionalIsoDate(body?.payment_date, '缴款日期');
    const note = String(body?.note ?? '').trim();

    const info = this.db
      .prepare(
        `INSERT INTO tax_payments (store_id, period_month, tax_type, amount, payment_date, note) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(storeId, periodMonth, taxType, amount, paymentDate, note);
    return this.db
      .prepare(`SELECT id, period_month, tax_type, amount, payment_date, note FROM tax_payments WHERE id = ?`)
      .get(Number(info.lastInsertRowid)) as unknown as TaxPaymentRecord;
  }

  deleteTaxPayment(id: number, storeId: number): boolean {
    const res = this.db.prepare(`DELETE FROM tax_payments WHERE id = ? AND store_id = ?`).run(id, storeId);
    return Number(res.changes || 0) > 0;
  }

  // ===== 3-Level Categories =====

  listCategories(): FinanceCategory[] {
    return this.db
      .prepare(`SELECT id, level1, level2, level3 FROM categories ORDER BY level1 ASC, level2 ASC, level3 ASC, id ASC`)
      .all() as unknown as FinanceCategory[];
  }

  createCategory(body: any): FinanceCategory {
    const level1 = String(body?.level1 ?? '').trim();
    if (!level1) throw new Error('一级分类不能为空');
    const level2 = String(body?.level2 ?? '').trim();
    const level3 = String(body?.level3 ?? '').trim();
    const info = this.db
      .prepare(`INSERT INTO categories (level1, level2, level3) VALUES (?, ?, ?)`)
      .run(level1, level2, level3);
    return this.db
      .prepare(`SELECT id, level1, level2, level3 FROM categories WHERE id = ?`)
      .get(Number(info.lastInsertRowid)) as unknown as FinanceCategory;
  }

  deleteCategory(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM categories WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // ===== Payment Order Batch Commit =====

  private resolveOrCreateExpenseTypeByKeyword(keyword: string, fallbackName: string): number {
    const existing = this.db
      .prepare(`SELECT id FROM expense_types WHERE name LIKE ? ORDER BY id ASC LIMIT 1`)
      .get(`%${keyword}%`) as { id?: number } | undefined;
    if (existing?.id) return Number(existing.id);
    const created = this.createExpenseType({ name: fallbackName });
    return created.id;
  }

  private resolveOrCreateInsuranceCompanyByName(rawName: string): number | null {
    const name = String(rawName || '').trim();
    if (!name) return null;
    const exact = this.db
      .prepare(`SELECT id FROM insurance_companies WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1`)
      .get(name) as { id?: number } | undefined;
    if (exact?.id) return Number(exact.id);
    const created = this.createInsuranceCompany({ name, note: '付款单识别自动创建' });
    return created.id;
  }

  commitPaymentOrderBatch(
    storeId: number,
    rawRows: any[]
  ): {
    committedCount: number;
    totalAmount: number;
    payrollCount: number;
    insuranceCount: number;
    taxCount: number;
    otherCount: number;
    expenseIds: number[];
  } {
    if (!Array.isArray(rawRows) || rawRows.length === 0) {
      throw new Error('请至少保留一条要录入的付款明细');
    }

    const salaryTypeId = this.resolveOrCreateExpenseTypeByKeyword('工资', '员工工资');
    const insuranceTypeId = this.resolveOrCreateExpenseTypeByKeyword('保险', '保险缴费');
    const taxTypeId = this.resolveOrCreateExpenseTypeByKeyword('税', '税款缴纳');

    let payrollCount = 0;
    let insuranceCount = 0;
    let taxCount = 0;
    let otherCount = 0;
    let totalAmount = 0;
    const expenseIds: number[] = [];

    this.db.exec('BEGIN');
    try {
      for (let idx = 0; idx < rawRows.length; idx++) {
        const row = rawRows[idx] ?? {};
        const rowLabel = `第 ${idx + 1} 行`;
        const category = String(row.category || 'other').trim();
        if (!['salary', 'insurance', 'tax', 'other'].includes(category)) {
          throw new Error(`${rowLabel} 类别无效: ${category}`);
        }

        const amount = assertNonNegativeNumber(row.amount, `${rowLabel} 金额`);
        if (amount <= 0) {
          throw new Error(`${rowLabel} 金额必须大于 0`);
        }

        const paymentDate = assertIsoDate(row.payment_date, `${rowLabel} 付款日期`);
        const month =
          row.month && String(row.month).trim()
            ? assertYearMonth(row.month, `${rowLabel} 所属月份`)
            : paymentDate.slice(0, 7);
        const payStatus = row.pay_status === 'unpaid' ? 'unpaid' : 'paid';
        const recipientName = String(row.recipient_name ?? '').trim();
        const vs = String(row.vs ?? '').trim();
        const ks = String(row.ks ?? '').trim();
        const ss = String(row.ss ?? '').trim();
        const iban = String(row.iban ?? '').trim();
        const message = String(row.message ?? '').trim();

        const extraNote = String(row.note ?? '').trim();
        const symbolParts = [
          vs ? `VS:${vs}` : '',
          ks ? `KS:${ks}` : '',
          ss ? `SS:${ss}` : '',
          iban ? `IBAN:${iban.replace(/\s+/g, '')}` : '',
        ].filter(Boolean);
        const composedNote =
          extraNote ||
          [message, symbolParts.join(' ')].filter(Boolean).join(' · ') ||
          `${recipientName} (${month})`;

        if (category === 'salary') {
          let payrollId: number | null = null;
          const employeeId = this.resolveOptionalId(row.employee_id);
          let empName = recipientName;

          if (employeeId) {
            const emp = this.getEmployeeById(employeeId, storeId);
            if (!emp) {
              throw new Error(`${rowLabel} 所选员工不存在或不属于当前门店`);
            }
            empName = empName || emp.name;
            const pInfo = this.db
              .prepare('INSERT INTO payroll (employee_id, store_id, month, net_wage) VALUES (?, ?, ?, ?)')
              .run(employeeId, storeId, month, amount);
            payrollId = Number(pInfo.lastInsertRowid);
          }

          const createdExp = this.createExpense(storeId, {
            expense_type_id: salaryTypeId,
            company_name: empName || '员工工资',
            invoice_no: vs || `PAY-${month}${payrollId ? `-${payrollId}` : ''}`,
            vat_rate: 0,
            net_amount: amount,
            vat_amount: 0,
            total_amount: amount,
            invoice_date: paymentDate,
            due_date: paymentDate,
            pay_method: 'bank',
            pay_status: payStatus,
            payroll_id: payrollId,
            note: composedNote || `${empName || '员工'} ${month} 工资`,
          });
          expenseIds.push(createdExp.id);
          payrollCount += 1;
        } else if (category === 'insurance') {
          let insuranceCompanyId = this.resolveOptionalId(row.insurance_company_id);
          if (!insuranceCompanyId && recipientName) {
            insuranceCompanyId = this.resolveOrCreateInsuranceCompanyByName(recipientName);
          }
          const insType = String(row.insurance_type ?? '').trim() || '社会/医疗保险';
          const companyLabel =
            recipientName ||
            (insuranceCompanyId ? this.getInsuranceCompanyById(insuranceCompanyId)?.name || '' : '') ||
            insType;

          const createdExp = this.createExpense(storeId, {
            expense_type_id: insuranceTypeId,
            insurance_company_id: insuranceCompanyId,
            company_name: companyLabel,
            invoice_no: vs || `INS-${month}`,
            vat_rate: 0,
            net_amount: amount,
            vat_amount: 0,
            total_amount: amount,
            invoice_date: paymentDate,
            due_date: paymentDate,
            pay_method: 'bank',
            pay_status: payStatus,
            note: composedNote || `保险缴费 · ${insType}`,
          });

          this.db
            .prepare(
              `INSERT INTO insurance_payments (store_id, month, insurance_type, insurance_company_id, amount, payment_date, note, expense_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              storeId,
              month,
              insType,
              insuranceCompanyId,
              amount,
              payStatus === 'paid' ? paymentDate : '',
              composedNote,
              createdExp.id
            );

          expenseIds.push(createdExp.id);
          insuranceCount += 1;
        } else if (category === 'tax') {
          const taxType = String(row.tax_type ?? '').trim() || recipientName || '代扣预缴所得税';
          const createdExp = this.createExpense(storeId, {
            expense_type_id: taxTypeId,
            company_name: recipientName || 'Daňový úrad',
            invoice_no: vs || `TAX-${month}`,
            vat_rate: 0,
            net_amount: amount,
            vat_amount: 0,
            total_amount: amount,
            invoice_date: paymentDate,
            due_date: paymentDate,
            pay_method: 'bank',
            pay_status: payStatus,
            note: composedNote || `税款缴纳 · ${taxType}`,
          });

          this.db
            .prepare(
              `INSERT INTO tax_payments (store_id, period_month, tax_type, amount, payment_date, note)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(storeId, month, taxType, amount, payStatus === 'paid' ? paymentDate : '', composedNote);

          expenseIds.push(createdExp.id);
          taxCount += 1;
        } else {
          const createdExp = this.createExpense(storeId, {
            expense_type_id: null,
            company_name: recipientName || '其他银行付款',
            invoice_no: vs || `PAY-${paymentDate}`,
            vat_rate: 0,
            net_amount: amount,
            vat_amount: 0,
            total_amount: amount,
            invoice_date: paymentDate,
            due_date: paymentDate,
            pay_method: 'bank',
            pay_status: payStatus,
            note: composedNote,
          });
          expenseIds.push(createdExp.id);
          otherCount += 1;
        }

        totalAmount = roundCurrency(totalAmount + amount);
      }

      this.db.exec('COMMIT');
      return {
        committedCount: rawRows.length,
        totalAmount,
        payrollCount,
        insuranceCount,
        taxCount,
        otherCount,
        expenseIds,
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close() {
    this.db.close();
  }
}

let defaultFinanceStore: FinanceStore | null = null;
export function getFinanceStore(): FinanceStore {
  if (!defaultFinanceStore) {
    defaultFinanceStore = new FinanceStore();
  }
  return defaultFinanceStore;
}
