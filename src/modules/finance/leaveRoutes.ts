import { Router, type Request, type RequestHandler } from 'express';
import type { StoreSessionInfo, UserSessionInfo } from '../../core/db/metaStore';
import { asyncHandler, sendSuccess, validationError } from '../../core/http/envelope';
import {
  editAttendanceDay, resolveAttendanceConflict, exportLeaveRegister, initLeaveRegister, leaveAudit, leaveMonth, listAttendanceAvailability,
  listAttendanceOptions, listLeaveRegister, recordAttendanceCheckIn, requestAttendanceLeave, saveLeaveRegister,
} from './leaveRegister';
import { getTodayBratislava, parsePositiveId } from './routes';
import { attendanceDate } from './attendance';
import type { FinanceStore } from './store';

export function createLeaveRegisterRouter(
  financeStore: FinanceStore, requireLeave: RequestHandler, requireAttendance: RequestHandler, requireAttendanceEdit: RequestHandler, requireAttendanceBackfill: RequestHandler
): Router {
  const router = Router();
  initLeaveRegister(financeStore.db);
  const leaveContext = (req: Request) => {
    const { storeSession: store, userSession } = req as Request & { storeSession: StoreSessionInfo; userSession: UserSessionInfo };
    return { store, actor: userSession.user.id };
  };
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/attendance', requireAttendance, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const today = getTodayBratislava();
    const date = attendanceDate(req.query.date ?? today, today);
    sendSuccess(res, { date, today, employees: listAttendanceOptions(financeStore.db, store.storeId, actor, date, today) });
  }));
  router.get('/attendance/:employeeId/availability', requireAttendance, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(req.params.employeeId, '员工 ID');
    const availability = listAttendanceAvailability(financeStore.db, store.storeId, actor, employeeId,
      req.query.month, req.query.halfDay);
    sendSuccess(res, availability);
  }));
  router.post('/attendance', requireAttendance, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(String(req.body?.employeeId), '员工 ID');
    const now = new Date();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' }).format(now);
    const date = attendanceDate(req.body?.date, today);
    if (date !== today) throw validationError('签到只能登记当天');
    recordAttendanceCheckIn(financeStore.db, store.storeId, actor, employeeId,
      date, now.toISOString(), req.body?.startTime, req.body?.endTime);
    sendSuccess(res, { employeeId, date }, 201);
  }));
  router.post('/attendance/leave', requireAttendance, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(String(req.body?.employeeId), '员工 ID');
    const rows = requestAttendanceLeave(financeStore.db, store.storeId, actor, employeeId, req.body?.kind, req.body?.dates, req.body?.halfDay);
    sendSuccess(res, { count: rows.length }, 201);
  }));
  router.patch('/attendance/:employeeId/:date', requireLeave, requireAttendanceEdit, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(req.params.employeeId, '员工 ID');
    const record = editAttendanceDay(financeStore.db, store.storeId, actor, employeeId, req.params.date,
      getTodayBratislava(), req.body ?? {});
    sendSuccess(res, record);
  }));
  router.post('/attendance/:employeeId/:date', requireLeave, requireAttendanceBackfill, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(req.params.employeeId, '员工 ID');
    const record = editAttendanceDay(financeStore.db, store.storeId, actor, employeeId, req.params.date,
      getTodayBratislava(), req.body ?? {}, true);
    sendSuccess(res, record, 201);
  }));
  router.post('/attendance/:employeeId/:date/resolve', requireLeave, requireAttendanceEdit, asyncHandler(async (req, res) => {
    const { store, actor } = leaveContext(req);
    const employeeId = parsePositiveId(req.params.employeeId, '员工 ID');
    sendSuccess(res, resolveAttendanceConflict(financeStore.db, store.storeId, actor, employeeId, req.params.date,
      getTodayBratislava(), req.body ?? {}));
  }));
  router.get('/', requireLeave, asyncHandler(async (req, res) => {
    const { store } = leaveContext(req);
    const month = String(req.query.month ?? '');
    const { from, to } = leaveMonth(month);
    const checkins = financeStore.db.prepare(`
      SELECT employee_id, employee_name, business_date, start_time, end_time, checked_in_at, revision
      FROM attendance_checkins WHERE store_id = ? AND business_date BETWEEN ? AND ?
    `).all(store.storeId, from, to);
    sendSuccess(res, {
      rows: listLeaveRegister(financeStore.db, store.storeId, month),
      employees: financeStore.listEmployees([store.storeId]).map(({ id, name, is_active }) => ({ id, name, is_active })),
      checkins, from, to, today: getTodayBratislava(),
    });
  }));
  router.get('/export', requireLeave, asyncHandler(async (req, res) => {
    const { store } = leaveContext(req);
    const month = String(req.query.month ?? '');
    const rows = listLeaveRegister(financeStore.db,store.storeId,month);
    const data = exportLeaveRegister(rows,month,store.storeName,'sk',getTodayBratislava());
    res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="nepritomnost-${month}.xlsx"`,
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }).send(data);
  }));
  router.get('/:id/history', requireLeave, asyncHandler(async (req,res) => {
    const {store} = leaveContext(req);
    sendSuccess(res,leaveAudit(financeStore.db,store.storeId,parsePositiveId(req.params.id,'ID')));
  }));
  router.post('/', requireLeave, asyncHandler(async (req,res) => {
    const {store,actor} = leaveContext(req);
    sendSuccess(res,saveLeaveRegister(financeStore.db,store.storeId,actor,req.body ?? {}),201);
  }));
  const requireLeaveEdit: RequestHandler = (req, res, next) => {
    const action = req.body?.action;
    if (action === 'confirm' || action === 'void') return next();
    return requireAttendanceEdit(req, res, next);
  };
  router.patch('/:id', requireLeave, requireLeaveEdit, asyncHandler(async (req,res) => {
    const {store,actor} = leaveContext(req);
    sendSuccess(res,saveLeaveRegister(financeStore.db,store.storeId,actor,req.body ?? {},parsePositiveId(req.params.id,'ID')));
  }));

  return router;
}
