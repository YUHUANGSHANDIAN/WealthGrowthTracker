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
    const normalized = normalizeFinancialReport(legacy, [
      ...history,
      { date: '2026-12-15', totalAmount: 100, channels },
    ], { issueEvidence: true });
    expect(normalized.integrityStatus).toBe('verified');
    expect(hasValidReportEvidence(normalized)).toBe(true);
  });

  it('does not verify a report against a conflicting or absent source snapshot', () => {
    const report = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    const unverified = { ...report, verificationEvidence: undefined, integrityStatus: 'needs-review' as const };
    const otherChannels = [{ ...channels[0]!, id: 'other' }];
    const conflict = { date: '2026-12-15', totalAmount: 100, channels: otherChannels };
    const match = { date: '2026-12-15', totalAmount: 100, channels };
    for (const snapshots of [history, [...history, conflict], [...history, match, conflict], [...history, conflict, match]]) {
      const normalized = normalizeFinancialReport(unverified, snapshots, { issueEvidence: true });
      expect(normalized.integrityStatus).toBe('needs-review');
      expect(normalized.verificationEvidence).toBeUndefined();
    }
    expect(normalizeFinancialReport(report, [conflict]).integrityStatus).toBe('needs-review');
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
    const normalized = normalizeFinancialReport(legacy, matchingHistory, { issueEvidence: true });
    expect(normalized.dataAsOf).toBe('2026-11-29');
    expect(normalized.integrityStatus).toBe('verified');
    expect(hasValidReportEvidence(normalized)).toBe(true);
  });

  it('已有证据与事实不一致时不得用新证据自动覆盖', () => {
    const generated = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    const changed = {
      ...generated,
      previousTotalAmount: 77,
      integrityStatus: 'verified' as const,
    };
    const normalized = normalizeFinancialReport(changed, history, { issueEvidence: true });
    expect(normalized.integrityStatus).toBe('needs-review');
    expect(normalized.verificationEvidence).toEqual(generated.verificationEvidence);
  });

  it('多个历史快照总额相同但日期歧义时不推断 dataAsOf', () => {
    const first = generateReport(history, 'monthly', '2026-12-15', channels, '2026-12-15');
    const ambiguousHistory: HistoryPoint[] = [
      { date: '2026-11-20', totalAmount: 100, channels },
      { date: '2026-11-29', totalAmount: 100, channels },
    ];
    const legacy = {
      ...first,
      dataAsOf: undefined,
      verificationEvidence: undefined,
      integrityStatus: 'needs-review' as const,
    };
    expect(normalizeFinancialReport(legacy, ambiguousHistory, { issueEvidence: true }).dataAsOf).toBeUndefined();
  });
});
