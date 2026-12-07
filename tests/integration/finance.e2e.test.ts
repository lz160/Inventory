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
import { getTodayBratislava } from '../../src/modules/finance/routes';
import { attendancePresetEnd, attendanceWorkMinutes } from '../../src/modules/finance/attendanceTime';
import { editAttendanceDay, exportLeaveRegister, listLeaveRegister, resolveAttendanceConflict, saveLeaveRegister } from '../../src/modules/finance/leaveRegister';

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

  it('lets an authorized director edit an existing attendance day only in the selected store', async () => {
    const employee = financeStore.createEmployee(1, { name: 'Attendance editor fixture' });
    const registration = financeStore.db.prepare(`INSERT INTO leave_register
      (store_id, employee_id, employee_name, kind, start_date, end_date, expected_end, verified, status, version)
      VALUES (1, ?, ?, 'sick', '2025-01-03', '2025-01-05', '2025-01-06', 1, 'confirmed', 1)`)
      .run(employee.id, employee.name);
    const endpoint = `/api/leave-register/attendance/${employee.id}`;
    const edit = {
      method: 'PATCH',
      body: JSON.stringify({
        kind: 'present', start_time: '09:00', end_time: '17:30',
        revision: `leave:${registration.lastInsertRowid}:1`,
      }),
    };
    assert.equal((await reqJson(endpoint + '/2025-01-04', edit)).status, 403);

    const credentials = { username: 'attendance-editor', password: 'AttendancePass123!' };
    const user = await reqJson('/api/users', {
      method: 'POST',
      body: JSON.stringify({
        ...credentials, displayName: 'Attendance Editor', role: 'director',
        allStores: false, assignedStoreIds: [1], permissions: ['leave'], isActive: true,
      }),
    }, adminToken);
    assert.equal(user.status, 201);
    const selectStore = async () => {
      const login = await reqJson('/api/auth/login', { method: 'POST', body: JSON.stringify(credentials) }, null);
      assert.equal(login.status, 200);
      const token = login.body.data.token;
      assert.equal((await reqJson('/api/auth/select-store', {
        method: 'POST', body: JSON.stringify({ storeId: 1 }),
      }, token)).status, 200);
      return token;
    };
    const readOnly = await selectStore();
    assert.equal((await reqJson('/api/leave-register?month=2025-01', {}, readOnly)).status, 200);
    assert.equal((await reqJson(endpoint + '/2025-01-04', edit, readOnly)).status, 403);
    assert.equal((await reqJson(`/api/leave-register/${registration.lastInsertRowid}`, {
      method: 'PATCH', body: JSON.stringify({ version: 1, action: 'save' }),
    }, readOnly)).status, 403);
    const granted = await reqJson('/api/users/' + user.body.data.id, {
      method: 'PATCH', body: JSON.stringify({ permissions: ['leave', 'attendance_edit'] }),
    }, adminToken);
    assert.equal(granted.status, 200);
    assert.deepEqual(granted.body.data.permissions, ['leave', 'attendance_edit']);
    const token = await selectStore();
    assert.equal((await reqJson(endpoint + '/2025-01-04', { ...edit, headers: { 'X-Store-Id': '99999' } }, token)).status, 409);
    assert.equal((await reqJson(endpoint + '/2025-01-06', edit, token)).status, 404);
    const unchanged = await reqJson(endpoint + '/2025-01-04', {
      method: 'PATCH',
      body: JSON.stringify({ kind: 'sick', revision: `leave:${registration.lastInsertRowid}:1` }),
    }, token);
    assert.equal(unchanged.status, 200);
    assert.equal(unchanged.body.data.end_date, '2025-01-05');
    assert.equal(unchanged.body.data.expected_end, '2025-01-06');
    assert.equal(unchanged.body.data.verified, 1);
    assert.equal((await reqJson(endpoint + '/2025-01-04', edit, token)).status, 200);
    assert.equal((await reqJson(endpoint + '/2025-01-04', edit, token)).status, 409);

    const month = await reqJson('/api/leave-register?month=2025-01', {}, token);
    assert.equal(month.status, 200);
    const result = month.body.data;
    assert.deepEqual(result.rows.filter((row: any) => row.employee_id === employee.id)
      .map((row: any) => [row.start_date, row.end_date]), [
      ['2025-01-05', '2025-01-05'], ['2025-01-03', '2025-01-03'],
    ]);
    const checkin = result.checkins.find((row: any) => row.employee_id === employee.id);
    assert.equal(checkin.start_time, '09:00');
    assert.equal(checkin.end_time, '17:30');
    const changed = await reqJson(endpoint + '/2025-01-04', {
      method: 'PATCH', body: JSON.stringify({ kind: 'vacation', revision: `${checkin.checked_in_at}:${checkin.revision}` }),
    }, token);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.kind, 'vacation');
    assert.equal(changed.body.data.status, 'confirmed');
    const audits = financeStore.db.prepare(`SELECT actor_id, previous, current FROM attendance_edit_audit
      WHERE store_id=1 AND employee_id=? ORDER BY id`).all(employee.id);
    assert.equal(audits.length, 2);
    assert.equal(audits[0].actor_id, user.body.data.id);
    assert.equal(JSON.parse(String(audits[0].previous)).kind, 'sick');
    assert.equal(JSON.parse(String(audits[1].current)).kind, 'vacation');
    const empty = endpoint + '/2025-01-08';
    const backfill = { method: 'POST', body: JSON.stringify({ kind: 'present', start_time: '08:30', end_time: '17:00' }) };
    assert.equal((await reqJson(empty, backfill, token)).status, 403);
    assert.equal((await reqJson('/api/users/' + user.body.data.id, {
      method: 'PATCH', body: JSON.stringify({ permissions: ['leave', 'attendance_edit', 'attendance_backfill'] }),
    }, adminToken)).status, 200);
    const authorized = await selectStore();
    const inserted = await reqJson(empty, backfill, authorized);
    assert.equal(inserted.status, 201);
    assert.equal((await reqJson(empty, backfill, authorized)).status, 409);
    const conflict = financeStore.db.prepare(`INSERT INTO leave_register
      (store_id, employee_id, employee_name, kind, start_date, end_date, verified, status, version)
      VALUES (1, ?, ?, 'sick', '2025-01-07', '2025-01-09', 0, 'confirmed', 1)`).run(employee.id, employee.name);
    const keepRevision = `${inserted.body.data.checked_in_at}:${inserted.body.data.revision}`;
    const resolve = { method: 'POST', body: JSON.stringify({
      revision: [keepRevision, `leave:${conflict.lastInsertRowid}:1`].sort().join('|'), keepRevision,
    }) };
    assert.equal((await reqJson(empty + '/resolve', resolve, authorized)).status, 200);
    assert.equal((await reqJson(empty + '/resolve', resolve, authorized)).status, 409);
    const remaining = financeStore.db.prepare(`SELECT start_date, end_date FROM leave_register
      WHERE employee_id=? AND start_date IN ('2025-01-07','2025-01-09') ORDER BY start_date`).all(employee.id);
    assert.deepEqual(remaining.map(row => [row.start_date, row.end_date]), [
      ['2025-01-07', '2025-01-07'], ['2025-01-09', '2025-01-09'],
    ]);
    financeStore.db.prepare('DELETE FROM attendance_checkins WHERE employee_id=?').run(employee.id);
    financeStore.db.prepare('DELETE FROM leave_register WHERE store_id=1 AND employee_id=?').run(employee.id);
    financeStore.db.prepare('DELETE FROM attendance_edit_audit WHERE store_id=1 AND employee_id=?').run(employee.id);
    financeStore.db.prepare('DELETE FROM employees WHERE store_id=1 AND id=?').run(employee.id);
  });

  it('keeps quick attendance scoped to assigned employees and prevents conflicting whole-day entries', async () => {
    const signed = financeStore.createEmployee(1, { name: 'Quick attendance check-in' });
    const onLeave = financeStore.createEmployee(1, { name: 'Quick attendance leave' });
    const unassigned = financeStore.createEmployee(1, { name: 'Quick attendance unassigned' });
    const credentials = { username: 'quick-attendance', password: 'AttendancePass123!' };
    const account = await reqJson('/api/users', {
      method: 'POST', body: JSON.stringify({
        ...credentials, role: 'staff', displayName: 'Quick Attendance',
        allStores: false, assignedStoreIds: [1], permissions: ['attendance', 'attendance_edit'],
      }),
    }, adminToken);
    assert.equal(account.status, 201);
    assert.deepEqual(account.body.data.permissions, ['attendance']);
    assert.equal((await reqJson(`/api/users/${account.body.data.id}/attendance-employees`, {
      method: 'PUT', body: JSON.stringify({ employeeIds: [signed.id, onLeave.id] }),
    }, adminToken)).status, 200);
    const login = await reqJson('/api/auth/login', { method: 'POST', body: JSON.stringify(credentials) }, null);
    assert.equal(login.status, 200);
    const token = login.body.data.token;
    assert.equal((await reqJson('/api/auth/select-store', {
      method: 'POST', body: JSON.stringify({ storeId: 1 }),
    }, token)).status, 200);

    const today = getTodayBratislava();
    const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const endpoint = '/api/leave-register/attendance';
    const availability = (employeeId: number, date: string) =>
      reqJson(`${endpoint}/${employeeId}/availability?month=${date.slice(0, 7)}`, {}, token);
    const checkIn = (employeeId: number, date: string = today) =>
      reqJson(endpoint, { method: 'POST', body: JSON.stringify({
        employeeId, date, startTime: '09:00', endTime: '13:30',
      }) }, token);
    const requestLeave = (employeeId: number, dates: string[]) =>
      reqJson(endpoint + '/leave', { method: 'POST', body: JSON.stringify({
        employeeId, kind: 'sick', dates,
      }) }, token);

    const options = await reqJson(endpoint, {}, token);
    assert.deepEqual(options.body.data.employees.map((employee: { id: number }) => employee.id), [signed.id, onLeave.id]);
    assert.equal((await availability(unassigned.id, today)).status, 403);
    assert.equal((await checkIn(unassigned.id)).status, 403);
    assert.equal((await checkIn(signed.id, yesterday)).status, 422);
    const duplicates = await Promise.all([checkIn(signed.id), checkIn(signed.id)]);
    assert.deepEqual(duplicates.map(response => response.status).sort(), [201, 409]);
    const conflict = await requestLeave(signed.id, [yesterday, today]);
    assert.equal(conflict.status, 409);
    assert.ok(conflict.body.message.startsWith(today));
    const priorAvailability = await availability(signed.id, yesterday);
    assert.equal(priorAvailability.body.data.occupied[yesterday], undefined);
    assert.equal((await availability(signed.id, today)).body.data.occupied[today], 'present');

    const leave = await requestLeave(onLeave.id, [today, tomorrow]);
    assert.equal(leave.status, 201);
    assert.equal(leave.body.data.count, 2);
    const cannotSign = await checkIn(onLeave.id);
    assert.equal(cannotSign.status, 409);
    assert.match(cannotSign.body.message, /全天请假/);
    const updated = await reqJson(endpoint, {}, token);
    assert.deepEqual(updated.body.data.employees.find((employee: { id: number }) => employee.id === onLeave.id).absences, [
      { kind: 'sick', status: 'draft', allDay: true },
    ]);
    assert.equal((await availability(onLeave.id, tomorrow)).body.data.occupied[tomorrow], 'sick');

    assert.equal(attendancePresetEnd('09:00', 4), '13:30');
    assert.equal(attendancePresetEnd('09:00', 8), '17:30');
    assert.equal(attendanceWorkMinutes('09:00', '13:30'), 240);
    assert.equal(attendancePresetEnd('16:00', 8), '');
    financeStore.db.prepare('DELETE FROM attendance_checkins WHERE employee_id=?').run(signed.id);
    financeStore.db.prepare(`DELETE FROM leave_register_audit WHERE leave_id IN (SELECT id FROM leave_register WHERE employee_id=?)`).run(onLeave.id);
    financeStore.db.prepare('DELETE FROM leave_register WHERE employee_id=?').run(onLeave.id);
    financeStore.db.prepare('DELETE FROM employees WHERE id IN (?,?,?)').run(signed.id, onLeave.id, unassigned.id);
  });

  it('combines half-day sick leave and vacation with non-overlapping work in either order', async () => {
    const sick = financeStore.createEmployee(1, { name: 'Half-day sick fixture' });
    const vacation = financeStore.createEmployee(1, { name: 'Half-day vacation fixture' });
    const both = financeStore.createEmployee(1, { name: 'Two half days fixture' });
    const credentials = { username: 'half-day-test', password: 'AttendancePass123!' };
    const account = await reqJson('/api/users', {
      method: 'POST', body: JSON.stringify({
        ...credentials, role: 'staff', displayName: 'Half-day test',
        assignedStoreIds: [1], permissions: ['attendance'],
      }),
    }, adminToken);
    assert.equal(account.status, 201);
    const actor = account.body.data.id;
    assert.equal((await reqJson(`/api/users/${actor}/attendance-employees`, {
      method: 'PUT', body: JSON.stringify({ employeeIds: [sick.id, vacation.id, both.id] }),
    }, adminToken)).status, 200);
    const login = await reqJson('/api/auth/login', { method: 'POST', body: JSON.stringify(credentials) }, null);
    assert.equal(login.status, 200);
    const token = login.body.data.token;
    assert.equal((await reqJson('/api/auth/select-store', {
      method: 'POST', body: JSON.stringify({ storeId: 1 }),
    }, token)).status, 200);

    const day = getTodayBratislava();
    const month = day.slice(0, 7);
    const endpoint = '/api/leave-register/attendance';
    const checkIn = (employeeId: number, startTime: string, endTime: string) =>
      reqJson(endpoint, { method: 'POST', body: JSON.stringify({employeeId, date: day, startTime, endTime}) }, token);
    const request = (employeeId: number, kind: string, halfDay: string) =>
      reqJson(endpoint + '/leave', { method: 'POST', body: JSON.stringify({employeeId, dates:[day], kind, halfDay}) }, token);
    const occupied = async (employeeId: number, half: string) => {
      const response = await reqJson(`${endpoint}/${employeeId}/availability?month=${month}&halfDay=${half}`, {}, token);
      assert.equal(response.status, 200);
      return response.body.data.occupied[day];
    };
    const db = financeStore.db;
    const leaveFor = (id: number) => listLeaveRegister(db, 1, month).find(row => row.employee_id === id)!;
    try {
      assert.equal((await request(sick.id, 'sick', 'am')).status, 201);
      assert.equal((await request(sick.id, 'vacation', 'am')).status, 409);
      assert.equal((await checkIn(sick.id, '08:30', '13:00')).status, 409);
      assert.equal((await checkIn(sick.id, '12:30', '17:30')).status, 409);
      assert.equal((await checkIn(sick.id, '12:30', '17:00')).status, 201);
      const sickLeave = leaveFor(sick.id);
      assert.deepEqual([sickLeave.half_day, sickLeave.start_time, sickLeave.end_time], ['am', '08:30', '12:30']);

      assert.equal((await checkIn(vacation.id, '08:30', '13:00')).status, 201);
      assert.equal(await occupied(vacation.id, ''), 'present');
      assert.equal(await occupied(vacation.id, 'am'), 'present');
      assert.equal(await occupied(vacation.id, 'pm'), undefined);
      assert.equal((await request(vacation.id, 'vacation', 'pm')).status, 201);
      const vacationLeave = leaveFor(vacation.id);
      assert.equal(vacationLeave.half_day, 'pm');

      assert.equal((await request(both.id, 'sick', 'am')).status, 201);
      assert.equal(await occupied(both.id, 'pm'), undefined);
      assert.equal((await request(both.id, 'vacation', 'pm')).status, 201);
      assert.equal((await checkIn(both.id, '17:00', '21:30')).status, 409);

      for (const row of [sickLeave, vacationLeave]) {
        saveLeaveRegister(db, 1, actor, {action:'confirm', version:row.version}, row.id);
      }
      const checkin = db.prepare('SELECT * FROM attendance_checkins WHERE employee_id=? AND business_date=?').get(sick.id, day)!;
      const keepRevision = `${checkin.checked_in_at}:${checkin.revision}`;
      const revision = [keepRevision, `leave:${sickLeave.id}:2`].sort().join('|');
      assert.throws(() => resolveAttendanceConflict(db, 1, actor, sick.id, day, day, {revision, keepRevision}), /考勤记录已更新/);
      assert.throws(() => editAttendanceDay(db, 1, actor, sick.id, day, day, {
        kind:'present', revision, start_time:'12:00', end_time:'16:30',
      }), /上班时间与请假冲突/);
      editAttendanceDay(db, 1, actor, sick.id, day, day, {kind:'present', revision, start_time:'12:30', end_time:'16:30'});
      assert.equal(leaveFor(sick.id).status, 'confirmed');

      const rows = listLeaveRegister(db, 1, month).filter(row => [sick.id, vacation.id, both.id].includes(row.employee_id));
      const book = XLSX.read(exportLeaveRegister(rows, month, 'Test', 'sk', day), {type:'buffer'});
      const details = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.Podrobnosti, {header:1}).slice(1);
      assert.equal(details.length, 2);
      assert.deepEqual(details.map(row => [row[8], row[9]]), [[0.5, 0], [0.5, 0]]);
      const previousDay = new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const priorHalf = saveLeaveRegister(db, 1, actor, {
        employee_id: both.id, kind: 'vacation', half_day: 'pm', start_date: previousDay,
      });
      editAttendanceDay(db, 1, actor, both.id, previousDay, day, {
        kind: 'present', start_time: '08:30', end_time: '13:00', revision: `leave:${priorHalf.id}:1`,
      }, true);
      assert.equal(db.prepare('SELECT half_day, status FROM leave_register WHERE id=?').get(priorHalf.id)?.half_day, 'pm');
    } finally {
      for (const employee of [sick, vacation, both]) {
        db.prepare('DELETE FROM attendance_edit_audit WHERE employee_id=?').run(employee.id);
        db.prepare('DELETE FROM attendance_checkins WHERE employee_id=?').run(employee.id);
        db.prepare('DELETE FROM leave_register_audit WHERE leave_id IN (SELECT id FROM leave_register WHERE employee_id=?)').run(employee.id);
        db.prepare('DELETE FROM leave_register WHERE employee_id=?').run(employee.id);
        db.prepare('DELETE FROM attendance_employee_grants WHERE employee_id=?').run(employee.id);
        db.prepare('DELETE FROM employees WHERE id=?').run(employee.id);
      }
    }
  });

  it('confirms distinct daily and monthly closing states and flags later changes', async () => {
    const month = '2025-02';
    const endpoint = '/api/finance/closing';
    const data = async () => (await reqJson(endpoint + '?month=' + month)).body.data;
    const save = (body: object) => reqJson(endpoint + '/' + month, { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await reqJson(endpoint + '?month=' + month, {}, staffToken)).status, 403);
    const income = financeStore.createIncome(1, { txn_date: month + '-01', cash_amount: 60, card_amount: 20, public_revenue: 18 });
    financeStore.createIncome(1, { txn_date: month + '-01', cash_amount: 40 });
    const first = await data();
    assert.equal(first.days[0].cash, 10000);
    assert.equal(first.days[0].publicIncome, 1800);
    assert.equal(first.days[1].status, 'missing');
    assert.equal((await save({ revision: first.monthRevision })).status, 422);
    for (const [index, day] of first.days.entries()) {
      const result = await save({ date: day.date, revision: day.revision,
        status: index === 0 ? 'confirmed' : 'rest', drawer: 35000, take: 10000 });
      assert.equal(result.status, 200);
    }
    const ready = await data();
    assert.equal(ready.ready, true);
    assert.equal((await save({ revision: ready.monthRevision })).body.data.monthStatus, 'confirmed');
    financeStore.updateIncome(income.id, 1, { cash_amount: 70 });
    const changed = await data();
    assert.equal(changed.days[0].status, 'changed');
    assert.equal(changed.monthStatus, 'changed');
    assert.equal((await save({ date: first.days[0].date, revision: first.days[0].revision,
      status: 'confirmed', drawer: 35000, take: 10000 })).status, 409);
    financeStore.db.prepare('DELETE FROM income WHERE store_id=1 AND txn_date=?').run(month + '-01');
  });

  it('keeps the reporting period separate from current bills and exports the same overview', async () => {
    const thisPeriod = 'from=2025-03-01&to=2025-03-05';
    const current = financeStore.createIncome(1, { txn_date: '2025-03-01', cash_amount: 70, card_amount: 30, public_revenue: 87 });
    const earlier = financeStore.createIncome(1, { txn_date: '2025-02-05', cash_amount: 60 });
    const expense = financeStore.createExpense(1, { invoice_date: '2025-02-01', due_date: '2025-02-10',
      net_amount: 50, vat_rate: 0, pay_status: 'unpaid' });
    const response = await reqJson('/api/finance/summary?' + thisPeriod);
    assert.equal(response.status, 200);
    const { kpis, overview } = response.body.data;
    assert.equal(kpis.totalIncome, 100);
    assert.equal(kpis.publicRevenue, 87);
    assert.equal(kpis.totalExpense, 0);
    assert.equal(overview.comparison.from, '2025-02-01');
    assert.equal(overview.comparison.to, '2025-02-05');
    assert.equal(overview.comparison.income, 60);
    assert.equal(overview.comparison.expense, 50);
    assert.ok(overview.awaitingPayment.some((row: { id: number; group: string }) => row.id === expense.id && row.group === 'overdue'));
    assert.equal(overview.closeActions.find((row: { date: string }) => row.date === '2025-03-01').status, 'pending');

    const drilldown = await reqJson('/api/finance/summary/detail?kind=income&' + thisPeriod);
    assert.equal(drilldown.status, 200);
    assert.deepEqual(drilldown.body.data.rows.map((row: { id: number }) => row.id), [current.id]);
    assert.equal((await reqJson('/api/finance/summary/detail?kind=income&storeScope=all&' + thisPeriod, {}, staffToken)).status, 403);
    const exported = await fetch(`${baseUrl}/api/finance/export?${thisPeriod}`, {
      headers: { Authorization: `Bearer ${directorToken}` },
    });
    const workbook = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });
    assert.ok(workbook.SheetNames.includes('分店对比'));
    assert.ok(workbook.SheetNames.includes('当前待付款'));
    assert.ok(workbook.SheetNames.includes('日结明细'));
    const output = XLSX.utils.sheet_to_json<{ 指标: string; 数值: number }>(workbook.Sheets['收支总结']);
    assert.equal(output.find(row => row.指标 === '登记收入（现金＋刷卡） (EUR)')?.数值, 100);
    assert.equal(output.find(row => row.指标 === '当前待付款（含以前期间） (EUR)')?.数值, overview.payableTotal);
    financeStore.deleteIncome(current.id, 1);
    financeStore.deleteIncome(earlier.id, 1);
    financeStore.deleteExpense(expense.id, 1);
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

  it('protects employee history and keeps payroll, leave and attendance in their recorded store after a transfer', async () => {
    const otherStore = metaStore.createStore({ storeCode: 'HR03', storeName: 'Transfer destination' });
    const employee = financeStore.createEmployee(1, { name: 'Employee transfer fixture' });
    const payroll = financeStore.createPayroll(1, {
      employee_id: employee.id, month: '2025-02', net_wage: 1250, create_expense: true,
    });
    const legacyLeave = financeStore.createLeave(1, {
      employee_id: employee.id, leave_date: '2025-02-01', leave_type: '年假',
    });
    const registration = saveLeaveRegister(financeStore.db, 1, 1, {
      employee_id: employee.id, kind: 'sick', start_date: '2025-02-02', end_date: '2025-02-02',
    });
    const checkin = editAttendanceDay(financeStore.db, 1, 1, employee.id, '2025-02-03', getTodayBratislava(), {
      kind: 'present', start_time: '08:30', end_time: '17:00',
    }, true) as Record<string, unknown>;

    const financeEmployee = `/api/finance/employees/${employee.id}`;
    const adminEmployee = `/api/employees/${employee.id}`;
    assert.equal((await reqJson(financeEmployee, { method: 'DELETE' })).status, 403);
    assert.equal((await reqJson(adminEmployee, { method: 'DELETE' }, adminToken)).status, 409);
    assert.equal((await reqJson(financeEmployee + '/status', {
      method: 'PATCH', body: JSON.stringify({ active: false }),
    })).status, 200);
    assert.equal(financeStore.getEmployeeById(employee.id, 1)?.is_active, 0);

    const moved = await reqJson(adminEmployee, {
      method: 'PATCH', body: JSON.stringify({ store_id: otherStore.id }),
    }, adminToken);
    assert.equal(moved.status, 200);
    assert.equal((await reqJson(adminEmployee + '/transfers')).status, 403);
    const transfers = await reqJson(adminEmployee + '/transfers', {}, adminToken);
    assert.equal(transfers.status, 200);
    assert.deepEqual(transfers.body.data.rows.map((row: { from_store_id: number; to_store_id: number; actor_id: number }) =>
      [row.from_store_id, row.to_store_id, row.actor_id]), [[1, otherStore.id, 1]]);

    assert.equal(financeStore.listPayroll({storeIds:[1], month:'2025-02'}).find(row => row.id === payroll.id)?.store_id, 1);
    assert.ok(!financeStore.listPayroll({storeIds:[otherStore.id]}).some(row => row.id === payroll.id));
    assert.equal(financeStore.deletePayroll(payroll.id, otherStore.id), false);
    assert.ok(financeStore.listLeave({storeIds:[1]}).some(row => row.id === legacyLeave.id));
    assert.ok(!financeStore.listLeave({storeIds:[otherStore.id]}).some(row => row.id === legacyLeave.id));
    assert.equal(financeStore.deleteLeave(legacyLeave.id, otherStore.id), false);
    assert.deepEqual(listLeaveRegister(financeStore.db, 1, '2025-02').filter(row => row.employee_id === employee.id)
      .map(row => [row.id, Boolean(row.legacy)]), [[registration.id, false], [legacyLeave.id, true]]);
    assert.ok(!listLeaveRegister(financeStore.db, otherStore.id, '2025-02').some(row => row.employee_id === employee.id));
    const updated = editAttendanceDay(financeStore.db, 1, 1, employee.id, '2025-02-03', getTodayBratislava(), {
      kind: 'present', start_time: '09:00', end_time: '17:30',
      revision: `${checkin.checked_in_at}:${checkin.revision}`,
    }) as Record<string, unknown>;
    assert.equal(updated.store_id, 1);
    assert.equal(updated.start_time, '09:00');
    assert.equal((await reqJson(adminEmployee, { method: 'DELETE' }, adminToken)).status, 409);

    const signInOnly = financeStore.createEmployee(1, { name: 'Check-in-only fixture' });
    financeStore.db.prepare(`INSERT INTO attendance_checkins (store_id,employee_id,employee_name,business_date,
      checked_in_at,actor_id,start_time,end_time) VALUES (1,?,?, '2025-02-04', '2025-02-04T15:00:00Z',1,'08:30','17:00')`)
      .run(signInOnly.id, signInOnly.name);
    assert.equal((await reqJson(`/api/employees/${signInOnly.id}`, { method: 'DELETE' }, adminToken)).status, 409);
  });
});
