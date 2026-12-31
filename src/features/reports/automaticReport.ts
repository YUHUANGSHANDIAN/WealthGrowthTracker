import type { AutomaticReportSource, FinancialReport, HistoryPoint, ReportSourceReference } from '../../types';
import { canonicalJson } from '../../utils/canonicalHash';
import { totalAssets } from '../../utils/channels';
import { isDateString } from '../../utils/date';
import { historyCoverage } from '../history/historyView';
import { estimatedComposition, hasValidReportEvidence, isCarriedReport } from './evidence';
import { generateReport } from './generate';
import { scheduleReportKey, scheduleReportKeys, scheduleTargetForKey, type ScheduleTarget } from './schedule';
import type { ReportTransactionState } from './transaction';

type Selection = {
  point: HistoryPoint;
  source: AutomaticReportSource;
};
type Plan = { action: 'create'; report: FinancialReport; reason: string }
  | { action: 'pending' | 'skip'; reason: string };
const pending = (reason: string): Plan => ({ action: 'pending', reason });

/** updatedAt can be a later edit or a migration, never an inferred observation time. */
function observationTime(point: HistoryPoint): string | undefined {
  const time = point.timestamp;
  if (time === undefined || !Number.isFinite(new Date(time).valueOf())) return;
  const day = new Date(time + 8 * 3_600_000);
  if (Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === point.date) return new Date(time).toISOString();
}

function ref(report: FinancialReport): ReportSourceReference {
  return { id: report.id, revision: report.revision ?? 1, periodKey: scheduleReportKey(report)! };
}

function fromReport(report: FinancialReport, target: ScheduleTarget): Selection {
  const direct = ref(report);
  return {
    point: { date: report.dataAsOf!, totalAmount: report.totalAmount, channels: report.channels },
    source: {
      kind: target.reportType === 'yearly' ? 'year-reports' : 'carry-forward',
      dueAt: target.dueAt,
      composition: !report.channels?.length ? 'missing' : report.automaticSource?.composition === 'estimated' ? 'estimated' : 'reported',
      observedAt: report.automaticSource?.observedAt,
      direct, original: report.automaticSource?.original ?? direct,
    },
  };
}

/** Prior-period reports are reference material, never independent current-period observations. */
function reportSource(reports: FinancialReport[], target: ScheduleTarget): Selection | undefined {
  const annual = target.reportType === 'yearly';
  const eligible = reports.filter((r) => {
    if (!r.dataAsOf || !isDateString(r.dataAsOf) || r.dataAsOf > r.endDate || scheduleReportKeys(r).length !== 1
      || !Number.isFinite(r.totalAmount) || r.totalAmount < 0 || r.integrityStatus === 'needs-review'
      || (r.integrityStatus === 'verified' && !hasValidReportEvidence(r))
      || r.verificationReview?.outcome === 'snapshot-conflict') return false;
    if (annual) return r.reportType !== 'yearly' && !isCarriedReport(r)
      && r.dataAsOf >= target.startDate && r.dataAsOf <= target.endDate && r.endDate <= target.endDate;
    return r.reportType === target.reportType && r.endDate < target.startDate
      && (!isCarriedReport(r) || !!r.automaticSource?.original);
  });
  const order = annual ? 'dataAsOf' : 'endDate';
  eligible.sort((a, b) => b[order]!.localeCompare(a[order]!) || a.id.localeCompare(b.id));
  const latest = eligible[0];
  if (!latest) return;
  const facts = (r: FinancialReport) => canonicalJson([r.totalAmount, r.channels, r.dataAsOf]);
  if (eligible.some((r) => r[order] === latest[order] && facts(r) !== facts(latest))) return;
  const selection = fromReport(latest, target);
  // Annual balances are not additive. Keep all supporting report revisions, use the last balance.
  if (annual) selection.source.contributors = eligible.map(ref);
  return selection;
}

function observationSource(point: HistoryPoint, dueAt: string): Selection {
  return {
    point, source: {
      kind: 'history', dueAt, observedAt: observationTime(point),
      composition: !point.channels?.length ? 'missing' : estimatedComposition(point) ? 'estimated' : 'observed',
    },
  };
}

function savedChannels(s: ReportTransactionState, target: ScheduleTarget, nowIso: string): Selection {
  return {
    point: { date: target.endDate, totalAmount: totalAssets(s.channels), channels: s.channels },
    source: { kind: 'saved-channels', dueAt: target.dueAt, observedAt: nowIso, composition: 'observed' },
  };
}

function validTarget(target: ScheduleTarget): boolean {
  const { startDate, endDate, reportType, periodKey } = target;
  const expected = scheduleTargetForKey(periodKey);
  return !!expected && expected.reportType === reportType && expected.periodKey === periodKey
    && expected.startDate === startDate && expected.endDate === endDate && Date.parse(target.dueAt) === Date.parse(expected.dueAt);
}

/** Re-evaluate persisted facts inside the caller's maintenance lock. No history, repair or export write. */
export function automaticReportPlan(s: ReportTransactionState, target: ScheduleTarget, nowIso: string): Plan {
  const { reportType, periodKey, startDate, endDate, dueAt } = target;
  const now = Date.parse(nowIso);
  const due = Date.parse(dueAt);
  if (!validTarget(target) || !Number.isFinite(now) || now < due) return pending('周期无效或尚未到预定时间');
  const identities = s.reports.map(scheduleReportKeys);
  const occupied = identities.filter((keys) => keys.includes(periodKey));
  if (occupied.length > 1 || occupied.some((keys) => keys.length !== 1)) return pending('周期归属冲突，请先核对原报告');
  if (occupied.length) return { action: 'skip', reason: '已有该周期报告，保留原件' };
  const keys = identities.map((item) => item[0]);
  if (keys.includes(undefined) || new Set(keys).size !== keys.length
    || new Set(s.reports.map((r) => r.id)).size !== s.reports.length) return pending('报告身份冲突，请先核对');
  if (new Set(s.history.map((p) => p.date)).size !== s.history.length) return pending('同日存在多条快照，请先核对');

  const onTime = reportType === 'weekly' && now - due < 60_000;
  const cutoff = Math.min(now, due + 59_999);
  const history = s.history.filter((point) => {
    if (!isDateString(point.date) || point.date > endDate || !Number.isFinite(point.totalAmount) || point.totalAmount < 0) return false;
    if (point.date < startDate && point.channels?.length && historyCoverage(point).kind !== 'reconciled') return false;
    if (reportType !== 'weekly' || point.date !== endDate) return true;
    // A later replay cannot place an untimed Sunday observation before 23:00.
    const time = observationTime(point);
    return time ? Date.parse(time) <= cutoff : onTime;
  }).sort((a, b) => a.date.localeCompare(b.date));
  const end = history[history.length - 1];
  const opening = [...history].reverse().find((p) => p.date < startDate);
  const selection = onTime && s.channels.length ? savedChannels(s, target, nowIso)
    : end && end.date >= startDate ? observationSource(end, dueAt)
      : reportSource(s.reports, target);
  if (!selection) return pending('缺少可用的当期记录或可靠报告来源，等待补充或核对');
  const { point, source } = selection;
  const coverage = historyCoverage(point.channels?.length ? point : { ...point, channels: undefined });
  if (coverage.kind === 'inconsistent' || coverage.kind === 'invalid') return pending('来源金额或渠道构成冲突，请先核对');
  if (source.kind === 'carry-forward' && history.some((p) => p.date === point.date
    && (p.totalAmount !== point.totalAmount || (p.channels && point.channels
      && canonicalJson(p.channels) !== canonicalJson(point.channels))))) return pending('上期报告与历史记录冲突，待核对');
  if (opening && source.kind !== 'carry-forward') source.baselineDate = opening.date;
  // A live read may replace the last day only in the calculation. Never propose that day for storage.
  const observations = source.kind === 'saved-channels'
    ? [...history.filter((p) => p.date !== point.date), point] : history;
  const report = generateReport(observations, reportType, endDate, [], endDate, { point, source, generatedAt: nowIso });
  if (source.contributors) {
    report.weeklyReportsCount = source.contributors.filter((r) => r.periodKey.startsWith('weekly:')).length;
    report.monthlyReportsCount = source.contributors.filter((r) => r.periodKey.startsWith('monthly:')).length;
  }
  if (report.periodKey !== periodKey || s.reports.some((r) => r.id === report.id)) return pending('报告身份冲突');
  return { action: 'create', report, reason: source.kind === 'carry-forward' ? '无当期快照，沿用同类上期报告' : '补齐缺失周期' };
}
