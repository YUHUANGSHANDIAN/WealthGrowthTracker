import type { FinancialReport } from '../../types';
import { hasValidReportEvidence } from './evidence';

export function reportDates(report: FinancialReport) {
  const verified = report.integrityStatus === 'verified' && hasValidReportEvidence(report);
  return {
    startDate: report.startDate,
    endDate: report.endDate,
    dataAsOf: report.dataAsOf ?? '',
    periodAnchor: report.periodDateProvenance?.anchorDate ?? '',
    generatedAt: report.generatedAt ?? report.createdAt,
    updatedAt: report.updatedAt ?? '',
    integrity: verified ? '已验证' : report.integrityStatus === 'reconstructed' ? '重建' : '待核对',
    evidence: verified ? '快照核对通过'
      : report.verificationReview?.outcome === 'snapshot-conflict' ? '同日快照冲突' : '缺少可核实快照证据',
  };
}

export function reportDateSummary(report: FinancialReport): string {
  const dates = reportDates(report);
  return [
    `数据截至 ${dates.dataAsOf || '未知'}`,
    ...(dates.periodAnchor ? [`周期日期（推断） ${dates.periodAnchor}`] : []),
    dates.integrity,
  ].join(' · ');
}
