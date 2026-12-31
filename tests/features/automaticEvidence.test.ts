import { describe, expect, it } from 'vitest';
import type { Channel, FinancialReport, HistoryPoint } from '../../src/types';
import { createClassificationEvent, emptyAssetClassificationState } from '../../src/domain/assets/classification';
import { emptyWorkspaceDraftState } from '../../src/domain/workspace/state';
import type { HealthReviewRecord } from '../../src/domain/workspace/types';
import { defaultLotteryState } from '../../src/features/lottery/lotteryMath';
import { buildWorkQueue, collectVisibleIssues } from '../../src/features/workspace/workQueue';
import { emptyMonthlyPlanningState } from '../../src/services/monthlyPlanning/storage';
import { parseBackup } from '../../src/services/export/backup';
import { addDays, pad2 } from '../../src/utils/date';
import { scanAllHealth } from '../../src/utils/healthScan';
import { buildMaintenanceActions } from '../../src/utils/maintenance';
import { generateReport } from '../../src/features/reports/generate';
import { estimatedComposition, hasValidReportEvidence } from '../../src/features/reports/evidence';
import { projectReportEvidence } from '../../src/features/reports/normalize';
import { planSchedule, scheduleTargetForKey } from '../../src/features/reports/schedule';
import { confirmReportProposal, prepareAutomaticReport, prepareReportEdit } from '../../src/features/reports/transaction';
import { reportTrend } from '../../src/features/reports/reportDates';

const nowIso = '2027-01-03T15:00:00.000Z';
const ledgerId = 'synthetic-annual-ledger';
const enabled = { weekly: true, monthly: true, yearly: true };
const channels = (amount: number): Channel[] => [{
  id: 'cash', name: 'Synthetic', emoji: '📋', color: '#235654', isParent: true, isExpanded: false, amount,
}];

function annualFixture() {
  const history = Array.from({ length: 48 }, (_, index): HistoryPoint => ({
    date: index === 0 ? '2026-01-02' : addDays('2026-01-05', 7 * (index - 1)),
    channels: channels(100 + index), totalAmount: 100 + index,
    source: index === 1 || index === 2 ? 'historical-backfill' : 'live-snapshot',
    ...(index === 2 ? { compositionSource: 'estimated', eventNote: 'synthetic allocation' } as const : {}),
  }));
  const keys = [
    ...Array.from({ length: 53 }, (_, i) => 'weekly:2026-W' + pad2(i + 1)),
    ...Array.from({ length: 12 }, (_, i) => 'monthly:2026-' + pad2(i + 1)),
    'yearly:2026',
  ];
  const reports = keys.map((key, i): FinancialReport => {
    const target = scheduleTargetForKey(key)!;
    const report = generateReport(history, target.reportType, target.endDate, [], '2027-01-04');
    if (i >= 3 && i < 16) return report;
    return {
      ...report, integrityStatus: 'reconstructed', generationSource: 'historical-backfill', verificationEvidence: undefined,
      isArchived: i % 2 === 0, customTitle: 'Edited title', tags: ['synthetic'], revision: 2, customSummary: 'Preserve',
    };
  });
  return { channels: channels(147), history, reports, baseRevision: 60 };
}

describe('scheduled evidence and synthetic annual ledger', () => {
  it('preserves all records and nine resolved decisions on two complete sweeps', async () => {
    const s = annualFixture();
    expect(s.history.filter(estimatedComposition)).toHaveLength(2);
    expect(s.reports.filter((r) => hasValidReportEvidence(r, s.history))).toHaveLength(13);
    expect(s.reports.filter((r) => r.integrityStatus === 'reconstructed')).toHaveLength(53);
    const assetClassification = emptyAssetClassificationState();
    // Retired synthetic channel references give the real scanner nine distinct, reviewable warnings.
    assetClassification.events = await Promise.all(Array.from({ length: 9 }, (_, i) => createClassificationEvent({
      kind: 'channel-rename', target: { type: 'channel', id: 'retired-' + i },
      before: null, after: { productKind: 'cash', exposureTags: [], displayName: 'Archived' },
      source: 'user-confirmed', evidenceIds: [], classifiedAt: nowIso, reason: 'Synthetic review',
    })));
    const input = {
      ...s, ledgerId, assetClassification, goals: [], primaryGoalId: null, levelAchievements: [],
      lottery: defaultLotteryState(), monthlyPlanning: emptyMonthlyPlanningState(),
      dataRevision: s.baseRevision, drafts: emptyWorkspaceDraftState(),
    };
    const issues = scanAllHealth(input);
    expect(issues).toHaveLength(9);
    expect(issues.every((issue) => issue.domain === 'classification')).toBe(true);
    const healthReviews = issues.map((issue, i): HealthReviewRecord => ({
      ledgerId, id: 'decision-' + i, issueId: issue.id, code: issue.code, ruleVersion: issue.ruleVersion,
      fingerprint: issue.fingerprint, baseRevision: 60, actorKind: 'user', sourceEventIds: [], operationId: 'op-' + i,
      updatedAt: nowIso, status: 'resolved', resolution: 'not-applicable', reason: 'Synthetic retirement',
    }));
    const workspace = { ...input, healthReviews };
    const initial = structuredClone(workspace);
    for (let run = 0; run < 2; run++) {
      const schedule = planSchedule({ ...workspace, enabled, nowIso });
      expect(schedule).toHaveLength(66);
      for (const target of schedule) {
        expect(target.action).toBe('skip');
        expect(prepareAutomaticReport(workspace, target, nowIso).action).toBe('skip');
      }
      expect(scanAllHealth(workspace)).toEqual(issues);
      expect(buildMaintenanceActions({ ...workspace, issues })).toEqual([]);
      expect(collectVisibleIssues(workspace)).toEqual([]);
      expect(buildWorkQueue(workspace)).toEqual([]);
      expect(workspace).toEqual(initial);
    }
  });

  it('requires the same opening and closing observations when projecting automatic evidence', () => {
    const s = { ...annualFixture(), reports: [] };
    const target = scheduleTargetForKey('weekly:2026-W05')!;
    const result = prepareAutomaticReport(s, target, nowIso);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report, reports } = confirmReportProposal(s, result.proposal);
    expect(hasValidReportEvidence(report, s.history)).toBe(true);
    const changed = s.history.map((p) => p.date === report.automaticSource?.baselineDate ? { ...p, totalAmount: 99 } : p);
    expect(hasValidReportEvidence(report, changed)).toBe(false);
    const manual = { ...report, totalAmount: 999, channels: channels(999), customSummary: 'Manual' };
    const state = { ...s, reports };
    const edited = confirmReportProposal(state, prepareReportEdit(state, report.id, manual));
    expect(edited.report.verificationEvidence).toBeUndefined();
    expect(edited.report.automaticSource).toBeUndefined();
    expect(edited.report.customSummary).toBe('Manual');
    expect(prepareAutomaticReport({ ...state, reports: edited.reports }, target, nowIso).action).toBe('skip');
  });

  it('retains structured provenance on import and rejects false evidence attached to estimated data', () => {
    const s = annualFixture();
    s.reports = [];
    const target = scheduleTargetForKey('weekly:2026-W03')!;
    const result = prepareAutomaticReport(s, target, nowIso);
    if (result.action !== 'create') throw new Error(result.reason);
    const { report } = confirmReportProposal(s, result.proposal);
    const restore = (input: FinancialReport) => parseBackup(JSON.stringify({ data: {
      wealth_tracker_data: { channels: s.channels, history: s.history }, financial_reports: [input],
    } }));
    const imported = restore(report);
    if (!imported.ok) throw new Error(imported.error);
    expect(imported.data.reports[0]?.automaticSource).toEqual(report.automaticSource);
    expect(imported.data.history[2]?.compositionSource).toBe('estimated');
    expect(restore({ ...report, verificationEvidence: {
      kind: 'snapshot-reconciliation', facts: 'fabricated', checkedAt: nowIso, endDate: report.dataAsOf!,
    } }).ok).toBe(false);
    expect(projectReportEvidence(report, s.history).integrityStatus).toBe('reconstructed');
    expect(reportTrend(report, [...s.history, { date: target.endDate, totalAmount: 800 }])).toEqual([
      { date: '2026-01-12', value: 102 },
    ]);
  });
});
