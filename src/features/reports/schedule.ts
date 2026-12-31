import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import type { ReportRevisionRecord, WorkspaceDraft } from '../../domain/workspace/types';
import type { FinancialReport, HistoryPoint, ReportType } from '../../types';
import { isDateString, pad2 } from '../../utils/date';
import { canonicalWeeklyPeriod, isoWeekOfDate, isValidIsoWeek, parseWeeklyPeriodKey } from '../../utils/isoWeek';

export const REPORT_TYPES = ['weekly', 'monthly', 'yearly'] as const;
export const SCHEDULE_ZONE = 'Asia/Shanghai';
const DAY = 86_400_000;
const FIRST_RUN_LIMIT = 12;

export interface ScheduleTarget {
  reportType: ReportType;
  periodKey: string;
  startDate: string;
  endDate: string;
  dueAt: string;
}

export interface ScheduleItem extends ScheduleTarget {
  ledgerId: string;
  cutoffAt: string;
  exists: boolean;
  action: 'check' | 'skip' | 'pending' | 'review';
  reason: string;
  canApprove?: boolean;
}

export interface ScheduleInput {
  ledgerId: string;
  nowIso: string;
  enabled: Record<ReportType, boolean>;
  history: readonly HistoryPoint[];
  reports: readonly FinancialReport[];
  lastCheckedAt?: Partial<Record<ReportType, string>>;
  excludedKeys?: readonly string[];
  draftKeys?: readonly string[];
  pendingKeys?: readonly string[];
  reviewKeys?: readonly string[];
  approvedKeys?: readonly string[];
  timezone?: string;
}

const dateAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const shift = (date: string, days: number) => dateAt(Date.parse(date) + days * DAY);
const shanghai = (local: string) => fromZonedTime(local, SCHEDULE_ZONE).toISOString();

// Calendar operations use date-only UTC values. Convert a wall time to an instant only at the boundary.
function periodAt(reportType: ReportType, date: string): ScheduleTarget {
  if (reportType === 'weekly') {
    const identity = isoWeekOfDate(date);
    if (!identity) throw new Error('无法识别周报周期');
    const { periodKey, startDate, endDate } = canonicalWeeklyPeriod(identity);
    return { reportType, periodKey, startDate, endDate, dueAt: shanghai(endDate + 'T23:00:00') };
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const annual = reportType === 'yearly';
  const startDate = date.slice(0, annual ? 4 : 7) + (annual ? '-01-01' : '-01');
  const following = dateAt(annual ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1));
  return {
    reportType, periodKey: reportType + ':' + date.slice(0, annual ? 4 : 7),
    startDate, endDate: shift(following, -1), dueAt: shanghai(following + 'T08:00:00'),
  };
}

const previous = (target: ScheduleTarget) => periodAt(target.reportType, shift(target.startDate, -1));

export function nextScheduleTarget(type: ReportType, nowIso: string): ScheduleTarget {
  const now = Date.parse(nowIso);
  const current = periodAt(type, formatInTimeZone(now, SCHEDULE_ZONE, 'yyyy-MM-dd'));
  if (type !== 'weekly') {
    const last = previous(current);
    if (Date.parse(last.dueAt) > now) return last;
  }
  return Date.parse(current.dueAt) > now ? current : periodAt(type, shift(current.endDate, 1));
}

function canonicalKey(key: string | undefined): string | undefined {
  if (!key) return;
  const week = parseWeeklyPeriodKey(key);
  if (week) return canonicalWeeklyPeriod(week).periodKey;
  if (/^monthly:[1-9]\d{3}-(0[1-9]|1[012])$|^yearly:[1-9]\d{3}$/.test(key)) return key;
}

function targetForKey(key: string): ScheduleTarget | undefined {
  const normalized = canonicalKey(key);
  if (!normalized) return;
  const week = parseWeeklyPeriodKey(normalized);
  if (week) return periodAt('weekly', canonicalWeeklyPeriod(week).endDate);
  return normalized.startsWith('monthly:')
    ? periodAt('monthly', normalized.slice(8) + '-01')
    : periodAt('yearly', normalized.slice(7) + '-01-01');
}

// Keep all plausible identities to freeze conflicting keys. User-defined titles never identify a period.
function identities(report: FinancialReport): string[] {
  const keys = new Set<string>();
  const explicit = canonicalKey(report.periodKey);
  if (explicit) keys.add(explicit);
  const { reportType, isoWeekYear, isoWeek } = report;
  if (reportType === 'weekly' && isoWeekYear && isoWeek && isValidIsoWeek(isoWeekYear, isoWeek)) {
    keys.add(canonicalWeeklyPeriod({ isoWeekYear, isoWeek }).periodKey);
  }
  const date = isDateString(report.endDate) ? report.endDate : report.startDate;
  if (isDateString(date)) {
    if (reportType === 'weekly') {
      const week = isoWeekOfDate(date);
      if (week) keys.add(canonicalWeeklyPeriod(week).periodKey);
    } else if (reportType === 'monthly') keys.add('monthly:' + date.slice(0, 7));
    else if (reportType === 'yearly') keys.add('yearly:' + date.slice(0, 4));
  }
  return [...keys];
}

export function scheduleReportKey(report: FinancialReport): string | undefined {
  return identities(report)[0];
}

export { identities as scheduleReportKeys, targetForKey as scheduleTargetForKey };

// A deletion can reuse a snapshot already saved by an earlier revision. A vanished period is
// protected even when the deduplicated revision has no explicit "deleted" action.
export function scheduleExcludedKeys(revisions: readonly ReportRevisionRecord[], reports?: readonly FinancialReport[]): string[] {
  const present = reports && new Set(reports.flatMap(identities));
  const excluded = new Set<string>();
  for (const revision of revisions) {
    for (const key of identities(revision.snapshot as unknown as FinancialReport)) {
      if (revision.action === 'deleted' || (present && !present.has(key))) excluded.add(key);
    }
  }
  return [...excluded];
}

const liveDrafts = new Set<{ ledgerId: string; key: string }>();

/** A generation preview is not a persisted workspace draft. Hold it until save, discard or unmount. */
export function registerReportDraft(ledgerId: string, key: string) {
  const entry = { ledgerId, key };
  liveDrafts.add(entry);
  return () => { liveDrafts.delete(entry); };
}

export function scheduleDraftKeys(ledgerId: string, reports: readonly FinancialReport[], drafts: readonly WorkspaceDraft[]): string[] {
  const keys = new Set<string>();
  for (const entry of liveDrafts) if (entry.ledgerId === ledgerId) keys.add(entry.key);
  for (const draft of drafts) {
    if (draft.kind !== 'report-edit' || draft.ledgerId !== ledgerId) continue;
    const report = reports.find(r => r.id === draft.targetId);
    if (!report) {
      keys.add(canonicalKey(draft.targetId) ?? '*');
      continue;
    }
    for (const key of identities(report)) keys.add(key);
    const { periodYear: year, periodWeek: week, periodMonth: month } = draft.payload;
    if (typeof year !== 'number' || !Number.isInteger(year)) continue;
    if (report.reportType === 'weekly' && typeof week === 'number' && isValidIsoWeek(year, week)) {
      keys.add(canonicalWeeklyPeriod({ isoWeekYear: year, isoWeek: week }).periodKey);
    } else if (report.reportType === 'monthly' && typeof month === 'number') keys.add('monthly:' + year + '-' + pad2(month));
    else if (report.reportType === 'yearly') keys.add('yearly:' + year);
  }
  return [...keys];
}

export function nextRetryAt(attempts: number, nowIso: string): string | undefined {
  const minutes = [1, 5, 30][attempts - 1];
  return minutes ? new Date(Date.parse(nowIso) + minutes * 60_000).toISOString() : undefined;
}

function collectTargets(input: ScheduleInput, firstDate: string | undefined, now: number) {
  const targets = new Map<string, ScheduleTarget>();
  const latestKeys = new Set<string>();
  for (const reportType of REPORT_TYPES) {
    if (!input.enabled[reportType]) continue;
    const cursor = input.lastCheckedAt?.[reportType];
    const after = cursor ? Date.parse(cursor) : undefined;
    if (after !== undefined && (!Number.isFinite(after) || after > now)) continue;
    let target = previous(nextScheduleTarget(reportType, input.nowIso));
    latestKeys.add(target.periodKey);
    // A month/year due at 08:00 may cover a period ending before the last check.
    // Only the first scan uses a historical boundary. Later scans compare due instants.
    while (after !== undefined ? Date.parse(target.dueAt) > after : !firstDate || target.endDate >= firstDate) {
      targets.set(target.periodKey, target);
      if (after === undefined && !firstDate) break;
      target = previous(target);
    }
  }
  for (const key of new Set([...(input.pendingKeys ?? []), ...(input.reviewKeys ?? []), ...(input.approvedKeys ?? [])])) {
    if (targets.has(key)) continue;
    const target = targetForKey(key);
    if (!target || !input.enabled[target.reportType] || Date.parse(target.dueAt) > now) continue;
    const last = input.lastCheckedAt?.[target.reportType];
    if (!last || Date.parse(last) <= now) targets.set(target.periodKey, target);
  }
  const ordered = [...targets.values()].sort((a, b) =>
    Date.parse(a.dueAt) - Date.parse(b.dueAt) || REPORT_TYPES.indexOf(a.reportType) - REPORT_TYPES.indexOf(b.reportType));
  return { ordered, latestKeys };
}

export function planSchedule(input: ScheduleInput): ScheduleItem[] {
  const now = Date.parse(input.nowIso);
  if (!Number.isFinite(now) || !input.ledgerId) throw new Error('请核对账本和检查时间');
  const today = formatInTimeZone(now, SCHEDULE_ZONE, 'yyyy-MM-dd');
  let firstDate: string | undefined;
  const observe = (date: string) => {
    if (isDateString(date) && date <= today && date >= '1000-01-01' && (!firstDate || date < firstDate)) firstDate = date;
  };
  for (const point of input.history) if (Number.isFinite(point.totalAmount)) observe(point.date);
  const occupied = new Set<string>();
  const conflicts = new Set<string>();
  const ambiguous = new Set<ReportType>();
  for (const report of input.reports) {
    // Use the end of a recorded period, never the previous December's Monday of ISO week 1.
    observe(report.endDate);
    const keys = identities(report);
    if (!keys.length) ambiguous.add(report.reportType);
    for (const key of keys) {
      if (keys.length > 1 || occupied.has(key) || !key.startsWith(report.reportType + ':')) conflicts.add(key);
      occupied.add(key);
    }
  }

  const { ordered, latestKeys } = collectTargets(input, firstDate, now);
  const excluded = new Set(input.excludedKeys);
  const drafts = new Set(input.draftKeys);
  const review = new Set(input.reviewKeys);
  const approved = new Set(input.approvedKeys);
  const largeScan = ordered.filter(t => !input.lastCheckedAt?.[t.reportType]
    && !occupied.has(t.periodKey) && !excluded.has(t.periodKey)).length > FIRST_RUN_LIMIT;
  const zoneConflict = input.timezone && ![SCHEDULE_ZONE, 'China Standard Time', 'Asia/Chongqing', 'Asia/Chungking'].includes(input.timezone);

  return ordered.map(target => {
    const { reportType, periodKey } = target;
    const due = Date.parse(target.dueAt);
    const cutoffAt = reportType === 'weekly' ? new Date(Math.min(now, due + 59_999)).toISOString()
      : shanghai(target.endDate + 'T23:59:59.999');
    const exists = occupied.has(periodKey);
    const base = { ...target, ledgerId: input.ledgerId, cutoffAt, exists };
    if (conflicts.has(periodKey)) return { ...base, action: 'review', reason: '周期标识冲突或重复，请核对原报告' };
    if (exists) return { ...base, action: 'skip', reason: '已有报告，保留原件和修订' };
    if (excluded.has(periodKey)) return { ...base, action: 'review', reason: '曾删除、移出或排除该周期，请手工核对' };
    // The cursor advances even when a temporary blocker prevents a first scan. Preserve
    // the approval requirement across those checks, including a blocked approval attempt.
    const historical = !input.lastCheckedAt?.[reportType] && !latestKeys.has(periodKey);
    const needsApproval = review.has(periodKey) || (largeScan && historical);
    const blocked = (reason: string): ScheduleItem => ({
      ...base, action: 'review', canApprove: needsApproval,
      reason: needsApproval ? reason + '，解决后仍需逐期确认' : reason,
    });
    if (ambiguous.has(reportType)) return blocked('同类报告的周期不明，请先核对');
    if (zoneConflict) return blocked('业务时区与北京时间不一致，请核对时区设置');
    if (!firstDate && (reportType !== 'weekly' || now >= due + 60_000)) {
      return blocked('缺少可靠历史起点，请核对账本最早记录');
    }
    if (needsApproval && !approved.has(periodKey)) {
      return { ...base, action: 'review', canApprove: true, reason: '历史缺口需确认，勾选要补查的周期' };
    }
    if (drafts.has(periodKey) || drafts.has(reportType + ':*') || drafts.has('*')) {
      return { ...base, action: 'pending', reason: '等待手工报告保存或放弃草稿' };
    }
    return { ...base, action: 'check', reason: '周期已到期，需核对取数依据' };
  });
}
