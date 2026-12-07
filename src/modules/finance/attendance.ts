import type { DatabaseSync } from 'node:sqlite';
import { conflictError, forbiddenError, validationError } from '../../core/http/envelope';

export function initAttendance(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_employee_grants (
      account_id INTEGER NOT NULL,
      store_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      PRIMARY KEY (account_id, store_id, employee_id)
    );
    CREATE TABLE IF NOT EXISTS attendance_checkins (
      store_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      employee_name TEXT NOT NULL,
      business_date TEXT NOT NULL,
      checked_in_at TEXT NOT NULL,
      actor_id INTEGER NOT NULL,
      start_time TEXT,
      end_time TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (store_id, employee_id, business_date)
    );
  `);
  const columns = db.prepare('PRAGMA table_info(attendance_checkins)').all();
  if (!columns.some(column => column.name === 'start_time')) {
    db.exec('ALTER TABLE attendance_checkins ADD COLUMN start_time TEXT');
  }
  if (!columns.some(column => column.name === 'revision')) {
    db.exec('ALTER TABLE attendance_checkins ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  }
  if (!columns.some(column => column.name === 'end_time')) {
    db.exec('ALTER TABLE attendance_checkins ADD COLUMN end_time TEXT');
  }
}

export function attendanceDate(value: unknown, today: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw validationError('请选择有效的考勤日期');
  }
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value > today) {
    throw validationError('请选择有效且不晚于今天的考勤日期');
  }
  return value;
}

export function listAssignedEmployees(db: DatabaseSync, accountId: number) {
  return db.prepare(`
    SELECT g.employee_id FROM attendance_employee_grants g
    JOIN employees e ON e.id = g.employee_id AND e.store_id = g.store_id
    WHERE g.account_id = ?
  `).all(accountId).map(row => Number(row.employee_id));
}

export function replaceAssignedEmployees(
  db: DatabaseSync, accountId: number, employees: { id: number; store_id: number }[]
) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM attendance_employee_grants WHERE account_id = ?').run(accountId);
    const insert = db.prepare('INSERT INTO attendance_employee_grants VALUES (?, ?, ?)');
    for (const employee of employees) insert.run(accountId, employee.store_id, employee.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function listCheckInOptions(db: DatabaseSync, storeId: number, accountId: number, date: string) {
  return db.prepare(`
    SELECT e.id, e.name, c.checked_in_at, c.start_time, c.end_time
    FROM attendance_employee_grants g
    JOIN employees e ON e.id = g.employee_id AND e.store_id = g.store_id
    LEFT JOIN attendance_checkins c ON c.store_id = e.store_id AND c.employee_id = e.id AND c.business_date = ?
    WHERE e.is_active = 1 AND g.store_id = ? AND g.account_id = ?
    ORDER BY e.name, e.id
  `).all(date, storeId, accountId);
}

export function requireAttendanceEmployee(db: DatabaseSync, storeId: number, accountId: number, employeeId: number) {
  const grant = db.prepare(`
    SELECT e.name FROM attendance_employee_grants g
    JOIN employees e ON e.id = g.employee_id AND e.store_id = g.store_id
    WHERE e.is_active = 1 AND g.store_id = ? AND g.account_id = ? AND g.employee_id = ?
  `).get(storeId, accountId, employeeId);
  if (!grant) throw forbiddenError('此员工未授权给该账户操作考勤');
  return String(grant.name);
}

export function checkInEmployee(
  db: DatabaseSync, storeId: number, accountId: number, employeeId: number,
  date: string, timestamp: string, startTime: unknown, endTime: unknown
) {
  const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (typeof startTime !== 'string' || typeof endTime !== 'string' ||
      !clock.test(startTime) || !clock.test(endTime) || startTime >= endTime) {
    throw validationError('下班时间必须晚于同一天的上班时间');
  }
  const name = requireAttendanceEmployee(db, storeId, accountId, employeeId);
  const result = db.prepare(`
    INSERT INTO attendance_checkins
      (store_id, employee_id, employee_name, business_date, checked_in_at, actor_id, start_time, end_time)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (store_id, employee_id, business_date) DO NOTHING
  `).run(storeId, employeeId, name, date, timestamp, accountId, startTime, endTime);
  if (!result.changes) throw conflictError('该员工在所选日期已有考勤记录');
}
