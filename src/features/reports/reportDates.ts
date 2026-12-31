import type { FinancialReport, HistoryPoint } from '../../types';
import { hasValidReportEvidence, isCarriedReport } from './evidence';

export function reportSourceLabel(report: FinancialReport): string {
  const source = report.automaticSource;
  if (!source) return isCarriedReport(report) ? '沿用上期' : '';
  const label = {
    'saved-channels': '自动补报 · 已保存渠道',
    history: '自动补报 · 历史记录',
    'carry-forward': '沿用上期',
    'year-reports': source.contributors?.length ? `汇总年内 ${source.contributors.length} 份报告` : '年内报告汇总',
  }[source.kind];
  return label + (source.composition === 'estimated' ? ' · 渠道比例估算'
    : source.composition === 'missing' ? ' · 仅有总额' : '');
}

/** Only graph dates actually covered by this report. Do not present a later balance as its endpoint. */
export function reportTrend(report: FinancialReport, history: readonly HistoryPoint[]) {
  if (isCarriedReport(report) || report.automaticSource?.kind === 'year-reports') return [];
  const limit = report.dataAsOf ?? report.endDate;
  return history.filter((p) => p.date >= report.startDate && p.date <= limit
    && (p.date !== report.dataAsOf || (report.automaticSource?.kind !== 'saved-channels' && p.totalAmount === report.totalAmount)))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((p) => ({ date: p.date, value: p.totalAmount }));
}

export function reportDates(report: FinancialReport) {
  const verified = report.integrityStatus === 'verified' && hasValidReportEvidence(report);
  return {
    startDate: report.startDate,
    endDate: report.endDate,
    dataAsOf: report.dataAsOf ?? '',
    periodAnchor: report.periodDateProvenance?.anchorDate ?? '',
    source: reportSourceLabel(report),
    observedAt: report.automaticSource?.observedAt ?? '',
    dueAt: report.automaticSource?.dueAt ?? '',
    generatedAt: report.generatedAt ?? report.createdAt,
    updatedAt: report.updatedAt ?? '',
    integrity: verified ? '已验证' : report.integrityStatus === 'reconstructed' ? '重建' : '待核对',
    evidence: verified ? '快照核对通过'
      : isCarriedReport(report) ? '上期数据，本期无实测'
      : report.automaticSource?.composition === 'estimated' ? '估算渠道不能作为核验依据'
      : report.automaticSource?.kind === 'saved-channels' ? '只读渠道，未新增日快照'
      : report.verificationReview?.outcome === 'snapshot-conflict' ? '同日快照冲突' : '缺少可核实快照证据',
  };
}

export function reportDateSummary(report: FinancialReport): string {
  const dates = reportDates(report);
  const time = Date.parse(dates.observedAt);
  const clock = Number.isFinite(time) ? new Date(time + 8 * 3_600_000).toISOString().slice(11, 16) : '';
  return [
    ...(dates.source ? [dates.source] : []),
    `${isCarriedReport(report) ? '原数据截至' : '数据截至'} ${dates.dataAsOf || '未知'}${clock ? ' ' + clock + ' 北京时间' : ''}`,
    ...(dates.periodAnchor ? [`周期日期（推断） ${dates.periodAnchor}`] : []),
    dates.integrity,
  ].join(' · ');
}
