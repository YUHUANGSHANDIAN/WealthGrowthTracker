import { describe, expect, it } from 'vitest';
import type { Channel, HistoryPoint } from '../../src/types';
import { buildReportVerificationEvidence, hasValidReportEvidence } from '../../src/features/reports/evidence';
import { generateReport } from '../../src/features/reports/generate';
import { runBackfill } from '../../src/features/reports/backfill';
import { buildReportSvg } from '../../src/utils/reportImage';
import { reportDateSummary } from '../../src/features/reports/reportDates';
import { reportHtml } from '../../src/features/reports/reportFile';
import { buildReportsIndexCsv } from '../../src/features/reports/reportIndex';
import {
  confirmReportProposal, prepareAutomaticReport, prepareReportGeneration, type ReportTransactionState,
} from '../../src/features/reports/transaction';

const week = {
  reportType: 'weekly', periodKey: 'weekly:2026-W53', startDate: '2026-12-28', endDate: '2027-01-03',
  dueAt: '2027-01-03T15:00:00.000Z',
} as const;
const month = {
  reportType: 'monthly', periodKey: 'monthly:2026-12', startDate: '2026-12-01', endDate: '2026-12-31',
  dueAt: '2027-01-01T00:00:00.000Z',
} as const;
const year = {
  reportType: 'yearly', periodKey: 'yearly:2026', startDate: '2026-01-01', endDate: '2026-12-31',
  dueAt: month.dueAt,
} as const;
const channels = (amount: number): Channel[] => [{
  id: 'a', name: 'A', emoji: '', color: '#abcdef', amount, isParent: true, isExpanded: false,
}];
const point = (date: string, totalAmount: number): HistoryPoint => ({ date, totalAmount, channels: channels(totalAmount) });
function state(...history: HistoryPoint[]): ReportTransactionState {
  return { baseRevision: 1, channels: channels(987), history, reports: [] };
}

describe('automatic report proposals', () => {
  it('treats archived, manually modified and old reports as occupied without repairing them', () => {
    const s = state(point('2026-12-28', 81));
    const saved = generateReport(s.history, 'monthly', month.endDate, [], '2027-01-03');
    s.reports = [{ ...saved, title: 'custom', isArchived: true, revision: 7, dataCompleteness: undefined }];
    const before = structuredClone(s);
    expect(runBackfill(s.reports, s.history, '2027-01-03').repaired).toEqual([month.periodKey]);
    expect(prepareAutomaticReport(s, month, month.dueAt).action).toBe('skip');
    expect(s).toEqual(before);
  });

  it('collects current channels only in the due minute, never proposes a daily write, and rechecks changes', () => {
    const s = state(point('2026-12-27', 100), point('2027-01-02', 105));
    const now = '2027-01-03T15:00:49.000Z';
    expect(prepareReportGeneration(s, 'weekly', week.endDate, week.endDate, now).history).toHaveLength(3);
    expect(prepareAutomaticReport(s, week, '2027-01-03T14:59:59.999Z').action).toBe('pending');
    const result = prepareAutomaticReport(s, week, now);
    if (result.action !== 'create') throw new Error(result.reason);
    const saved = confirmReportProposal(s, result.proposal);
    expect(saved.history).toEqual(s.history);
    expect(saved.report).toMatchObject({
      periodKey: week.periodKey, dataAsOf: week.endDate, totalAmount: 987,
      generatedAt: now, automaticSource: { kind: 'saved-channels', observedAt: now },
    });
    expect(prepareAutomaticReport({ ...s, reports: saved.reports }, week, now).action).toBe('skip');
    expect(() => confirmReportProposal({ ...s, reports: saved.reports }, result.proposal)).toThrow('数据已变化');
    expect(() => confirmReportProposal(s, structuredClone(result.proposal))).toThrow('不是本次准备');
  });

  it('ignores later balances, including a Sunday snapshot after the cutoff, and does not invent an observation time', () => {
    const s = state(point('2026-12-27', 100), point('2027-01-02', 105),
      { ...point('2027-01-03', 222), timestamp: Date.parse('2027-01-03T15:01:00Z') },
      point('2027-01-04', 300));
    const result = prepareAutomaticReport(s, week, '2027-01-04T02:00:00Z');
    if (result.action !== 'create') throw new Error(result.reason);
    const { report } = confirmReportProposal(s, result.proposal);
    expect(report).toMatchObject({ totalAmount: 105, previousTotalAmount: 100, weeklyMax: 105, dataAsOf: '2027-01-02' });
    expect(report.automaticSource?.observedAt).toBeUndefined();
  });

  it('does not issue evidence from a reconstructed channel snapshot, even without a note', () => {
    const source = { ...point('2026-12-20', 100), source: 'historical-backfill' as const };
    const history = [point('2026-11-30', 90), source];
    const report = generateReport(history, 'monthly', month.endDate, [], '2027-01-01');
    expect(buildReportVerificationEvidence(report, history)).toBeNull();
    expect(hasValidReportEvidence(report, history)).toBe(false);
  });

  it('records estimated composition without upgrading verification in any export', () => {
    const s = state(point('2026-11-30', 90), {
      ...point('2026-12-29', 100), source: 'historical-backfill', eventNote: '比例估算',
    }, point('2027-01-01', 500));
    const result = prepareAutomaticReport(s, month, month.dueAt);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report } = confirmReportProposal(s, result.proposal);
    expect(report).toMatchObject({ totalAmount: 100, integrityStatus: 'reconstructed',
      automaticSource: { composition: 'estimated', kind: 'history' } });
    expect(report.verificationEvidence).toBeUndefined();
    for (const text of [reportHtml(report), reportDateSummary(report), buildReportSvg(report), buildReportsIndexCsv([report]).rows.flat().join(' ')]) {
      expect(text).toContain('估算');
      expect(text).not.toContain('已验证');
    }
  });

  it('holds back missing or conflicting data, never substituting a prior-year balance', () => {
    expect(prepareAutomaticReport(state(), month, month.dueAt).action).toBe('pending');
    expect(prepareAutomaticReport(state(point('2025-12-31', 111)), year, year.dueAt).action).toBe('pending');
    const s = state(point('2026-12-30', 100), point('2026-12-30', 500));
    expect(prepareAutomaticReport(s, month, month.dueAt).action).toBe('pending');
  });

  it('carries only a previous report of the same type, retaining its date and revision without simulating returns', () => {
    const s = state(point('2026-10-31', 91), point('2026-11-27', 111));
    const prev = { ...generateReport(s.history, 'monthly', '2026-11-27', [], '2027-01-01'), revision: 4 };
    s.reports = [prev];
    const result = prepareAutomaticReport(s, month, month.dueAt);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report, reports } = confirmReportProposal(s, result.proposal);
    expect(reports[1]).toEqual(prev);
    expect(report).toMatchObject({ dataAsOf: '2026-11-27', totalAmount: 111, integrityStatus: 'reconstructed',
      baselineStatus: 'unknown', historyPointsCount: 0, automaticSource: {
        kind: 'carry-forward', direct: { id: prev.id, revision: 4 }, original: { id: prev.id, revision: 4 },
      } });
    expect(report.monthlyMax).toBeUndefined();
    expect(report.summary).not.toContain('增长');
    expect(report.verificationEvidence).toBeUndefined();
    expect(reportDateSummary(report)).toContain('沿用');
    expect(prepareAutomaticReport(s, week, '2027-01-04T01:00:00Z').action).toBe('pending');
  });

  it('retains both the direct and originating revision across a second gap', () => {
    const s = state(point('2026-10-31', 91), point('2026-11-27', 111));
    const origin = { ...generateReport(s.history, 'monthly', '2026-11-27', [], '2027-01-01'), revision: 2 };
    s.reports = [origin];
    const first = prepareAutomaticReport(s, month, month.dueAt);
    if (first.action !== 'create') throw new Error(first.reason);
    const saved = confirmReportProposal(s, first.proposal);
    const next = { ...month, periodKey: 'monthly:2027-01', startDate: '2027-01-01', endDate: '2027-01-31', dueAt: '2027-02-01T00:00:00Z' };
    const second = prepareAutomaticReport({ ...s, reports: saved.reports }, next, next.dueAt);
    if (second.action !== 'create') throw new Error(second.reason);
    expect(second.proposal.report.automaticSource).toMatchObject({
      direct: { id: saved.report.id, revision: 1 }, original: { id: origin.id, revision: 2 },
    });
  });

  it('allows a total-only observation, with no channel or baseline invented', () => {
    const s = state({ date: '2026-12-11', totalAmount: 22 }, point('2027-01-01', 300));
    const result = prepareAutomaticReport(s, year, year.dueAt);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report } = confirmReportProposal(s, result.proposal);
    expect(report).toMatchObject({ dataAsOf: '2026-12-11', totalAmount: 22, channelSnapshotMissing: true,
      baselineStatus: 'unknown', channelDetails: [], automaticSource: { composition: 'missing' } });
    expect(report.summary).not.toContain('增长');
    expect(report.verificationEvidence).toBeUndefined();
  });

  it('uses in-year reports when there are no observations, ignoring carry-forward and next year', () => {
    const s = state();
    const earlier = generateReport([point('2026-09-24', 100), point('2026-10-24', 120)], 'monthly', '2026-10-24', [], '2027-01-01');
    const reference = generateReport([point('2026-10-24', 120), point('2026-11-23', 140)], 'monthly', '2026-11-23', [], '2027-01-01');
    const future = generateReport([point('2027-01-01', 200)], 'monthly', '2027-01-01', [], '2027-02-01');
    s.reports = [reference, future, earlier];
    const result = prepareAutomaticReport(s, year, year.dueAt);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report } = confirmReportProposal(s, result.proposal);
    expect(report).toMatchObject({ totalAmount: 140, dataAsOf: '2026-11-23', integrityStatus: 'reconstructed',
      monthlyReportsCount: 2, weeklyReportsCount: 0, historyPointsCount: 0,
      automaticSource: { kind: 'year-reports', direct: { id: reference.id },
        contributors: [{ id: reference.id }, { id: earlier.id }] } });
    expect(report.verificationEvidence).toBeUndefined();
  });

  it('does not use a conflicting prior balance, an invalid target or a second copy of a period', () => {
    const s = state(point('2026-11-24', 170));
    const prior = generateReport([point('2026-10-20', 100), point('2026-11-24', 140)], 'monthly', '2026-11-24', [], '2027-01-01');
    s.reports = [prior];
    expect(prepareAutomaticReport(s, month, month.dueAt).action).toBe('pending');
    expect(prepareAutomaticReport(s, { ...month, startDate: '2026-12-02' }, month.dueAt).action).toBe('pending');
    s.reports = [prior, { ...prior, id: 'duplicate' }];
    expect(prepareAutomaticReport(s, month, month.dueAt).action).toBe('pending');
  });

  it('keeps original date-only Sunday data untouched and cannot assume a pre-cutoff observation when late', () => {
    const s = state(point(week.endDate, 255));
    const original = structuredClone(s);
    expect(prepareAutomaticReport(s, week, '2027-01-03T15:01:00Z').action).toBe('pending');
    expect(s).toEqual(original);
    s.history[0]!.timestamp = Date.parse('2027-01-03T14:44:00Z');
    const result = prepareAutomaticReport(s, week, '2027-01-03T15:01:00Z');
    if (result.action !== 'create') throw new Error(result.reason);
    expect(result.proposal.report.totalAmount).toBe(255);
    expect(reportDateSummary(result.proposal.report)).toContain('22:44 北京时间');
  });
});
