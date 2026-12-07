import { CalendarDays, Check, Clock3, HeartPulse, LogIn, Palmtree, Search } from 'lucide-react';
import { QuickAttendanceLeave, type QuickLeaveKind } from './QuickAttendanceLeave';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useIms } from '../../../context/ImsContext';
import { ImsApiError } from '../../../utils/imsApi';
import { leaveHalfLabels } from '../../../i18n/translations';
import {
  attendanceConflictsWithLeave, attendancePresetEnd, attendanceWorkMinutes, DEFAULT_ATTENDANCE_END,
  DEFAULT_ATTENDANCE_START, fullDayCoveredByLeave, halfShiftStart, type LeavePeriod,
} from '../../../modules/finance/attendanceTime';

type Absence = { kind: string; status: 'draft' | 'confirmed'; allDay: boolean } & Partial<LeavePeriod>;
const leavePeriods = (absences: Absence[]) => absences.map(absence => ({
  start_time: absence.start_time ?? null, end_time: absence.end_time ?? null, half_day: absence.half_day,
}));
type Employee = {
  id: number;
  name: string;
  checked_in_at: string | null;
  start_time: string | null;
  end_time: string | null;
  absences: Absence[];
};
type Options = { date: string; today: string; employees: Employee[] };
const endpoint = '/api/leave-register/attendance';
const input = 'h-12 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-base font-semibold tabular-nums text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 disabled:opacity-50';
const actionButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-1.5 py-2 text-sm font-semibold leading-tight focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-default disabled:opacity-50 sm:px-3';
const formatDay = (date: string, lang: 'zh' | 'sk') => new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'sk-SK', {
  year: 'numeric', month: 'short', day: 'numeric', weekday: 'short', timeZone: 'UTC',
}).format(new Date(date + 'T00:00:00Z'));

function EmployeeHours({ employee, date, disabled, save, cancel }: {
  employee: Employee;
  date: string;
  cancel: () => void;
  disabled: boolean;
  save: (id: number, startTime: string, endTime: string) => Promise<void>;
}) {
  const { lang } = useIms();
  const leaves = leavePeriods(employee.absences ?? []);
  const half = leaves.find(leave => leave.half_day)?.half_day;
  const [startTime, setStartTime] = useState<string>(half ? halfShiftStart[half] : DEFAULT_ATTENDANCE_START);
  const [manualEndTime, setManualEndTime] = useState(DEFAULT_ATTENDANCE_END);
  const [preset, setPreset] = useState<4 | 8 | null>(half ? 4 : 8);
  const endTime = preset === null ? manualEndTime : attendancePresetEnd(startTime, preset);
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const invalid = !startTime || !endTime || startTime >= endTime;
  const conflict = !invalid && attendanceConflictsWithLeave({start_time: startTime, end_time: endTime}, leaves);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!disabled && !invalid && !conflict) void save(employee.id, startTime, endTime);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <header className="border-b border-slate-200 pb-3">
        <h3 className="text-lg font-bold text-slate-900">{tr('员工签到', 'Evidencia príchodu')}</h3>
        <p className="mt-1 break-words text-base font-semibold text-slate-800">{employee.name}</p>
        <time dateTime={date} className="text-sm text-slate-600">{formatDay(date, lang)}</time>
      </header>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label={tr('快捷时间', 'Predvoľby pracovného času')}>
        {([4, 8] as const).map(hours => (
          <button key={hours} type="button" disabled={disabled || (Boolean(half) && hours === 8)}
            aria-pressed={preset === hours} onClick={() => setPreset(hours)}
            className={actionButton + ' border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-800'}>
            {hours === 4 ? tr('4 小时', '4 hodiny') : tr('8 小时', '8 hodín')}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-700">{tr('上班时间', 'Začiatok práce')}
          <input type="time" required className={input} value={startTime} disabled={disabled}
            onChange={event => setStartTime(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-700">{tr('下班时间', 'Koniec práce')}
          <input type="time" required className={input} value={endTime} disabled={disabled}
            onChange={event => { setManualEndTime(event.target.value); setPreset(null); }} />
        </label>
      </div>
      {invalid ? <p className="text-sm text-rose-700">
        {preset !== null && startTime && !endTime
          ? tr('下班时间跨到次日，请调整上班时间或手动填写当天的下班时间。', 'Koniec vychádza na ďalší deň. Upravte začiatok alebo zadajte koniec v ten istý deň.')
          : tr('下班时间必须晚于上班时间。', 'Koniec pracovného času musí byť po začiatku.')}
      </p> : <p className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-indigo-50 px-3 py-2.5 text-indigo-900" aria-live="polite">
        <span className="inline-flex items-center gap-2 text-sm font-medium"><Clock3 className="size-4" aria-hidden="true" />
          {tr('计入工时', 'Započítaný pracovný čas')}</span>
        <strong className="text-lg tabular-nums">{formatWorkTime(attendanceWorkMinutes(startTime, endTime), lang)}</strong>
      </p>}
      {conflict && <p role="alert" className="text-sm text-rose-700">
        {tr('上班时间与请假冲突，半天请假当天最多计 4 小时工时',
          'Pracovný čas sa prekrýva s neprítomnosťou alebo pri pol dni voľna presahuje 4 hodiny.')}
      </p>}
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <button type="button" onClick={cancel} disabled={disabled}
          className={actionButton + ' border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}>{tr('取消', 'Zrušiť')}</button>
        <button type="submit" disabled={disabled || invalid || conflict}
          className={actionButton + ' border-indigo-700 bg-indigo-700 text-white hover:bg-indigo-800'}>
          {disabled ? tr('正在保存…', 'Ukladá sa…') : tr('保存签到', 'Uložiť dochádzku')}
        </button>
      </div>
    </form>
  );
}

function formatWorkTime(minutes: number, lang: 'zh' | 'sk') {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return lang === 'zh' ? `${hours} 小时${rest ? ` ${rest} 分` : ''}` : `${hours} h${rest ? ` ${rest} min` : ''}`;
}

export function AttendanceCheckIn() {
  const { currentStore } = useIms();
  return <StoreAttendanceCheckIn key={currentStore?.id} />;
}

function StoreAttendanceCheckIn() {
  const { apiCall, lang } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const [options, setOptions] = useState<Options | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<{ employeeId: number; kind: 'checkin' | QuickLeaveKind; date: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const employee = options?.employees.find(row => row.id === action?.employeeId);
  const open = Boolean(action && employee);

  useEffect(() => {
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') setRefresh(value => value + 1);
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => document.removeEventListener('visibilitychange', refreshOnReturn);
  }, []);

  useEffect(() => {
    const request = new AbortController();
    setLoadError('');
    void apiCall<Options>(endpoint, { signal: request.signal })
      .then(result => { if (!request.signal.aborted) setOptions(result); })
      .catch(error => { if (!request.signal.aborted) setLoadError(error.message); });
    return () => request.abort();
  }, [apiCall, refresh]);

  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  async function checkIn(employeeId: number, startTime: string, endTime: string) {
    if (!action || busy) return;
    if (options?.today !== action.date) {
      setSaveError(tr('日期已变，请关闭后重新签到。', 'Dátum sa zmenil. Zatvorte okno a znova otvorte dnešnú dochádzku.'));
      return;
    }
    setBusy(true);
    setSaveError('');
    try {
      await apiCall(endpoint, { method: 'POST', body: JSON.stringify({ employeeId, date: action.date, startTime, endTime }) });
      setAction(null);
      setNotice(tr(`${employee?.name ?? ''}已签到 · ${startTime}–${endTime}`, `${employee?.name ?? ''}: dochádzka uložená · ${startTime}–${endTime}`));
      setRefresh(value => value + 1);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : tr('签到失败', 'Evidovanie dochádzky zlyhalo'));
      if (error instanceof ImsApiError && [409, 422].includes(error.httpStatus)) setRefresh(value => value + 1);
    } finally {
      setBusy(false);
    }
  }

  const employees = options?.employees ?? [];
  const query = search.trim().toLocaleLowerCase();
  const shown = query ? employees.filter(row => row.name.toLocaleLowerCase().includes(query)) : employees;
  const actions = [
    { kind: 'checkin', label: tr('签到', 'Príchod'), icon: LogIn, active: 'border-indigo-700 bg-indigo-700 text-white enabled:hover:bg-indigo-800' },
    { kind: 'sick', label: tr('病假', 'PN'), icon: HeartPulse, active: 'border-amber-200 bg-amber-50 text-amber-950 enabled:hover:bg-amber-100' },
    { kind: 'vacation', label: tr('年假', 'Dovolenka'), icon: Palmtree, active: 'border-rose-200 bg-rose-50 text-rose-950 enabled:hover:bg-rose-100' },
  ] as const;

  return (
    <section aria-labelledby="attendance-checkin-title" className="mx-auto max-w-5xl space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <h2 id="attendance-checkin-title" className="text-lg font-bold text-slate-900">{tr('员工签到', 'Dochádzka zamestnancov')}</h2>
        {options && <time className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-sm font-medium text-slate-700" dateTime={options.today}>
          <CalendarDays className="size-4" aria-hidden="true" />{formatDay(options.today, lang)}
        </time>}
      </header>
      {notice && <p role="status" className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900">
        <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{notice}
      </p>}
      {!options && !loadError && <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">{tr('正在加载员工…', 'Načítavajú sa zamestnanci…')}</p>}
      {loadError && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3">
        <p role="alert" className="text-sm text-rose-800">{loadError}</p>
        <button type="button" className={actionButton + ' border-rose-200 bg-white text-rose-900'}
          onClick={() => setRefresh(value => value + 1)}>{tr('重新加载', 'Načítať znova')}</button>
      </div>}
      {options && !employees.length && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        {tr('当前账号暂无本店员工签到权限。', 'V tejto predajni nemáte pridelených zamestnancov.')}
      </p>}
      {employees.length >= 7 && <label className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 sm:max-w-xs">
        <Search className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
        <input type="search" value={search} onChange={event => setSearch(event.target.value)}
          aria-label={tr('搜索员工', 'Vyhľadať zamestnanca')} placeholder={tr('搜索员工', 'Vyhľadať zamestnanca')}
          className="min-w-0 flex-1 py-2 text-base text-slate-900 outline-none" />
      </label>}
      {query && !shown.length && <p className="rounded-lg bg-white p-3 text-sm text-slate-600">{tr('没有匹配的员工。', 'Nenašli sa žiadni zamestnanci.')}</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {shown.map(row => {
          const absences = row.absences ?? [];
          const cannotSign = Boolean(row.checked_in_at) || fullDayCoveredByLeave(leavePeriods(absences));
          const hasHours = row.checked_in_at && row.start_time && row.end_time;
          return (
            <li key={row.id} className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
              <div className="space-y-2">
                <h3 className="text-lg font-bold leading-tight text-slate-900 [overflow-wrap:anywhere]">{row.name}</h3>
                <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
                  {row.checked_in_at && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-950">
                    <Check className="size-3.5" aria-hidden="true" />{tr('已签到', 'Zaevidované')}
                  </span>}
                  {absences.map((absence, index) => <span key={index}
                    className={absence.kind === 'sick' ? 'rounded-full bg-amber-100 px-2.5 py-1 text-amber-950' : 'rounded-full bg-rose-100 px-2.5 py-1 text-rose-950'}>
                    {absence.kind === 'sick' ? tr('病假', 'PN') : absence.kind === 'vacation' ? tr('年假', 'Dovolenka') : tr('历史请假', 'Staršie voľno')}
                    {absence.half_day && ` · ${leaveHalfLabels[lang][absence.half_day]}`}
                    {absence.status === 'draft' && ' · ' + tr('待确认', 'Na potvrdenie')}
                  </span>)}
                  {!row.checked_in_at && !absences.length && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
                    {tr('待签到', 'Čaká na príchod')}
                  </span>}
                </div>
                {hasHours && <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-700">
                  <Clock3 className="size-4" aria-hidden="true" />
                  <span className="font-semibold tabular-nums">{row.start_time}–{row.end_time}</span>
                  <span>{formatWorkTime(attendanceWorkMinutes(row.start_time!, row.end_time!), lang)}</span>
                </p>}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {actions.map(({ kind, label, icon: Icon, active }) => (
                  <button key={kind} type="button"
                    disabled={Boolean(loadError) || busy || (kind === 'checkin' && cannotSign)}
                    onClick={() => { if (options) { setSaveError(''); setNotice(''); setAction({ employeeId: row.id, kind, date: options.today }); } }}
                    className={`${actionButton} ${kind === 'checkin' && cannotSign ? 'border-slate-200 bg-slate-50 text-slate-700' : active}`}>
                    <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{label}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {action && employee && options && (
        <dialog ref={dialog} aria-label={tr('登记考勤', 'Evidencia dochádzky')}
          onCancel={event => event.preventDefault()}
          className="m-auto max-h-[88vh] max-h-[88dvh] w-[min(94vw,32rem)] overflow-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-900/45 sm:p-5">
          {saveError && <p role="alert" className="mb-2 text-sm text-rose-700">{saveError}</p>}
          {action.kind === 'checkin' ? (
            <EmployeeHours employee={employee} date={action.date} disabled={busy}
              save={checkIn} cancel={() => setAction(null)} />
          ) : (
            <QuickAttendanceLeave employee={employee} kind={action.kind} initialDate={action.date}
              onClose={() => setAction(null)} onSaved={count => {
                setAction(null);
                setNotice(tr(`${employee.name}已提交 ${count} 天请假，等待确认。`, `${employee.name}: žiadosť na potvrdenie, počet dní: ${count.toLocaleString('sk-SK')}.`));
                setRefresh(value => value + 1);
              }} />
          )}
        </dialog>
      )}
    </section>
  );
}
