export const DEFAULT_ATTENDANCE_START = '08:30';
export const DEFAULT_ATTENDANCE_END = '17:00';
const BREAK_MINUTES = 30;

const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export type LeaveHalf = 'am' | 'pm';
export const halfLeaveTimes = {
  am: { start_time: DEFAULT_ATTENDANCE_START, end_time: '12:30' },
  pm: { start_time: '13:00', end_time: DEFAULT_ATTENDANCE_END },
} as const;
export const halfShiftStart = { am: halfLeaveTimes.am.end_time, pm: DEFAULT_ATTENDANCE_START } as const;

export type AttendancePeriod = { start_time: string | null; end_time: string | null };
export type LeavePeriod = AttendancePeriod & { half_day?: LeaveHalf | null };

export function attendancePeriodsOverlap(first: AttendancePeriod, second: AttendancePeriod): boolean {
  return !first.start_time || !first.end_time || !second.start_time || !second.end_time ||
    (first.start_time < second.end_time && second.start_time < first.end_time);
}

export function fullDayCoveredByLeave(leaves: LeavePeriod[]): boolean {
  return leaves.some(leave => !leave.start_time || !leave.end_time) ||
    (leaves.some(leave => leave.half_day === 'am') && leaves.some(leave => leave.half_day === 'pm'));
}

export function attendanceConflictsWithLeave(work: AttendancePeriod, leaves: LeavePeriod[]): boolean {
  return fullDayCoveredByLeave(leaves) || leaves.some(leave =>
    attendancePeriodsOverlap(work, leave) || Boolean(leave.half_day && work.start_time && work.end_time &&
      attendanceWorkMinutes(work.start_time, work.end_time) > 240));
}

export function hasAttendanceConflict(work: AttendancePeriod | undefined, leaves: LeavePeriod[]): boolean {
  return Boolean(work && attendanceConflictsWithLeave(work, leaves)) ||
    leaves.some((leave, index) => leaves.slice(index + 1).some(other => attendancePeriodsOverlap(leave, other)));
}

export function attendancePresetEnd(start: string, hours: 4 | 8): string {
  if (!start) return '';
  const end = clockMinutes(start) + hours * 60 + BREAK_MINUTES;
  if (end >= 24 * 60) return '';
  return [Math.floor(end / 60), end % 60].map(value => String(value).padStart(2, '0')).join(':');
}

export function attendanceWorkMinutes(start: string, end: string): number {
  return Math.max(0, clockMinutes(end) - clockMinutes(start) - BREAK_MINUTES);
}
