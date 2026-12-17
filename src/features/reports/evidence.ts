import type { FinancialReport, HistoryPoint, ReportVerificationEvidence } from '../../types';
import { canonicalJson } from '../../utils/canonicalHash';
import { totalAssets } from '../../utils/channels';
import { round2 } from '../../utils/money';

export type { ReportVerificationEvidence } from '../../types';

export type EvidencedReport = FinancialReport & { verificationEvidence?: ReportVerificationEvidence };

/** Evidence is tied to the exact financial inputs; a source label is never evidence. */
export function reportFacts(report: FinancialReport): string {
  return JSON.stringify({
    period: [report.reportType, report.startDate, report.endDate],
    dataAsOf: report.dataAsOf,
    total: report.totalAmount,
    previous: report.previousTotalAmount,
    channels: report.channels,
    stats: [report.weeklyMax, report.weeklyMin, report.weeklyAvg, report.monthlyMax, report.monthlyMin, report.monthlyAvg, report.yearlyMax, report.yearlyMin, report.yearlyAvg],
  });
}

export function matchesReportSnapshot(report: FinancialReport, point: HistoryPoint): boolean {
  return Number.isFinite(report.totalAmount) && Number.isFinite(point.totalAmount)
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
  return !!evidence && evidence.kind === 'snapshot-reconciliation' && evidence.facts === reportFacts(report)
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
  if (!['normal', 'historical-backfill'].includes(report.generationSource ?? 'normal')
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
    endDate: report.dataAsOf,
  };
}
