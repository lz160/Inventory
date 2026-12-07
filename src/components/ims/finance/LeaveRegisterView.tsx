import { AttendanceCheckIn } from './AttendanceCheckIn';
import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { useIms } from '../../../context/ImsContext';
import { leaveHalfLabels } from '../../../i18n/translations';
import { attendanceCompany, downloadAttendancePdf } from './attendancePdf';
import {
  attendanceConflictsWithLeave, attendancePresetEnd, attendanceWorkMinutes, DEFAULT_ATTENDANCE_END,
  DEFAULT_ATTENDANCE_START, fullDayCoveredByLeave, halfLeaveTimes, halfShiftStart, hasAttendanceConflict, type LeaveHalf,
} from '../../../modules/finance/attendanceTime';
import { downloadImsXlsx, ImsApiError } from '../../../utils/imsApi';
import type { LeaveEntry } from '../../../modules/finance/leaveRegister';

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' }).format(new Date());
const labels = {
  vacation: ['年假','Dovolenka'], personal: ['事假','Osobné voľno'], unpaid: ['无薪假','Neplatené voľno'],
  sick: ['病假','PN'], other: ['其他','Iné'],
} as const;
const field = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm';
const button = 'rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold disabled:opacity-50';
type CheckIn = { checked_in_at: string; revision: number; employee_id: number; employee_name: string; business_date: string; start_time: string | null; end_time: string | null };
type Data = {
  rows: LeaveEntry[];
  employees: { id: number; name: string; is_active?: number }[];
  checkins: CheckIn[];
  from: string;
  to: string;
  today: string;
};

type DayEdit = {
  id: number;
  name: string;
  day: string;
  kind: '' | 'present' | 'vacation' | 'sick';
  preset?: 4 | 8;
  originalKind: DayEdit['kind'];
  originalStart?: string | null;
  originalEnd?: string | null;
  start: string;
  end: string;
  revision: string;
  backfill?: boolean;
  workOnly?: boolean;
  workLeaves: LeaveEntry[];
  conflicts?: { revision: string; label: string }[];
  keepRevision?: string;
};

function AttendanceTable({ data, tableRef, onEdit, canEdit, canBackfill }: {
  data: Data; tableRef: Ref<HTMLTableElement>; onEdit: (entry: DayEdit) => void; canEdit: boolean; canBackfill: boolean;
}) {
  const { lang } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const employees = new Map(data.employees.filter(row => row.is_active !== 0).map(row => [row.id, row.name]));
  const checkins = new Map<string, CheckIn>();
  const leaves = new Map<number, LeaveEntry[]>();
  for (const row of data.checkins) {
    if (!employees.has(row.employee_id)) employees.set(row.employee_id, row.employee_name);
    checkins.set(row.business_date + ':' + row.employee_id, row);
  }
  for (const row of data.rows) {
    if (row.status === 'void') continue;
    if (!employees.has(row.employee_id)) employees.set(row.employee_id, row.employee_name);
    const records = leaves.get(row.employee_id) ?? [];
    records.push(row);
    leaves.set(row.employee_id, records);
  }

  const workMinutes = (record: CheckIn) => {
    if (!record.start_time || !record.end_time) return null;
    return attendanceWorkMinutes(record.start_time, record.end_time);
  };
  const slovakMinutes = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  const formatMinutes = (minutes: number) =>
    tr(`${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`, slovakMinutes(minutes));
  const cell = 'min-w-32 border-b border-r border-slate-200 px-2 py-1.5 text-center';
  const dateOptions = { day: 'numeric', month: 'numeric', weekday: 'short', timeZone: 'UTC' } as const;
  const slovakDate = new Intl.DateTimeFormat('sk-SK', dateOptions);
  const dateFormat = lang === 'sk' ? slovakDate : new Intl.DateTimeFormat('zh-CN', dateOptions);
  const firstDay = new Date(data.from + 'T00:00:00Z');
  const dates = Array.from({ length: Number(data.to.slice(-2)) }, (_, index) =>
    new Date(firstDay.getTime() + index * 86400000));
  const absencesOn = (id: number, day: string) => leaves.get(id)?.filter(row => row.start_date <= day &&
    day <= (row.end_date ?? (row.start_date > data.today ? row.start_date : data.today))) ?? [];
  const summaries = [...employees.keys()].map(id => {
    let minutes = 0;
    let sick = 0;
    let vacation = 0;
    for (const date of dates) {
      const day = date.toISOString().slice(0, 10);
      const record = checkins.get(day + ':' + id);
      if (record) minutes += workMinutes(record) ?? 0;
      const confirmed = absencesOn(id, day).filter(row => row.status === 'confirmed');
      const countLeave = (kind: 'sick' | 'vacation') => Math.min(1, confirmed.reduce(
        (sum, row) => sum + (row.kind === kind ? (row.half_day ? 0.5 : 1) : 0), 0));
      sick += countLeave('sick');
      vacation += countLeave('vacation');
    }
    return { id, minutes, sick, vacation };
  });
  const totals = [
    { key: 'minutes', label: tr('当月工作时长', 'Pracovný čas za mesiac'), pdfLabel: 'Pracovný čas za mesiac', format: formatMinutes },
    { key: 'sick', label: tr('病假天数', 'Dni PN'), pdfLabel: 'Dni PN', format: (days: number) => tr(`${days} 天`, days.toLocaleString('sk-SK')) },
    { key: 'vacation', label: tr('年假天数', 'Dni dovolenky'), pdfLabel: 'Dni dovolenky', format: (days: number) => tr(`${days} 天`, days.toLocaleString('sk-SK')) },
  ] as const;

  return (
    <div className="max-h-[65vh] overflow-auto rounded-lg border border-slate-200">
      <table ref={tableRef} className="w-full border-separate border-spacing-0 text-sm" aria-label={tr('月度考勤表', 'Mesačný prehľad dochádzky')}>
        <thead className="sticky top-0 z-10 bg-slate-100">
          <tr>
            <th scope="col" data-pdf-text="Dátum" className={cell + ' sticky left-0 bg-slate-100'}>{tr('日期', 'Dátum')}</th>
            {[...employees].map(([id, name]) => <th key={id} scope="col" className={cell}>{name}</th>)}
          </tr>
        </thead>
        <tbody>
          {dates.map(date => {
            const day = date.toISOString().slice(0, 10);
            return (
              <tr key={day}>
                <th scope="row" data-pdf-text={slovakDate.format(date)} className={cell + ' sticky left-0 bg-slate-50 whitespace-nowrap'}>{dateFormat.format(date)}</th>
                {[...employees.keys()].map(id => {
                  const record = checkins.get(day + ':' + id);
                  const minutes = record ? workMinutes(record) : null;
                  const absences = absencesOn(id, day);
                  const absence = absences[0];
                  const name = employees.get(id) ?? '';
                  const statusCount = Number(Boolean(record)) + absences.length;
                  const emptyCell = statusCount === 0;
                  const conflict = hasAttendanceConflict(record, absences);
                  const covered = fullDayCoveredByLeave(absences);
                  const half = absences.find(row => row.half_day)?.half_day;
                  const backfill = !record && !covered && !conflict && canBackfill && day <= data.today;
                  const workOnly = Boolean(record && absences.length && !conflict);
                  const edit = backfill || (canEdit && !emptyCell && (conflict || Boolean(record) || (!half && absences.length === 1)));
                  const kind = backfill || record ? 'present' : absence?.kind === 'sick' || absence?.kind === 'vacation' ? absence.kind : '';
                  const defaultStart = half ? halfShiftStart[half] : DEFAULT_ATTENDANCE_START;
                  const options = [
                    ...(record ? [{ revision: [record.checked_in_at, record.revision].join(':'),
                      label: tr('到岗', 'Prítomný') + (record.start_time && record.end_time ? ` · ${record.start_time}–${record.end_time}` : '') }] : []),
                    ...absences.map(row => ({ revision: [row.legacy ? 'legacy' : 'leave', row.id, row.version].join(':'),
                      label: labels[row.kind][lang === 'zh' ? 0 : 1] + ` · ${row.start_date}–${row.end_date ?? '…'}` +
                        (row.start_time && row.end_time ? ` · ${row.start_time}–${row.end_time}` : '') +
                        (row.status === 'draft' ? ' · ' + tr('待确认', 'Na potvrdenie') : '') })),
                  ];
                  return (
                    <td key={id} className={cell + ' relative'}>
                      {edit && <button type="button"
                        className="absolute inset-0 w-full cursor-pointer rounded hover:ring-2 hover:ring-inset hover:ring-indigo-400 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-600"
                        aria-label={backfill ? tr(`补签 ${name} ${day}`, `Doplniť dochádzku: ${name}, ${day}`)
                          : conflict ? tr(`处理 ${name} ${day} 的冲突`, `Vyriešiť konflikt: ${name}, ${day}`)
                          : tr(`修改 ${name} ${day} 的考勤`, `Upraviť dochádzku: ${name}, ${day}`)}
                        onClick={() => onEdit({
                          id, name, day, kind, originalKind: kind, originalStart: record?.start_time, originalEnd: record?.end_time,
                          start: record?.start_time ?? defaultStart,
                          end: record?.end_time ?? (half ? attendancePresetEnd(defaultStart, 4) : DEFAULT_ATTENDANCE_END),
                          revision: options.map(option => option.revision).sort().join('|'),
                          backfill, workOnly, workLeaves: backfill || workOnly ? absences : [], conflicts: conflict ? options : undefined,
                        })} />}
                      <div className="grid gap-1">
                        {record && <span data-attendance-status="present"
                          data-pdf-text={minutes === null ? 'Prítomný' : `Prítomný · ${slovakMinutes(minutes)}`} className="rounded bg-emerald-100 px-1 py-0.5 font-semibold text-emerald-900">
                          {tr('到岗', 'Prítomný')}{minutes !== null && ' · ' + formatMinutes(minutes)}
                        </span>}
                        {absences.map(row => (
                          <span key={String(Boolean(row.legacy)) + row.id} data-attendance-status={row.kind === 'sick' ? 'sick' : 'leave'}
                            data-pdf-text={(row.kind === 'sick' || row.kind === 'vacation' ? labels[row.kind][1] : 'Staršie voľno') +
                              (row.half_day ? ` · ${leaveHalfLabels.sk[row.half_day]} (0,5 dňa)` : '') +
                              (row.status === 'draft' ? ' · Na potvrdenie' : '')} className={row.kind === 'sick'
                            ? 'rounded bg-yellow-100 px-1 py-0.5 text-yellow-950'
                            : 'rounded bg-red-100 px-1 py-0.5 text-red-900'}>
                            {row.kind === 'sick' ? tr('病假', 'PN') : row.kind === 'vacation' ? tr('年假', 'Dovolenka') : tr('历史请假', 'Staršie voľno')}
                            {row.half_day && ` · ${leaveHalfLabels[lang][row.half_day]} (${tr('0.5 天', '0,5 dňa')})`}
                            {row.status === 'draft' && ' · ' + tr('待确认', 'Na potvrdenie')}
                          </span>
                        ))}
                        {conflict && canEdit && <span className="text-xs font-semibold text-amber-800">{tr('处理冲突', 'Vyriešiť konflikt')}</span>}
                        {emptyCell && <span className="text-slate-400">—</span>}
                      </div>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-slate-100 font-semibold">
          {totals.map(({ key, label, pdfLabel, format }) => (
            <tr key={key}>
              <th scope="row" data-pdf-text={pdfLabel} className={cell + ' sticky left-0 bg-slate-100'}>{label}</th>
              {summaries.map(summary => <td key={summary.id} data-pdf-text={key === 'minutes' ? slovakMinutes(summary.minutes) : summary[key].toLocaleString('sk-SK')} className={cell}>{format(summary[key])}</td>)}
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}
type Audit = { actor_id:number; changed_at:string; previous:string|null; current:string };

export function LeaveRegisterView() {
  const { lang, hasPerm, currentStore } = useIms();
  const [attendance, setAttendance] = useState(false);
  if (!hasPerm('leave')) return hasPerm('attendance') ? <AttendanceCheckIn /> : null;
  if (!hasPerm('attendance')) return <LeaveEntries key={currentStore?.id} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button + ' app-section-tab'} aria-pressed={!attendance} onClick={() => setAttendance(false)}>
          {lang === 'zh' ? '考勤表' : 'Prehľad dochádzky'}
        </button>
        <button type="button" className={button + ' app-section-tab'} aria-pressed={attendance} onClick={() => setAttendance(true)}>
          {lang === 'zh' ? '员工签到' : 'Príchody zamestnancov'}
        </button>
      </div>
      {attendance ? <AttendanceCheckIn /> : <LeaveEntries key={currentStore?.id} />}
    </div>
  );
}

function LeaveEntries() {
  const { lang, currentStore, apiCall, hasPerm } = useIms();
  const tr = (zh:string,sk:string) => lang === 'zh' ? zh : sk;
  const tableRef = useRef<HTMLTableElement>(null);
  const [month,setMonth] = useState(today().slice(0,7));
  const [data,setData] = useState<Data | null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [dayEdit, setDayEdit] = useState<DayEdit | null>(null);
  const [dayError, setDayError] = useState('');
  const [dayOutdated, setDayOutdated] = useState(false);
  const [dayNotice, setDayNotice] = useState('');
  const canEditAttendance = hasPerm('attendance_edit');
  const canBackfill = hasPerm('attendance_backfill');
  const dayChanged = dayEdit && (dayEdit.conflicts ? Boolean(dayEdit.keepRevision) : Boolean(dayEdit.kind) &&
    (dayEdit.backfill || dayEdit.kind !== dayEdit.originalKind || (dayEdit.kind === 'present' &&
      (dayEdit.start !== dayEdit.originalStart || dayEdit.end !== dayEdit.originalEnd))));
  const requiresTimes = dayEdit?.kind === 'present' && !dayEdit.conflicts;
  const workConflicts = Boolean(dayEdit && requiresTimes && dayEdit.start && dayEdit.end > dayEdit.start &&
    attendanceConflictsWithLeave({start_time: dayEdit.start, end_time: dayEdit.end}, dayEdit.workLeaves));
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dayEdit && dialog && !dialog.open) dialog.showModal();
  }, [dayEdit]);
  const [refresh,setRefresh] = useState(0);
  const [editing,setEditing] = useState<Partial<LeaveEntry>|null>(null);
  const [leaveError, setLeaveError] = useState('');
  const [approvalError, setApprovalError] = useState('');
  const approvalDialogRef = useRef<HTMLDialogElement>(null);
  const [history,setHistory] = useState<Audit[]|null>(null);
  const [timed,setTimed] = useState(false);
  const endpoint = '/api/leave-register';
  const dateLabel = (d: string|null) => d ? (lang==='sk' ? d.split('-').reverse().join('.') : d) : '—';
  const kindLabel = (k: LeaveEntry['kind']) => labels[k][lang === 'zh' ? 0 : 1];
  const statusLabel = (s:LeaveEntry['status']) => ({
    draft:tr('待确认','Na potvrdenie'),confirmed:tr('已确认','Potvrdené'),void:tr('已取消','Stornované'),
  }[s]);
  const readError = (e:unknown) => e instanceof Error ? e.message : tr('操作失败','Operácia zlyhala');
  useEffect(()=>{
    const request = new AbortController();
    setData(null);
    if (month) void apiCall<Data>(endpoint+'?month='+month,{signal:request.signal})
      .then(result=>{if(!request.signal.aborted) setData(result);})
      .catch(e=>{if(!request.signal.aborted) setError(e.message);});
    return ()=>request.abort();
  },[apiCall,month,refresh]);

  async function saveDay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dayEdit || !dayChanged || busy || dayOutdated || workConflicts || !(dayEdit.backfill ? canBackfill : canEditAttendance)) return;
    setBusy(true);
    setDayError('');
    try {
      const path = `${endpoint}/attendance/${dayEdit.id}/${dayEdit.day}`;
      await apiCall(dayEdit.conflicts ? path + '/resolve' : path, {
        method: dayEdit.backfill || dayEdit.conflicts ? 'POST' : 'PATCH',
        body: JSON.stringify({ kind: dayEdit.kind, start_time: dayEdit.start, end_time: dayEdit.end,
          revision: dayEdit.revision, keepRevision: dayEdit.keepRevision }),
      });
      setDayEdit(null);
      setDayNotice(tr('考勤记录已更新。', 'Dochádzka bola aktualizovaná.'));
      setRefresh(value => value + 1);
    } catch (error) {
      setDayError(readError(error));
      if (error instanceof ImsApiError && [404, 409].includes(error.httpStatus)) {
        setDayOutdated(true);
        setRefresh(value => value + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  const open = (row?:LeaveEntry) => {
    setHistory(null);
    setLeaveError('');
    if (row) setApprovalError('');
    const day = today().startsWith(month) ? today() : month+'-01';
    setEditing(row ?? { start_date:day,end_date:day,kind:'vacation',verified:0 });
    setTimed(Boolean(row?.start_time && !row.half_day));
  };
  function closeApprovals() {
    approvalDialogRef.current?.close();
    setHistory(null);
    setApprovalError('');
    setEditing(previous => previous?.id ? null : previous);
  }
  async function run(work:()=>Promise<unknown>, reportError = setError) {
    setBusy(true);
    reportError('');
    try { await work(); }
    catch (e) { reportError(readError(e)); }
    finally { setBusy(false); }
  }
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing || busy) return;
    await run(async()=>{
      await apiCall(endpoint+(editing.id ? '/'+editing.id : ''),{
        method:editing.id ? 'PATCH' : 'POST',
        body:JSON.stringify({...editing,verified:Boolean(editing.verified),
          start_time:timed ? editing.start_time : null, end_time:timed ? editing.end_time : null}),
      });
      setEditing(null);
      setRefresh(r=>r+1);
    }, setLeaveError);
  }
  function change(row:LeaveEntry,action:'confirm'|'void') {
    if (action==='void' && !confirm(tr('确定作废这条记录？','Stornovať tento záznam?'))) return;
    void run(async()=>{
      await apiCall(endpoint+'/'+row.id,{method:'PATCH',body:JSON.stringify({action,version:row.version})});
      setRefresh(r=>r+1);
    }, setApprovalError);
  }
  const patch = (value:Partial<LeaveEntry>) => setEditing(previous=>({...previous,...value}));
  const half = editing?.half_day;
  const leaveForm = editing && (
    <form onSubmit={save} className="space-y-4 rounded-lg bg-slate-50 p-3">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">{tr('员工','Zamestnanec')}
          <select className={field} required value={editing.employee_id ?? ''} onChange={e=>patch({employee_id:Number(e.target.value)})}>
            <option value="">{tr('选择员工','Vyberte zamestnanca')}</option>
            {data?.employees.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label className="text-sm">{tr('类型','Typ')}
          <select className={field} value={editing.kind} onChange={e=>{
            const kind=e.target.value as LeaveEntry['kind'];
            if (kind==='sick') {
              setTimed(false);
              patch({kind,end_date:half ? editing.start_date : null});
            } else patch({kind});
          }}>
            {editing.kind && editing.kind !== 'vacation' && editing.kind !== 'sick' &&
              <option value={editing.kind}>{kindLabel(editing.kind)}</option>}
            {(['vacation', 'sick'] as const).map(k=><option key={k} value={k}>{kindLabel(k)}</option>)}
          </select>
        </label>
        <label className="text-sm">{tr('请假时长', 'Rozsah neprítomnosti')}
          <select className={field} value={half || (timed ? 'hours' : '')} onChange={event => {
            const value = event.target.value as LeaveHalf | 'hours' | '';
            const slot = value === 'am' || value === 'pm' ? value : null;
            setTimed(value === 'hours');
            patch({
              half_day: slot,
              ...(value ? {end_date: editing.start_date} : {}),
              ...(slot ? {expected_end: null, start_time: null, end_time: null} : {}),
            });
          }}>
            <option value="">{tr('全天', 'Celý deň')}</option>
            {(editing.kind === 'vacation' || editing.kind === 'sick') && (['am', 'pm'] as const).map(slot =>
              <option key={slot} value={slot}>
                {leaveHalfLabels[lang][slot]} · {halfLeaveTimes[slot].start_time}–{halfLeaveTimes[slot].end_time}
              </option>)}
            {editing.kind !== 'sick' && <option value="hours">{tr('按小时', 'Podľa hodín')}</option>}
          </select>
        </label>
        <label className="text-sm">{tr('开始日期','Dátum od')}
          <input required className={field} type="date" value={editing.start_date ?? ''} onChange={e=>patch({start_date:e.target.value,...(timed||half?{end_date:e.target.value}:{})})} />
        </label>
        {!half && <label className="text-sm">{editing.kind==='sick' ? tr('结束日期（病假未结束时可留空）','Skutočný koniec (pri otvorenej PN prázdny)') : tr('结束日期','Dátum do')}
          <input required={editing.kind!=='sick'} className={field} type="date" min={editing.start_date} value={editing.end_date ?? ''} readOnly={timed} onChange={e=>patch({end_date:e.target.value||null})} />
        </label>}
        {editing.kind==='sick' ? <>
          {!half && <label className="text-sm">{tr('预计结束日期','Predpokladaný koniec')}
            <input className={field} type="date" min={editing.start_date} value={editing.expected_end ?? ''} onChange={e=>patch({expected_end:e.target.value||null})} />
          </label>}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(editing.verified)} onChange={e=>patch({verified:e.target.checked?1:0})} />
            {tr('已核对凭证','Doklad skontrolovaný')}
          </label>
        </> : null}
        {timed && <><label className="text-sm">{tr('开始时间','Čas od')}<input className={field} required type="time" value={editing.start_time??''} onChange={e=>patch({start_time:e.target.value})}/></label>
          <label className="text-sm">{tr('结束时间','Čas do')}<input className={field} required type="time" value={editing.end_time??''} onChange={e=>patch({end_time:e.target.value})}/></label></>}
      </fieldset>
      {leaveError && <p role="alert" className="text-sm text-rose-700">{leaveError}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => setEditing(null)}>{tr('取消', 'Zrušiť')}</button>
        <button type="submit" className={button + ' bg-indigo-600 text-white'} disabled={busy}>
          {tr('保存，等待确认', 'Uložiť na potvrdenie')}
        </button>
      </div>
    </form>
  );
  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-bold">{tr('月度考勤表','Mesačný prehľad dochádzky')}</h2>
          <p className="text-sm text-slate-600">{currentStore?.storeName}</p></div>
        <div className="ml-auto flex flex-wrap items-end justify-end gap-2">
          <label className="text-xs font-medium">{tr('月份','Mesiac')}
            <input className={field} type="month" value={month} onChange={e=>{setMonth(e.target.value);setEditing(null);setHistory(null);setError('');}} />
          </label>
          <button type="button" className={button} disabled={busy || !data} onClick={()=>open()}>
            {tr('登记请假', 'Pridať záznam')}
          </button>
          <button type="button" className={button} disabled={busy || !data || !currentStore}
            onClick={() => {
              const table = tableRef.current;
              if (table && data && currentStore) void run(() => downloadAttendancePdf(
                table, 'Mesačný prehľad dochádzky', data.from.slice(0, 7), attendanceCompany(currentStore.storeName)));
            }}>
            {tr('导出 PDF', 'Exportovať PDF')}
          </button>
          <button type="button" className={button} disabled={busy || !data} onClick={()=>void run(()=>
            downloadImsXlsx(endpoint+'/export?month='+month,'nepritomnost-'+month+'.xlsx'))}>
            {tr('导出请假 Excel','Exportovať neprítomnosť do Excelu')}
          </button>
          <button type="button" className={button + ' bg-indigo-600 text-white'} aria-haspopup="dialog"
            disabled={busy || !data} onClick={()=>approvalDialogRef.current?.showModal()}>
            {tr('请假审批', 'Schvaľovanie neprítomnosti')}
          </button>
        </div>
      </header>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {dayNotice && <p role="status" className="text-sm text-emerald-700">{dayNotice}</p>}
      {canEditAttendance && data && <p className="text-xs text-slate-600">
        {tr('点击考勤记录可修改。', 'Kliknutím na existujúci záznam upravíte dochádzku v daný deň.')}
      </p>}
      {editing && !editing.id && leaveForm}
      <p className="text-xs text-slate-600">{tr('导出包含已确认记录。半天计 0.5 天，按小时登记的记录在 Excel 中单列。','Export obsahuje potvrdené záznamy. Pol dňa sa počíta ako 0,5 dňa, hodinové záznamy sú v Exceli samostatne.')}</p>
      {!data && !error && <p role="status">{tr('正在加载…','Načítava sa…')}</p>}
      {data && <AttendanceTable data={data} tableRef={tableRef} canEdit={canEditAttendance && !busy} canBackfill={canBackfill && !busy}
        onEdit={entry => { setDayError(''); setDayNotice(''); setDayOutdated(false); setDayEdit(entry); }} />}
      {canBackfill && data && <p className="text-xs text-slate-600">{tr('点击空白单元格补签。', 'Kliknutím na prázdnu bunku doplníte dnešnú alebo minulú dochádzku.')}</p>}
      {dayEdit && <dialog ref={dialogRef} aria-labelledby="attendance-edit-title"
        className="m-auto max-h-[85dvh] w-[min(94vw,28rem)] overflow-auto rounded-xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
        onCancel={event => { event.preventDefault(); if (!busy) setDayEdit(null); }}>
        <form className="space-y-4" onSubmit={saveDay}>
          <div>
            <h3 id="attendance-edit-title" className="font-bold">{dayEdit.backfill ? tr('补签', 'Doplniť dochádzku')
              : dayEdit.conflicts ? tr('处理考勤冲突', 'Vyriešiť konflikt dochádzky') : tr('修改考勤记录', 'Upraviť dochádzku')}</h3>
            <p className="text-sm text-slate-600">{dayEdit.name} · {dateLabel(dayEdit.day)}</p>
          </div>
          {dayEdit.conflicts && <fieldset className="grid gap-2 text-sm" disabled={busy || dayOutdated}>
            <legend className="mb-2">{tr('选择优先保留的记录。与它相容的考勤也会保留。',
              'Vyberte hlavný záznam. Ďalšie záznamy sa ponechajú, ak sa neprekrývajú.')}</legend>
            {dayEdit.conflicts.map(entry => <label key={entry.revision} className="flex items-center gap-2 rounded-lg border p-2">
              <input type="radio" name="keep-attendance" checked={dayEdit.keepRevision === entry.revision}
                onChange={() => setDayEdit({ ...dayEdit, keepRevision: entry.revision })} />
              {entry.label}
            </label>)}
          </fieldset>}
          {!dayEdit.backfill && !dayEdit.workOnly && !dayEdit.conflicts && <label className="block text-sm">{tr('考勤状态', 'Stav dochádzky')}
            <select className={field} required disabled={busy || dayOutdated} value={dayEdit.kind}
              onChange={event => setDayEdit({ ...dayEdit, kind: event.target.value as DayEdit['kind'] })}>
              <option value="" disabled>{tr('请选择状态', 'Vyberte stav')}</option>
              <option value="present" disabled={Boolean(data && dayEdit.day > data.today)}>{tr('到岗', 'Prítomný')}</option>
              <option value="sick">{tr('病假', 'PN')}</option>
              <option value="vacation">{tr('年假', 'Dovolenka')}</option>
            </select>
          </label>}
          {requiresTimes && <>
            <div className="flex flex-wrap gap-2" role="group" aria-label={tr('快捷时间', 'Predvoľby pracovného času')}>
              {([4, 8] as const).map(hours => (
                <button key={hours} type="button" disabled={busy || dayOutdated || (hours === 8 && dayEdit.workLeaves.some(row => row.half_day))} aria-pressed={dayEdit.preset === hours}
                  className={button + ' aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-700'}
                  onClick={() => setDayEdit({ ...dayEdit, preset: hours, end: attendancePresetEnd(dayEdit.start, hours) })}>
                  {hours === 4 ? tr('4 小时', '4 hodiny') : tr('8 小时', '8 hodín')}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm">{tr('上班时间', 'Začiatok práce')}
                <input type="time" required className={field} value={dayEdit.start} disabled={busy || dayOutdated}
                  onChange={event => {
                    const start = event.target.value;
                    setDayEdit({ ...dayEdit, start, end: dayEdit.preset ? attendancePresetEnd(start, dayEdit.preset) : dayEdit.end });
                  }} />
              </label>
              <label className="text-sm">{tr('下班时间', 'Koniec práce')}
                <input type="time" required className={field} value={dayEdit.end} disabled={busy || dayOutdated}
                  onChange={event => setDayEdit({ ...dayEdit, end: event.target.value, preset: undefined })} />
              </label>
            </div>
            {dayEdit.start && !dayEdit.end && dayEdit.preset && <p className="text-sm text-rose-700">
              {tr('下班时间跨到次日，请调整上班时间或手动填写当天的下班时间。', 'Koniec vychádza na ďalší deň. Upravte začiatok alebo zadajte koniec v ten istý deň.')}
            </p>}
            {dayEdit.start && dayEdit.end > dayEdit.start &&
              <p className="text-sm">{tr('计入工时', 'Započítaný pracovný čas')} · {attendanceWorkMinutes(dayEdit.start, dayEdit.end)} {tr('分钟', 'min')}</p>}
          </>}
          {workConflicts && <p role="alert" className="text-sm text-rose-700">
            {tr('上班时间与请假冲突，半天请假当天最多计 4 小时工时',
              'Pracovný čas sa prekrýva s neprítomnosťou alebo pri pol dni voľna presahuje 4 hodiny.')}
          </p>}
          {dayError && <p role="alert" className="text-sm text-rose-700">{dayError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => setDayEdit(null)}>{tr('取消', 'Zrušiť')}</button>
            <button type="submit" className={button + ' bg-indigo-600 text-white'}
              disabled={busy || dayOutdated || !dayChanged || workConflicts || (requiresTimes && (!dayEdit.start || dayEdit.end <= dayEdit.start))}>
              {dayEdit.backfill ? tr('保存补签', 'Uložiť doplnenie') : dayEdit.conflicts ? tr('确认保留所选记录', 'Potvrdiť vybraný záznam') : tr('确认修改', 'Potvrdiť zmenu')}
            </button>
          </div>
        </form>
      </dialog>}
      <dialog ref={approvalDialogRef} aria-labelledby="leave-approval-title"
        className="m-auto max-h-[85dvh] w-[min(94vw,36rem)] overflow-auto rounded-xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
        onCancel={event => { event.preventDefault(); if (!busy) closeApprovals(); }}>
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 id="leave-approval-title" className="font-bold">{tr('请假审批', 'Schvaľovanie neprítomnosti')}</h3>
            <button type="button" className={button} disabled={busy} onClick={closeApprovals}>{tr('关闭', 'Zavrieť')}</button>
          </div>
          {approvalError && <p role="alert" className="text-sm text-rose-700">{approvalError}</p>}
          {error && !data && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          {!error && !data && <p role="status">{tr('正在加载…', 'Načítava sa…')}</p>}
          {editing?.id ? leaveForm : <>
            {data && !data.rows.length && <p>{tr('本月没有请假记录','V tomto mesiaci nie sú záznamy.')}</p>}
            <ul className="divide-y divide-slate-100">
              {data?.rows.map(row=><li className="flex flex-wrap items-center justify-between gap-2 py-3" key={String(Boolean(row.legacy))+row.id}>
                <div className="text-sm"><strong>{row.employee_name} · {kindLabel(row.kind)}
                  {row.half_day && ` · ${leaveHalfLabels[lang][row.half_day]} (${tr('0.5 天', '0,5 dňa')})`}</strong>
                  <p>{dateLabel(row.start_date)} – {row.end_date ? dateLabel(row.end_date) : tr('进行中','Prebieha')}{row.start_time && ' · '+row.start_time+'–'+row.end_time}</p>
                  <p className="text-xs text-slate-600">{statusLabel(row.status)}{row.legacy && ' · '+tr('历史记录','Starší záznam')}
                    {row.kind==='sick' && !row.legacy && ' · '+(row.verified ? tr('凭证已核对','Doklad skontrolovaný') : tr('凭证待核对','Doklad na kontrolu'))}
                    {row.expected_end && ' · '+tr('预计','Predpoklad')+' '+dateLabel(row.expected_end)}</p>
                </div>
                {!row.legacy && <div className="flex flex-wrap gap-1">
                  {canEditAttendance && row.status!=='void' && <button type="button" className={button} disabled={busy} onClick={()=>open(row)}>{tr('修改','Upraviť')}</button>}
                  {row.status==='draft' && <button type="button" className={button} disabled={busy} onClick={()=>change(row,'confirm')}>{tr('批准','Schváliť')}</button>}
                  {row.status!=='void' && <button type="button" className={button} disabled={busy} onClick={()=>change(row,'void')}>{tr('作废','Stornovať')}</button>}
                  <button type="button" className={button} disabled={busy} onClick={()=>void run(async()=>setHistory(await apiCall<Audit[]>(endpoint+'/'+row.id+'/history')), setApprovalError)}>{tr('变更记录','História')}</button>
                </div>}
              </li>)}
            </ul>
            {history && <div className="rounded-lg border border-slate-200 p-3 text-sm">
              <button type="button" className={button} onClick={()=>setHistory(null)}>{tr('关闭历史','Zavrieť históriu')}</button>
              <ul className="mt-2 space-y-2">{history.map((h,i)=>{
                const current=JSON.parse(h.current) as LeaveEntry;
                const previous=h.previous ? JSON.parse(h.previous) as LeaveEntry : null;
                const describe=(r:LeaveEntry)=>[r.employee_name,kindLabel(r.kind),dateLabel(r.start_date)+' – '+dateLabel(r.end_date),
                  r.start_time && r.start_time+'–'+r.end_time,r.expected_end && tr('预计','Predpoklad')+' '+dateLabel(r.expected_end),
                  statusLabel(r.status),r.kind==='sick' && (r.verified?tr('凭证已核对','Doklad skontrolovaný'):tr('凭证待核对','Doklad na kontrolu'))].filter(Boolean).join(' · ');
                return <li key={i}>{new Date(h.changed_at).toLocaleString(lang==='zh'?'zh-CN':'sk-SK')} · {tr('操作人','Používateľ')} #{h.actor_id}
                  <p>{previous && describe(previous)+' → '}{describe(current)}</p></li>;
              })}</ul>
            </div>}
          </>}
        </div>
      </dialog>
    </section>
  );
}
