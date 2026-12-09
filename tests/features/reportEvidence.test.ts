import { describe, expect, it } from 'vitest';
import type { Channel, HistoryPoint } from '../../src/types';
import { generateReport } from '../../src/features/reports/generate';
import { normalizeFinancialReport } from '../../src/features/reports/normalize';
import { hasValidReportEvidence } from '../../src/features/reports/evidence';

const channels: Channel[] = [{
  id: 'bank', name: '银行', emoji: '🏦', color: '#123456', amount: 100, isParent: true, isExpanded: true, children: [],
}];
const history: HistoryPoint[] = [
  { date: '2026-11-30', totalAmount: 90, channels: [{ ...channels[0]!, amount: 90 }] },
];

describe('报告快照验证证据', () => {
  it('新生成报告保存与精确事实绑定的验证证据', () => {
    const report = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    expect(report.integrityStatus).toBe('verified');
    expect(report.verificationEvidence).toMatchObject({
      kind: 'snapshot-reconciliation',
      endDate: '2026-12-15',
    });
    expect(hasValidReportEvidence(report)).toBe(true);
  });

  it('旧报告只在渠道合计、截止日和期初事实可核实时补齐证据', () => {
    const generated = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    const legacy = {
      ...generated,
      verificationEvidence: undefined,
      integrityStatus: 'needs-review' as const,
    };
    const normalized = normalizeFinancialReport(legacy);
    expect(normalized.integrityStatus).toBe('verified');
    expect(hasValidReportEvidence(normalized)).toBe(true);
  });

  it('渠道合计与报告总额冲突时不得伪造验证证据', () => {
    const generated = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    const inconsistent = {
      ...generated,
      totalAmount: 999,
      verificationEvidence: undefined,
      integrityStatus: 'needs-review' as const,
    };
    const normalized = normalizeFinancialReport(inconsistent);
    expect(normalized.integrityStatus).toBe('needs-review');
    expect(normalized.verificationEvidence).toBeUndefined();
    expect(hasValidReportEvidence(normalized)).toBe(false);
  });

  it('缺失 dataAsOf 时只在历史快照总额精确一致时回填日期', () => {
    const matchingHistory: HistoryPoint[] = [
      { date: '2026-11-22', totalAmount: 90, channels: [{ ...channels[0]!, amount: 90 }] },
      { date: '2026-11-23', totalAmount: 90, channels: [{ ...channels[0]!, amount: 90 }] },
      { date: '2026-11-29', totalAmount: 100, channels },
    ];
    const generated = generateReport(matchingHistory, 'weekly', '2026-11-29', channels, '2026-12-15');
    const legacy = {
      ...generated,
      dataAsOf: undefined,
      verificationEvidence: undefined,
      integrityStatus: 'needs-review' as const,
    };
    const normalized = normalizeFinancialReport(legacy, matchingHistory);
    expect(normalized.dataAsOf).toBe('2026-11-29');
    expect(normalized.integrityStatus).toBe('verified');
    expect(hasValidReportEvidence(normalized)).toBe(true);
  });
});
