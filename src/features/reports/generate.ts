import type {
  AutomaticReportSource,
  Channel,
  FinancialReport,
  HistoryPoint,
  ReportType,
} from '../../types';
import { totalAssets } from '../../utils/channels';
import { round2, diffMoney } from '../../utils/money';
import { getLevelByAmount } from '../../constants/levels';
import { APP_VERSION } from '../../constants/version';
import {
  parseDateString,
  addDays,
  todayString,
  weekStart,
  weekEnd,
  monthStart,
  monthEnd,
  yearStart,
  yearEnd,
  isoWeekOfYear,
} from '../../utils/date';
import { randomId } from '../../utils/id';
import {
  buildChannelDetails,
  buildTitle,
  normalizeFinancialReport,
} from './normalize';

/** 报告时间范围。 */
export interface PeriodRange {
  startDate: string;
  endDate: string;
}

export function periodRange(reportType: ReportType, referenceDate: string): PeriodRange {
  switch (reportType) {
    case 'weekly':
      return { startDate: weekStart(referenceDate), endDate: weekEnd(referenceDate) };
    case 'monthly':
      return { startDate: monthStart(referenceDate), endDate: monthEnd(referenceDate) };
    case 'yearly':
      return { startDate: yearStart(referenceDate), endDate: yearEnd(referenceDate) };
  }
}

/** 报告标题（与旧版命名风格一致；周报使用 ISO 周年份 + ISO 周编号）。 */
export function reportTitle(reportType: ReportType, referenceDate: string): string {
  return buildTitle(reportType, referenceDate);
}

/** 某日期及之前最近一次总资产（不含渠道构成）。 */
export function assetAtDate(history: HistoryPoint[], date: string): number | null {
  const p = latestPointAtOrBefore(history, date);
  return p && Number.isFinite(p.totalAmount) ? p.totalAmount : null;
}

/** 某日期及之前最近的一条历史记录（含渠道快照，若存在）。 */
export function latestPointAtOrBefore(history: HistoryPoint[], date: string): HistoryPoint | null {
  if (history.length === 0) return null;
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  let candidate: HistoryPoint | null = null;
  for (const p of sorted) {
    if (p.date <= date) candidate = p;
    else break;
  }
  return candidate;
}

export { buildChannelDetails } from './normalize';

/**
 * 生成一份周/月/年财务报告（纯函数，可单测）。
 *
 * 准确性原则：
 * - 「当前周期」的期末总资产用当前渠道状态；「过去周期」用该周期末或之前最近一次
 *   HistoryPoint 的总资产作为期末快照。
 * - 渠道构成优先使用历史快照（HistoryPoint.channels）；旧版历史只有总资产、无渠道快照时，
 *   明确标记 channelSnapshotMissing，而非拿今天的数据冒充过去数据。
 */
export function generateReport(
  history: HistoryPoint[],
  reportType: ReportType,
  referenceDate: string,
  currentChannels: Channel[] = [],
  now: string = todayString(),
  automatic?: { source: AutomaticReportSource; point: HistoryPoint; generatedAt: string },
): FinancialReport {
  const { startDate, endDate } = periodRange(reportType, referenceDate);
  const isCurrentPeriod = !automatic && startDate <= now && now <= endDate;
  if (startDate > now) throw new Error('未来周期尚未发生，不能生成财务报告');

  const endPoint = automatic?.point ?? latestPointAtOrBefore(history, endDate);
  const carried = automatic?.source.kind === 'carry-forward';
  const startPoint = carried ? null : latestPointAtOrBefore(history, addDays(startDate, -1));

  if (!isCurrentPeriod && (!endPoint || !Number.isFinite(endPoint.totalAmount))) {
    throw new Error('缺少有效期末历史快照，无法生成报告');
  }

  let total: number;
  let endChannels: Channel[] | undefined;
  let channelSnapshotMissing = false;

  if (isCurrentPeriod) {
    total = totalAssets(currentChannels);
    endChannels = currentChannels;
  } else if (endPoint && endPoint.channels && endPoint.channels.length > 0) {
    total = endPoint.totalAmount;
    endChannels = endPoint.channels;
  } else if (endPoint) {
    total = endPoint.totalAmount;
    channelSnapshotMissing = true;
  } else {
    total = 0;
    channelSnapshotMissing = true;
  }

  const previous = startPoint && Number.isFinite(startPoint.totalAmount) ? startPoint.totalAmount : undefined;
  const change = previous === undefined ? 0 : diffMoney(total, previous);
  const changePercentage = previous !== undefined && previous > 0 ? round2((change / previous) * 100) : 0;

  const inPeriod = history.filter((p) => p.date >= startDate && p.date <= endDate);
  const amounts = inPeriod.map((p) => p.totalAmount);
  const max = amounts.length ? Math.max(...amounts) : total;
  const min = amounts.length ? Math.min(...amounts) : total;
  const avg = amounts.length ? round2(amounts.reduce((a, b) => a + b, 0) / amounts.length) : total;

  const channelDetails = endChannels ? buildChannelDetails(endChannels, total) : [];
  const topChannels = [...channelDetails]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map((c) => ({ name: c.name, emoji: c.emoji, amount: c.amount, percentage: c.percentage }));

  const level = getLevelByAmount(total);
  const d = parseDateString(referenceDate);
  const nowIso = automatic?.generatedAt ?? new Date().toISOString();
  const iso = isoWeekOfYear(referenceDate);

  const base = {
    id: randomId('report'),
    reportType,
    startDate,
    endDate,
    title: reportTitle(reportType, referenceDate),
    totalAmount: total,
    ...(previous !== undefined ? { previousTotalAmount: previous } : {}),
    baselineStatus: previous === undefined ? 'unknown' as const : 'known' as const,
    changeAmount: change,
    changePercentage,
    channelDetails,
    topChannels,
    wealthLevel: level.name,
    wealthLevelName: level.name,
    wealthLevelTheme: level.theme,
    wealthLevelColor: level.color,
    isArchived: false,
    createdAt: nowIso,
    generatedAt: nowIso,
    historyPointsCount: inPeriod.length,
    year: reportType === 'weekly' ? iso.year : d.getFullYear(),
    revision: 1,
    updatedAt: nowIso,
    sourceVersion: APP_VERSION,
    ...(isCurrentPeriod ? { dataAsOf: now } : endPoint ? { dataAsOf: endPoint.date } : {}),
    generationSource: automatic ? 'historical-backfill' as const : 'normal' as const,
    ...(automatic ? { automaticSource: automatic.source, integrityStatus: 'reconstructed' as const } : {}),
    ...(endChannels ? { channels: endChannels } : {}),
    ...(channelSnapshotMissing ? { channelSnapshotMissing: true } : {}),
  };

  let report: FinancialReport;
  switch (reportType) {
    case 'weekly':
      report = {
        ...base,
        weeklyChange: change,
        weeklyChangePercentage: changePercentage,
        ...(!carried ? { weeklyMax: max, weeklyMin: min, weeklyAvg: avg } : {}),
        weekNumber: iso.week,
        isoWeek: iso.week,
        isoWeekYear: iso.year,
      };
      break;
    case 'monthly':
      report = {
        ...base,
        monthlyChange: change,
        monthlyChangePercentage: changePercentage,
        ...(!carried ? { monthlyMax: max, monthlyMin: min, monthlyAvg: avg } : {}),
        monthNumber: d.getMonth() + 1,
      };
      break;
    case 'yearly':
      report = {
        ...base,
        yearlyChange: change,
        yearlyChangePercentage: changePercentage,
        ...(automatic?.source.kind !== 'year-reports' ? { yearlyMax: max, yearlyMin: min, yearlyAvg: avg } : {}),
      };
      break;
  }

  // 规范化：补 periodKey / completeness / schemaVersion（幂等）
  const observations = isCurrentPeriod && endChannels
    ? [...history, { date: now, channels: endChannels, totalAmount: total }]
    : history;
  return normalizeFinancialReport(report, observations, { issueEvidence: true });
}

/** 报表归档状态切换。 */
export function toggleReportArchive(report: FinancialReport, note?: string): FinancialReport {
  if (report.isArchived) {
    return { ...report, isArchived: false, archivedAt: undefined, archiveNote: undefined };
  }
  return { ...report, isArchived: true, archivedAt: new Date().toISOString(), archiveNote: note };
}

/** 报告摘要文案。 */
export function reportSummary(report: FinancialReport): string {
  if (report.automaticSource?.kind === 'carry-forward') return '沿用上期数据，本期变化未知。';
  if (report.baselineStatus === 'unknown' || report.previousTotalAmount === undefined) {
    return `本期总资产 ${report.totalAmount.toFixed(2)} 元；缺少期初历史快照，无法计算本期变化。`;
  }
  const pct = report.changePercentage;
  const direction = pct >= 0 ? '增长' : '减少';
  const level = report.wealthLevelName ?? '财富等级';
  return `本期总资产 ${report.totalAmount.toFixed(2)} 元，较期初${direction} ${Math.abs(pct).toFixed(1)}%，当前为「${level}」。`;
}
