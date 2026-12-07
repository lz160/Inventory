import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useIms } from '../../../context/ImsContext';
import { ImsApiError } from '../../../utils/imsApi';
import { leaveHalfLabels } from '../../../i18n/translations';
import { halfLeaveTimes, type LeaveHalf } from '../../../modules/finance/attendanceTime';

export type QuickLeaveKind = 'vacation' | 'sick';
type OccupiedReason = 'present' | QuickLeaveKind | 'other';
type Availability = { occupied: Record<string, OccupiedReason> };
const endpoint = '/api/leave-register/attendance';
const limit = 366;
const monthPattern = /^20\d\d-(0[1-9]|1[0-2])$/;
const occupiedTone: Record<OccupiedReason, string> = {
  present: 'bg-emerald-100 text-emerald-900',
  sick: 'bg-amber-100 text-amber-950',
  vacation: 'bg-rose-100 text-rose-900',
  other: 'bg-slate-200 text-slate-700',
};

export function QuickAttendanceLeave({ employee, kind, initialDate, onClose, onSaved }: {
  employee: { id: number; name: string };
  kind: QuickLeaveKind;
  initialDate: string;
  onClose: () => void;
  onSaved: (count: number) => void;
}) {
  const { lang, apiCall } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const [month, setMonth] = useState(initialDate.slice(0, 7));
  const [dates, setDates] = useState<string[]>([]);
  const [half, setHalf] = useState<LeaveHalf | ''>('');
  const [availability, setAvailability] = useState<Record<string, Availability['occupied']>>({});
  const [availabilityError, setAvailabilityError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef<AbortController | null>(null);
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1));
  const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset = (firstDay.getUTCDay() + 6) % 7;
  const weekdays = lang === 'zh' ? ['一','二','三','四','五','六','日'] : ['Po','Ut','St','Št','Pi','So','Ne'];
  const occupiedLabel: Record<OccupiedReason, string> = {
    present: tr('已签到', 'Zaevidovaná dochádzka'),
    sick: tr('已有病假', 'Evidovaná PN'),
    vacation: tr('已有年假', 'Evidovaná dovolenka'),
    other: tr('已有请假', 'Evidovaná neprítomnosť'),
  };
  const occupiedReason = (day: string) => availability[day.slice(0, 7)]?.[day];
  const hasOccupiedSelection = dates.some(occupiedReason);
  const availabilityUnavailable = loading || Boolean(availabilityError) || !availability[month];

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setAvailabilityError('');
    void apiCall<Availability>(`${endpoint}/${employee.id}/availability?month=${month}&halfDay=${half}`, { signal: request.signal })
      .then(result => {
        if (!request.signal.aborted) setAvailability(previous => ({ ...previous, [month]: result.occupied }));
      })
      .catch(error => {
        if (!request.signal.aborted) setAvailabilityError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [apiCall, employee.id, month, half, retry]);

  useEffect(() => () => { saving.current?.abort(); }, []);

  function changeMonth(value: string) {
    if (!monthPattern.test(value) || value === month) return;
    setLoading(true);
    setMonth(value);
  }

  const adjacentMonth = (delta: number) =>
    new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
  const previousMonth = adjacentMonth(-1);
  const nextMonth = adjacentMonth(1);

  function toggleDate(day: string) {
    setError('');
    setDates(previous => {
      if (previous.includes(day)) return previous.filter(date => date !== day);
      if (previous.length >= limit || occupiedReason(day)) return previous;
      return [...previous, day];
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving.current || !dates.length || availabilityUnavailable || hasOccupiedSelection) return;
    const request = new AbortController();
    saving.current = request;
    setBusy(true);
    setError('');
    try {
      const result = await apiCall<{ count: number }>(`${endpoint}/leave`, {
        method: 'POST',
        signal: request.signal,
        body: JSON.stringify({ employeeId: employee.id, kind, dates, halfDay: half }),
      });
      if (!request.signal.aborted) onSaved(half ? result.count / 2 : result.count);
    } catch (error) {
      if (request.signal.aborted) return;
      setError(error instanceof Error ? error.message : tr('提交失败', 'Odoslanie zlyhalo'));
      if (error instanceof ImsApiError && error.httpStatus === 409) {
        const conflictDate = /20\d\d-\d\d-\d\d/.exec(error.message)?.[0];
        if (conflictDate && dates.includes(conflictDate)) changeMonth(conflictDate.slice(0, 7));
        setRetry(value => value + 1);
      }
    } finally {
      saving.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const monthButton = 'grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50';
  return (
    <form onSubmit={submit} className="space-y-3">
      <header className="border-b border-slate-200 pb-3">
        <h3 className="text-lg font-bold text-slate-900">{kind === 'sick' ? tr('请病假', 'Nahlásiť PN') : tr('请年假', 'Požiadať o dovolenku')}</h3>
        <p className="mt-1 break-words font-semibold text-slate-800">{employee.name}</p>
      </header>
      <label className="block text-sm font-medium">{tr('请假时长', 'Rozsah neprítomnosti')}
        <select value={half} disabled={busy} onChange={event => {
          setHalf(event.target.value as LeaveHalf | '');
          setDates([]);
          setAvailability({});
          setLoading(true);
          setError('');
        }} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm">
          <option value="">{tr('全天', 'Celý deň')}</option>
          {(['am', 'pm'] as const).map(slot => <option key={slot} value={slot}>
            {leaveHalfLabels[lang][slot]} · {halfLeaveTimes[slot].start_time}–{halfLeaveTimes[slot].end_time}
          </option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-2">
        <button type="button" className={monthButton} aria-label={tr('上个月', 'Predchádzajúci mesiac')}
          disabled={busy || !monthPattern.test(previousMonth)} onClick={() => changeMonth(previousMonth)}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <input type="month" value={month} disabled={busy} aria-label={tr('月份', 'Mesiac')}
          min="2000-01" max="2099-12" onChange={event => changeMonth(event.target.value)}
          className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-base font-semibold text-slate-800" />
        <button type="button" className={monthButton} aria-label={tr('下个月', 'Nasledujúci mesiac')}
          disabled={busy || !monthPattern.test(nextMonth)} onClick={() => changeMonth(nextMonth)}>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>
      {loading && <p role="status" className="text-sm text-slate-600">{tr('正在查询本月考勤…', 'Načítava sa dochádzka za tento mesiac…')}</p>}
      {availabilityError && <div className="flex items-center justify-between gap-2">
        <p role="alert" className="text-sm text-rose-700">{availabilityError}</p>
        <button type="button" onClick={() => setRetry(value => value + 1)}
          className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-sm">{tr('重试', 'Skúsiť znova')}</button>
      </div>}
      <div className="grid grid-cols-7 gap-1" role="group" aria-label={tr('请假日期', 'Dni neprítomnosti')}>
        {weekdays.map(day => <span key={day} className="text-center text-xs text-slate-600">{day}</span>)}
        {Array.from({ length: offset }, (_, i) => <span key={i} />)}
        {Array.from({ length }, (_, i) => {
          const day = month + '-' + String(i + 1).padStart(2, '0');
          const selected = dates.includes(day);
          const reason = occupiedReason(day);
          const label = reason ? `${day} · ${occupiedLabel[reason]}` : day;
          const tone = reason ? `${occupiedTone[reason]} line-through` : selected
            ? 'border-indigo-500 bg-indigo-100 font-bold text-indigo-900'
            : 'border-slate-200 bg-white enabled:hover:border-indigo-400';
          return <button key={day} type="button"
            disabled={busy || availabilityUnavailable || Boolean(reason) || (!selected && dates.length >= limit)}
            aria-label={label} aria-pressed={selected} aria-current={day === initialDate ? 'date' : undefined}
            title={reason ? occupiedLabel[reason] : undefined}
            onClick={() => toggleDate(day)}
            className={`min-h-11 min-w-0 rounded-lg border px-0 text-base tabular-nums ${tone} ${day === initialDate ? 'font-bold underline' : ''}`}>
            {i + 1}
          </button>;
        })}
      </div>
      {Object.values(availability[month] ?? {}).length > 0 && (
        <div className="flex flex-wrap gap-2 text-xs">
          {[...new Set(Object.values(availability[month]))].map(reason =>
            <span key={reason} className={`rounded px-2 py-0.5 ${occupiedTone[reason]}`}>{occupiedLabel[reason]}</span>
          )}
        </div>
      )}
      <p aria-live="polite" className="text-sm font-semibold text-slate-800">
        {tr(`已选 ${half ? dates.length / 2 : dates.length} 天`, `Vybrané dni: ${(half ? dates.length / 2 : dates.length).toLocaleString('sk-SK')}`)}
      </p>
      {dates.length > 0 && <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
        {[...dates].sort().map(day => {
          const occupied = occupiedReason(day);
          return <button key={day} type="button" disabled={busy}
            aria-label={tr('移除 ', 'Odstrániť ') + day + (occupied ? ` · ${occupiedLabel[occupied]}` : '')}
            onClick={() => toggleDate(day)}
            className={`min-h-8 rounded px-2 py-1 text-xs ${occupied ? 'bg-rose-100 text-rose-900' : 'bg-indigo-100 text-indigo-900'}`}>{day} ×</button>;
        })}
      </div>}
      {hasOccupiedSelection && <p role="alert" className="text-sm text-rose-700">
        {tr('请移除与现有考勤冲突的日期后再提交。', 'Pred odoslaním odstráňte dni, ktoré sa prekrývajú s existujúcou dochádzkou.')}
      </p>}
      {dates.length === limit && <p className="text-xs text-slate-600">
        {tr(`每次最多提交 ${limit} 天。`, `Naraz môžete odoslať najviac ${limit} dní.`)}
      </p>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="sticky bottom-0 grid grid-cols-[1fr_2fr] gap-2 border-t border-slate-200 bg-white py-2">
        <button type="button" onClick={onClose} disabled={busy} className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm">
          {tr('取消', 'Zrušiť')}
        </button>
        <button type="submit" disabled={busy || !dates.length || availabilityUnavailable || hasOccupiedSelection}
          className="min-h-11 rounded-lg bg-indigo-700 px-2 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? tr('正在提交…', 'Odosiela sa…') : tr('提交申请', 'Odoslať žiadosť')}
        </button>
      </div>
    </form>
  );
}
