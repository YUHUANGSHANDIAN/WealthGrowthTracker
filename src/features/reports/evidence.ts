import type { FinancialReport, HistoryPoint, ReportVerificationEvidence } from '../../types';
import { canonicalJson } from '../../utils/canonicalHash';
import { totalAssets } from '../../utils/channels';
import { round2 } from '../../utils/money';

export type { ReportVerificationEvidence } from '../../types';

export type EvidencedReport = FinancialReport & { verificationEvidence?: ReportVerificationEvidence };

/** Legacy report-derived breakdowns cannot independently corroborate their source. */
export function estimatedComposition(point: HistoryPoint): boolean {
  return point.compositionSource === 'estimated'
    || (point.source === 'historical-backfill' && point.compositionSource !== 'observed');
}

export function isCarriedReport(report: FinancialReport): boolean {
  return report.automaticSource?.kind === 'carry-forward' || Boolean(report.dataAsOf && report.dataAsOf < report.startDate);
}

function canReconcile(report: FinancialReport, history?: readonly HistoryPoint[]): boolean {
  const source = report.automaticSource;
  if (isCarriedReport(report) || !report.dataAsOf || report.dataAsOf > report.endDate) return false;
  if (!source) return true;
  if (source.kind !== 'history' || source.composition !== 'observed'
    || !source.baselineDate || source.baselineDate >= report.startDate) return false;
  if (!history) return true;
  const opening = history.filter((p) => p.date === source.baselineDate);
  return opening.length === 1 && opening[0]?.totalAmount === report.previousTotalAmount;
}

/** Evidence is tied to the exact financial inputs; a source label is never evidence. */
export function reportFacts(report: FinancialReport): string {
  return JSON.stringify({
    period: [report.reportType, report.startDate, report.endDate],
    dataAsOf: report.dataAsOf,
    automaticSource: report.automaticSource,
    total: report.totalAmount,
    previous: report.previousTotalAmount,
    channels: report.channels,
    stats: [report.weeklyMax, report.weeklyMin, report.weeklyAvg, report.monthlyMax, report.monthlyMin, report.monthlyAvg, report.yearlyMax, report.yearlyMin, report.yearlyAvg],
  });
}

export function matchesReportSnapshot(report: FinancialReport, point: HistoryPoint): boolean {
  return !estimatedComposition(point) && point.linkedReportId !== report.id
    && Number.isFinite(report.totalAmount) && Number.isFinite(point.totalAmount)
    && Math.abs(point.totalAmount - report.totalAmount) < 0.005
    && Boolean(report.channels?.length)
    && canonicalJson(point.channels ?? []) === canonicalJson(report.channels);
}

export function reportSnapshotOutcome(report: FinancialReport, history: readonly HistoryPoint[]): 'matched' | 'missing' | 'conflict' {
  if (!report.dataAsOf) return 'missing';
  const observations = history.filter((point) => point.date === report.dataAsOf);
  if (observations.length === 0) return 'missing';
  return observations.every((point) => matchesReportSnapshot(report, point)) ? 'matched' : 'conflict';
}

export function hasValidReportEvidence(report: FinancialReport, history?: readonly HistoryPoint[]): boolean {
  const evidence = (report as EvidencedReport).verificationEvidence;
  return canReconcile(report, history) && !!evidence && evidence.kind === 'snapshot-reconciliation' && evidence.facts === reportFacts(report)
    && (!report.automaticSource || evidence.baselineDate === report.automaticSource.baselineDate)
    && evidence.endDate === report.dataAsOf && !!report.channels
    && round2(totalAssets(report.channels)) === round2(report.totalAmount)
    && Number.isFinite(report.previousTotalAmount)
    && (history === undefined || reportSnapshotOutcome(report, history) === 'matched');
}

/**
 * Reconcile only reports whose stored facts are complete and internally consistent.
 * The evidence records the exact canonical facts, not merely their source label.
 */
export function buildReportVerificationEvidence(
  report: FinancialReport,
  history: readonly HistoryPoint[],
  checkedAt?: string,
): ReportVerificationEvidence | null {
  if (!canReconcile(report, history) || !['normal', 'historical-backfill'].includes(report.generationSource ?? 'normal')
    || !report.dataAsOf
    || !report.channels
    || report.channels.length === 0
    || !Number.isFinite(report.previousTotalAmount)
    || round2(totalAssets(report.channels)) !== round2(report.totalAmount)
    || reportSnapshotOutcome(report, history) !== 'matched') {
    return null;
  }
  return {
    kind: 'snapshot-reconciliation',
    checkedAt: checkedAt ?? report.updatedAt ?? report.generatedAt ?? report.createdAt ?? report.dataAsOf,
    facts: reportFacts(report),
    ...(report.automaticSource?.baselineDate ? { baselineDate: report.automaticSource.baselineDate } : {}),
    endDate: report.dataAsOf,
  };
}
