import { checkInEmployee, listCheckInOptions, requireAttendanceEmployee } from './attendance';
import type { DatabaseSync } from 'node:sqlite';
import * as XLSX from 'xlsx';
import { AppError, conflictError, notFoundError, validationError } from '../../core/http/envelope';
import {
  attendanceConflictsWithLeave, attendancePeriodsOverlap, fullDayCoveredByLeave, halfLeaveTimes, hasAttendanceConflict,
  type AttendancePeriod, type LeaveHalf, type LeavePeriod,
} from './attendanceTime';

export const leaveKinds = ['vacation', 'personal', 'unpaid', 'sick', 'other'] as const;
type Kind = typeof leaveKinds[number];
type Status = 'draft' | 'confirmed' | 'void';

export interface LeaveEntry {
  id: number;
  employee_id: number;
  employee_name: string;
  kind: Kind;
  start_date: string;
  end_date: string | null;
  expected_end: string | null;
  start_time: string | null;
  end_time: string | null;
  half_day?: LeaveHalf | null;
  verified: number;
  status: Status;
  version: number;
  legacy?: boolean;
}

export const leaveLabels = {
  zh: { vacation: '年假', personal: '事假', unpaid: '无薪假', sick: '病假', other: '其他' },
  sk: { vacation: 'Dovolenka', personal: 'Osobné voľno', unpaid: 'Neplatené voľno', sick: 'PN', other: 'Iné' },
};

export function leaveMonth(value: unknown) {
  if (typeof value !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(value)) throw validationError('请选择有效月份');
  const [year, month] = value.split('-').map(Number);
  return { from: value + '-01', to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}

function date(value: unknown, optional = false): string | null {
  if (optional && (value == null || value === '')) return null;
  if (typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)) {
    const d = new Date(value + 'T00:00:00Z');
    if (Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value) return value;
  }
  throw validationError('请填写有效日期');
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const fields = 'id, employee_id, employee_name, kind, start_date, end_date, expected_end, start_time, end_time, half_day, verified, status, version';

export function initLeaveRegister(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_register (
      id INTEGER PRIMARY KEY, store_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
      employee_name TEXT NOT NULL, kind TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT,
      expected_end TEXT, start_time TEXT, end_time TEXT, half_day TEXT CHECK(half_day IN ('am','pm')), verified INTEGER NOT NULL,
      status TEXT NOT NULL, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attendance_edit_audit (
      id INTEGER PRIMARY KEY, store_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
      business_date TEXT NOT NULL, actor_id INTEGER NOT NULL, changed_at TEXT NOT NULL,
      previous TEXT NOT NULL, current TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_leave_register_store ON leave_register(store_id,start_date,employee_id);
    CREATE TABLE IF NOT EXISTS leave_register_audit (
      id INTEGER PRIMARY KEY, leave_id INTEGER NOT NULL REFERENCES leave_register(id),
      actor_id INTEGER NOT NULL, changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      previous TEXT, current TEXT NOT NULL
    );
  `);
  if (!db.prepare('PRAGMA table_info(leave_register)').all().some(column => column.name === 'half_day')) {
    db.exec("ALTER TABLE leave_register ADD COLUMN half_day TEXT CHECK(half_day IN ('am','pm'))");
  }
}

export function listLeaveRegister(db: DatabaseSync, store: number, month: string): LeaveEntry[] {
  const { from, to } = leaveMonth(month);
  return listLeaveEntries(db, store, from, to);
}

function listLeaveEntries(db: DatabaseSync, store: number, from: string, to: string, employeeId?: number): LeaveEntry[] {
  const employeeFilter = employeeId === undefined ? [] : [employeeId];
  const rows = db.prepare(`SELECT ${fields} FROM leave_register WHERE store_id=? AND start_date<=?
    AND (end_date IS NULL OR end_date>=?)${employeeFilter.length ? ' AND employee_id=?' : ''}`)
    .all(store, to, from, ...employeeFilter) as unknown as LeaveEntry[];
  const legacy = db.prepare(`SELECT l.id,l.employee_id,e.name AS employee_name,l.leave_date,l.all_day,l.start_time,l.end_time,l.leave_type
    FROM leave l JOIN employees e ON e.id=l.employee_id WHERE l.store_id=? AND l.leave_date BETWEEN ? AND ?
    ${employeeFilter.length ? 'AND l.employee_id=?' : ''}`).all(store, from, to, ...employeeFilter);
  for (const row of legacy) {
    const type = String(row.leave_type).toLowerCase();
    const kind = /病|^pn$|chorob/.test(type) ? 'sick' : /年假|dovolen/.test(type) ? 'vacation'
      : /无薪|neplaten/.test(type) ? 'unpaid' : /事假|osobn/.test(type) ? 'personal' : 'other';
    rows.push({ id: Number(row.id), employee_id: Number(row.employee_id), employee_name: String(row.employee_name),
      kind, start_date: String(row.leave_date), end_date: String(row.leave_date), expected_end: null,
      start_time: !row.all_day && typeof row.start_time === 'string' && clock.test(row.start_time) ? row.start_time : null,
      end_time: !row.all_day && typeof row.end_time === 'string' && clock.test(row.end_time) ? row.end_time : null,
      verified: 0, status: 'confirmed', version: 0, legacy: true });
  }
  return rows.sort((a,b) => b.start_date.localeCompare(a.start_date) || b.id-a.id);
}

const adjacentDay = (day: string, offset: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);

function activeOn(row: LeaveEntry, day: string, today: string): boolean {
  const end = row.end_date ?? (row.start_date > today ? row.start_date : today);
  return row.status !== 'void' && day >= row.start_date && day <= end;
}

function leaveHalf(value: unknown): LeaveHalf | null {
  if (value == null || value === '') return null;
  if (value !== 'am' && value !== 'pm') throw validationError('请选择上午或下午');
  return value;
}

function leaveOccupiesDay(row: LeaveEntry, day: string): boolean {
  return row.status !== 'void' && day >= row.start_date && (!row.end_date || day <= row.end_date);
}

const leaveWorkConflict = '上班时间与请假冲突，半天请假当天最多计 4 小时工时';

export function listAttendanceOptions(db: DatabaseSync, store: number, actor: number, day: string, today: string) {
  const employees = listCheckInOptions(db, store, actor, day);
  if (!employees.length) return [];
  const absences = new Map<number, ({ kind: Kind; status: Status; allDay: boolean } & Partial<LeavePeriod>)[]>();
  for (const row of listLeaveEntries(db, store, day, day)) {
    if (!activeOn(row, day, today)) continue;
    const entries = absences.get(row.employee_id) ?? [];
    const allDay = !row.start_time || !row.end_time;
    entries.push({ kind: row.kind, status: row.status, allDay, ...(allDay ? {} : {
      start_time: row.start_time, end_time: row.end_time, half_day: row.half_day,
    }) });
    absences.set(row.employee_id, entries);
  }
  return employees.map(employee => ({ ...employee, absences: absences.get(Number(employee.id)) ?? [] }));
}

type OccupiedDay = 'present' | 'sick' | 'vacation' | 'other';

export function listAttendanceAvailability(
  db: DatabaseSync, store: number, actor: number, employeeId: number, month: unknown, halfDay?: unknown,
) {
  requireAttendanceEmployee(db, store, actor, employeeId);
  const { from, to } = leaveMonth(month);
  const occupied: Record<string, OccupiedDay> = {};
  const half = leaveHalf(halfDay);
  const checkins = db.prepare(`SELECT business_date,start_time,end_time FROM attendance_checkins
    WHERE store_id=? AND employee_id=? AND business_date BETWEEN ? AND ?`)
    .all(store, employeeId, from, to) as unknown as (AttendancePeriod & { business_date: string })[];
  const workByDay = new Map(checkins.map(checkin => [checkin.business_date, checkin]));
  const requested: LeavePeriod = half ? { ...halfLeaveTimes[half], half_day: half } : { start_time: null, end_time: null };
  const absences = listLeaveEntries(db, store, from, to, employeeId);
  for (let day = from; day <= to; day = adjacentDay(day, 1)) {
    const dayLeaves = absences.filter(entry => leaveOccupiesDay(entry, day));
    const work = workByDay.get(day);
    if (work && attendanceConflictsWithLeave(work, [...dayLeaves, requested])) {
      occupied[day] = 'present';
      continue;
    }
    const row = dayLeaves.find(entry => attendancePeriodsOverlap(entry, requested));
    if (row) occupied[day] = row.kind === 'sick' || row.kind === 'vacation' ? row.kind : 'other';
  }
  return { occupied };
}

export function leaveAudit(db: DatabaseSync, store: number, id: number) {
  return db.prepare(`SELECT a.actor_id,a.changed_at,a.previous,a.current FROM leave_register_audit a
    JOIN leave_register r ON r.id=a.leave_id WHERE r.store_id=? AND r.id=? ORDER BY a.id DESC`).all(store,id);
}

function inLeaveTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function writeLeaveRegister(db: DatabaseSync, store: number, actor: number, body: Record<string, unknown>, id?: number) {
  const read = db.prepare(`SELECT ${fields} FROM leave_register WHERE store_id=? AND id=?`);
  const before = id === undefined ? undefined : read.get(store,id) as unknown as LeaveEntry | undefined;
  if (id !== undefined && !before) throw notFoundError('请假记录不存在或不属于当前门店');
  if (before && (before.version !== body.version || before.status === 'void')) throw conflictError('记录已更新，请刷新');
  const action = body.action ?? 'save';
  if ((action !== 'save' && action !== 'confirm' && action !== 'void') || (!before && action !== 'save')) {
    throw validationError('无效操作');
  }
  if (before && action !== 'save') {
    const status = action === 'confirm' ? 'confirmed' : 'void';
    db.prepare('UPDATE leave_register SET status=?,version=version+1 WHERE id=? AND store_id=?').run(status,before.id,store);
  } else {
    const employeeId = Number(body.employee_id);
    const employee = employeeId === before?.employee_id ? { name: before.employee_name } : Number.isSafeInteger(employeeId)
      ? db.prepare('SELECT name FROM employees WHERE id=? AND store_id=?').get(employeeId,store) : undefined;
    if (!employee) throw validationError('员工不属于当前门店');
    const kind = body.kind as Kind;
    if (kind !== 'vacation' && kind !== 'sick' && kind !== before?.kind) {
      throw validationError('请选择年假或病假');
    }
    const start = date(body.start_date)!;
    const half = leaveHalf(body.half_day);
    const enteredEnd = date(body.end_date, kind === 'sick' || Boolean(half));
    const end = half ? enteredEnd ?? start : enteredEnd;
    const expected = kind === 'sick' && !half ? date(body.expected_end,true) : null;
    if ((end && end < start) || (expected && expected < start)) throw validationError('结束日期不能早于开始日期');
    if (half && ((kind !== 'vacation' && kind !== 'sick') || end !== start)) {
      throw validationError('半天请假必须在同一天');
    }
    const from = half ? halfLeaveTimes[half].start_time : body.start_time == null ? null : String(body.start_time);
    const to = half ? halfLeaveTimes[half].end_time : body.end_time == null ? null : String(body.end_time);
    if (!half && (from !== null || to !== null) &&
      (!from || !to || !clock.test(from) || !clock.test(to) || from >= to || start !== end || kind === 'sick')) {
      throw validationError('按小时请假必须同一天且起止时间有效');
    }
    const last = end ?? '2099-12-31';
    const requested = { start_time: from, end_time: to, half_day: half };
    const other = listLeaveEntries(db, store, start, last, employeeId)
      .filter(row => row.status !== 'void' && (row.legacy || row.id !== id));
    if (!from && !to) {
      const checkin = db.prepare(`SELECT business_date FROM attendance_checkins WHERE store_id=? AND employee_id=?
        AND business_date BETWEEN ? AND ? ORDER BY business_date LIMIT 1`).get(store, employeeId, start, last);
      if (checkin) throw conflictError(`${checkin.business_date}：当天已有签到记录`);
    } else {
      const checkin = dayCheckin(db, store, employeeId, start);
      if (checkin && attendanceConflictsWithLeave(checkin, [...other, requested])) throw conflictError(leaveWorkConflict);
    }
    if (other.some(row => attendancePeriodsOverlap(requested, row))) throw conflictError('同一员工已有重叠的请假记录');
    const values = [employeeId,String(employee.name),kind,start,end,expected,from,to,half,kind === 'sick' && body.verified === true ? 1 : 0] as const;
    if (before) db.prepare(`UPDATE leave_register SET employee_id=?,employee_name=?,kind=?,start_date=?,
      end_date=?,expected_end=?,start_time=?,end_time=?,half_day=?,verified=?,status='draft',version=version+1 WHERE id=? AND store_id=?`)
      .run(...values,before.id,store);
    else id = Number(db.prepare(`INSERT INTO leave_register (employee_id,employee_name,kind,start_date,end_date,expected_end,
      start_time,end_time,half_day,verified,store_id,status,version) VALUES (?,?,?,?,?,?,?,?,?,?,?,'draft',1)`).run(...values,store).lastInsertRowid);
  }
  const result = read.get(store,id!) as unknown as LeaveEntry;
  db.prepare('INSERT INTO leave_register_audit (leave_id,actor_id,previous,current) VALUES (?,?,?,?)')
    .run(result.id,actor,before ? JSON.stringify(before) : null,JSON.stringify(result));
  return result;
}

export function saveLeaveRegister(db: DatabaseSync, store: number, actor: number, body: Record<string, unknown>, id?: number) {
  return inLeaveTransaction(db, () => writeLeaveRegister(db, store, actor, body, id));
}

export function recordAttendanceCheckIn(
  db: DatabaseSync, store: number, actor: number, employeeId: number, day: string, timestamp: string,
  startTime: unknown, endTime: unknown,
) {
  return inLeaveTransaction(db, () => {
    requireAttendanceEmployee(db, store, actor, employeeId);
    const absences = listLeaveEntries(db, store, day, day, employeeId).filter(row => activeOn(row, day, day));
    if (fullDayCoveredByLeave(absences)) {
      throw conflictError('当天已有全天请假记录，无法签到');
    }
    if (typeof startTime === 'string' && typeof endTime === 'string' && clock.test(startTime) && clock.test(endTime) &&
      startTime < endTime && attendanceConflictsWithLeave({ start_time: startTime, end_time: endTime }, absences)) {
      throw conflictError(leaveWorkConflict);
    }
    checkInEmployee(db, store, actor, employeeId, day, timestamp, startTime, endTime);
  });
}

export function requestAttendanceLeave(
  db: DatabaseSync, store: number, actor: number, employeeId: number, kind: unknown, values: unknown, halfDay?: unknown
) {
  if (kind !== 'vacation' && kind !== 'sick') throw validationError('请选择年假或病假');
  if (!Array.isArray(values) || !values.length || values.length > 366) throw validationError('请选择有效的请假日期');
  const days = [...new Set(values.map(value => date(value)!))].sort();
  const half = leaveHalf(halfDay);
  return inLeaveTransaction(db, () => {
    requireAttendanceEmployee(db, store, actor, employeeId);
    return days.map(day => {
      try {
        return writeLeaveRegister(db, store, actor, {
          employee_id: employeeId, kind, start_date: day, end_date: day, half_day: half,
        });
      } catch (error) {
        if (error instanceof AppError && error.httpStatus === 409 && !error.message.startsWith(day + '：')) {
          throw conflictError(`${day}：${error.message}`);
        }
        throw error;
      }
    });
  });
}

function removeLeaveDay(db: DatabaseSync, store: number, employeeId: number, target: string, leave: LeaveEntry) {
  if (leave.legacy) {
    db.prepare('DELETE FROM leave WHERE id=? AND store_id=? AND employee_id=? AND leave_date=?')
      .run(leave.id, store, employeeId, target);
    return;
  }
  const hasLeft = leave.start_date < target;
  const hasRight = leave.end_date === null || leave.end_date > target;
  const leftEnd = adjacentDay(target, -1);
  const rightStart = adjacentDay(target, 1);
  if (hasLeft && hasRight) {
    db.prepare(`INSERT INTO leave_register
      (store_id,employee_id,employee_name,kind,start_date,end_date,expected_end,start_time,end_time,half_day,verified,status,version)
      SELECT store_id,employee_id,employee_name,kind,?,end_date,expected_end,start_time,end_time,half_day,verified,status,1
      FROM leave_register WHERE store_id=? AND id=?`).run(rightStart, store, leave.id);
  }
  db.prepare(`UPDATE leave_register SET start_date=?,end_date=?,status=?,version=version+1 WHERE store_id=? AND id=?`)
    .run(!hasLeft && hasRight ? rightStart : leave.start_date, hasLeft ? leftEnd : leave.end_date,
      hasLeft || hasRight ? leave.status : 'void', store, leave.id);
}

function dayCheckin(db: DatabaseSync, store: number, employeeId: number, day: string) {
  return db.prepare('SELECT * FROM attendance_checkins WHERE store_id=? AND employee_id=? AND business_date=?')
    .get(store, employeeId, day) as (AttendancePeriod & { employee_name: string; checked_in_at: string; revision: number }) | undefined;
}

function leaveRevision(leave: LeaveEntry) {
  return [leave.legacy ? 'legacy' : 'leave', leave.id, leave.version].join(':');
}

function checkinRevision(checkin: NonNullable<ReturnType<typeof dayCheckin>>) {
  return [checkin.checked_in_at, checkin.revision].join(':');
}

export function resolveAttendanceConflict(
  db: DatabaseSync, store: number, actor: number, employeeId: number, day: string, today: string,
  body: Record<string, unknown>,
) {
  const target = date(day)!;
  return inLeaveTransaction(db, () => {
    const key = [store, employeeId, target] as const;
    const checkin = dayCheckin(db, ...key);
    const leaves = listLeaveEntries(db, store, target, target, employeeId).filter(row => activeOn(row, target, today));
    const before = [
      ...(checkin ? [{ revision: checkinRevision(checkin), data: checkin }] : []),
      ...leaves.map(leave => ({ revision: leaveRevision(leave), data: leave.legacy
        ? db.prepare('SELECT * FROM leave WHERE id=? AND store_id=? AND employee_id=? AND leave_date=?')
          .get(leave.id, store, employeeId, target)
        : leave })),
    ];
    const revisions = before.map(entry => entry.revision).sort();
    const kept = before.find(entry => entry.revision === body.keepRevision);
    if (!hasAttendanceConflict(checkin, leaves) || body.revision !== revisions.join('|')) {
      throw conflictError('考勤记录已更新，请刷新');
    }
    if (!kept) throw validationError('请选择要保留的考勤记录');
    const selectedLeave = leaves.find(leave => leaveRevision(leave) === kept.revision);
    const retainedLeaves = selectedLeave ? [selectedLeave] : [];
    const retainedCheckin = checkin && !attendanceConflictsWithLeave(checkin, retainedLeaves) ? checkin : undefined;
    for (const leave of leaves) {
      if (leave !== selectedLeave && !hasAttendanceConflict(retainedCheckin, [...retainedLeaves, leave])) {
        retainedLeaves.push(leave);
      }
    }
    if (checkin && !retainedCheckin) {
      db.prepare('DELETE FROM attendance_checkins WHERE store_id=? AND employee_id=? AND business_date=?').run(...key);
    }
    for (const leave of leaves) {
      if (!retainedLeaves.includes(leave)) removeLeaveDay(db, store, employeeId, target, leave);
    }
    db.prepare(`INSERT INTO attendance_edit_audit (store_id,employee_id,business_date,actor_id,changed_at,previous,current)
      VALUES (?,?,?,?,?,?,?)`).run(...key, actor, new Date().toISOString(), JSON.stringify(before), JSON.stringify(kept.data));
    return kept.data;
  });
}

export function editAttendanceDay(
  db: DatabaseSync, store: number, actor: number, employeeId: number, day: string, today: string,
  body: Record<string, unknown>, backfill = false,
) {
  const target = date(day)!;
  const { kind, start_time, end_time } = body;
  if (kind !== 'present' && kind !== 'vacation' && kind !== 'sick') throw validationError('无效的考勤状态');
  if (backfill && (target > today || kind !== 'present')) throw validationError('补签只能登记今天或过去的到岗时间');
  if (kind === 'present' && (target > today || typeof start_time !== 'string' || typeof end_time !== 'string' ||
      !clock.test(start_time) || !clock.test(end_time) || start_time >= end_time)) {
    throw validationError('到岗日期不能晚于今天，下班时间必须晚于同一天的上班时间');
  }

  return inLeaveTransaction(db, () => {
    const key = [store, employeeId, target] as const;
    const findCheckin = db.prepare('SELECT * FROM attendance_checkins WHERE store_id=? AND employee_id=? AND business_date=?');
    const checkin = dayCheckin(db, ...key);
    const leaves = listLeaveEntries(db, store, target, target, employeeId).filter(row => activeOn(row, target, today));
    const employee = db.prepare('SELECT name FROM employees WHERE id=? AND store_id=?').get(employeeId, store);
    const employeeName = employee?.name ?? checkin?.employee_name ?? leaves[0]?.employee_name;
    if (!employeeName) throw notFoundError('员工不属于当前门店');
    const count = Number(Boolean(checkin)) + leaves.length;
    if (hasAttendanceConflict(checkin, leaves)) throw conflictError('当天有多条考勤记录，请先处理重叠记录');
    if (backfill && (checkin || fullDayCoveredByLeave(leaves))) throw conflictError('该日期已有考勤，请刷新');
    if (!backfill && count === 0) throw notFoundError('此日期没有现有考勤记录');
    const workOnly = Boolean(checkin && leaves.length);
    if (!backfill && !checkin && leaves.some(row => row.half_day)) throw conflictError('请在请假审批中修改半天请假');
    if (workOnly && kind !== 'present') throw conflictError('这天同时有上班和请假，只能修改上班时间');
    const leave = leaves[0];
    const revision = [...(checkin ? [checkinRevision(checkin)] : []), ...leaves.map(leaveRevision)].sort().join('|');
    if ((!backfill || leaves.length) && body.revision !== revision) throw conflictError('考勤记录已更新，请刷新');
    if ((backfill || workOnly) && attendanceConflictsWithLeave(
      { start_time: String(start_time), end_time: String(end_time) }, leaves,
    )) throw conflictError(leaveWorkConflict);
    if (!checkin && leave?.kind === kind) return leave;
    if (checkin && kind === 'present' && checkin.start_time === start_time && checkin.end_time === end_time) return checkin;
    const now = new Date().toISOString();
    const before = checkin ?? (leave?.legacy
      ? db.prepare('SELECT * FROM leave WHERE id=? AND store_id=? AND employee_id=? AND leave_date=?')
        .get(leave.id, store, employeeId, target)
      : leave);

    if (checkin && kind === 'present') {
      db.prepare(`UPDATE attendance_checkins SET start_time=?,end_time=?,revision=revision+1
        WHERE store_id=? AND employee_id=? AND business_date=?`)
        .run(String(start_time), String(end_time), ...key);
    } else if (checkin) {
      db.prepare('DELETE FROM attendance_checkins WHERE store_id=? AND employee_id=? AND business_date=?').run(...key);
    } else if (leave && !backfill) {
      removeLeaveDay(db, store, employeeId, target, leave);
    }

    let current: unknown;
    if (kind === 'present') {
      if (!checkin) {
        db.prepare(`INSERT INTO attendance_checkins
          (store_id,employee_id,business_date,employee_name,checked_in_at,actor_id,start_time,end_time)
          VALUES (?,?,?,?,?,?,?,?)`).run(...key, String(employeeName), now, actor, String(start_time), String(end_time));
      }
      current = findCheckin.get(...key);
    } else {
      const inserted = db.prepare(`INSERT INTO leave_register
        (store_id,employee_id,employee_name,kind,start_date,end_date,verified,status,version)
        VALUES (?,?,?,?,?,?,0,'confirmed',1)`).run(store, employeeId, String(employeeName), kind, target, target);
      current = db.prepare(`SELECT ${fields} FROM leave_register WHERE id=?`).get(inserted.lastInsertRowid);
    }
    db.prepare(`INSERT INTO attendance_edit_audit (store_id,employee_id,business_date,actor_id,changed_at,previous,current)
      VALUES (?,?,?,?,?,?,?)`).run(...key, actor, now, JSON.stringify(before ?? null), JSON.stringify(current));
    return current;
  });
}

export function exportLeaveRegister(rows: LeaveEntry[], month: string, store: string, lang: 'zh'|'sk', today: string) {
  const {from,to} = leaveMonth(month);
  const tr = (zh:string,sk:string) => lang === 'zh' ? zh : sk;
  const display = (d: string) => d.slice(8,10)+'.'+d.slice(5,7)+'.'+d.slice(0,4);
  const headers = [tr('门店','Predajňa'),tr('员工','Zamestnanec')];
  const summary = new Map<number, {name:string; values:number[]; open:number}>();
  const detail: (string|number)[][] = [[...headers,tr('记录编号','ID záznamu'),tr('类型','Typ'),
    tr('本月起始日','Začiatok v mesiaci'),tr('本月结束日','Koniec v mesiaci'),tr('开始时间','Čas od'),
    tr('结束时间','Čas do'),tr('请假天数','Dni neprítomnosti'),tr('按小时登记','Hodiny pri hodinovom zázname'),tr('状态','Stav')]];
  for (const row of rows.filter(r=>r.status==='confirmed')) {
    const start = row.start_date < from ? from : row.start_date;
    const last = row.end_date ?? today;
    const end = last < to ? last : to;
    if (end < start) continue;
    const open = row.kind==='sick' && (!row.end_date || row.end_date > to);
    const timed = row.start_time !== null || row.end_time !== null;
    const days = row.half_day ? 0.5 : timed ? 0 : (Date.parse(end)-Date.parse(start))/86400000+1;
    const hourMinutes = !row.half_day && row.start_time && row.end_time && clock.test(row.start_time) && clock.test(row.end_time)
      ? Math.max(0,minutes(row.end_time)-minutes(row.start_time)) : 0;
    const item = summary.get(row.employee_id) ?? {name:row.employee_name,values:leaveKinds.flatMap(()=>[0,0]),open:0};
    const i = leaveKinds.indexOf(row.kind)*2;
    item.values[i] += days; item.values[i+1] += hourMinutes;
    if (open) item.open++;
    summary.set(row.employee_id,item);
    detail.push([store,row.employee_name,(row.legacy?'L-':'')+row.id,leaveLabels[lang][row.kind],display(start),display(end),
      row.start_time??'',row.end_time??'',days,Number((hourMinutes/60).toFixed(2)),
      open ? (to > today ? tr('仍在进行中','Stále prebieha') : tr('月末尚未结束','Otvorené ku koncu mesiaca')) : tr('已确认','Potvrdené')]);
  }
  const totals: (string|number)[][] = [[...headers,tr('月份','Mesiac'), ...leaveKinds.flatMap(k=>[
    leaveLabels[lang][k]+' '+tr('天','dni'),leaveLabels[lang][k]+' '+tr('小时','hod.')
  ]),tr('未结束病假','Otvorené PN')]];
  for (const item of summary.values()) totals.push([store,item.name,month,...item.values.map((n,i)=>i%2 ? Number((n/60).toFixed(2)) : n),item.open]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(totals),tr('月度汇总','Mesačný súhrn'));
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(detail),tr('请假明细','Podrobnosti'));
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'}) as Buffer;
}
