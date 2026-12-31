import { describe, expect, it } from 'vitest';
import type { FinancialReport, ReportType } from '../../src/types';
import { canonicalWeeklyPeriod } from '../../src/utils/isoWeek';
import {
  nextRetryAt, nextScheduleTarget, planSchedule, registerReportDraft, scheduleDraftKeys, scheduleExcludedKeys, scheduleReportKey,
} from '../../src/features/reports/schedule';

const all = { weekly: true, monthly: true, yearly: true };
const enabled = (type: ReportType) => ({ weekly: false, monthly: false, yearly: false, [type]: true });
const setup = {
  ledgerId: 'synthetic', enabled: all, history: [{ date: '2026-12-28', totalAmount: 120 }],
  reports: [] as FinancialReport[], nowIso: '2027-01-01T00:00:00Z',
};
const weekly = {
  ...setup, enabled: enabled('weekly'), nowIso: '2027-01-03T15:00:00Z',
};
function report(fields: Partial<FinancialReport> = {}): FinancialReport {
  return {
    id: 'report-id', reportType: 'weekly', title: '自定义标题', createdAt: '2026-12-28T01:00:00Z',
    startDate: '2026-12-28', endDate: '2027-01-03', periodKey: 'weekly:2026-W53',
    totalAmount: 90, changeAmount: 0, changePercentage: 0, channelDetails: [], isArchived: true,
    ...fields,
  };
}

describe('北京时间自动报告计划', () => {
  it('周日 22:59 不提前，23:00 到期，跨年周和周一补跑使用同一 ISO 键', () => {
    const before = '2027-01-03T14:59:59.999Z';
    expect(planSchedule({ ...weekly, nowIso: before })).toEqual([]);
    const target = {
      reportType: 'weekly', periodKey: 'weekly:2026-W53',
      startDate: '2026-12-28', endDate: '2027-01-03', dueAt: '2027-01-03T15:00:00.000Z',
    };
    expect(nextScheduleTarget('weekly', before)).toMatchObject(target);
    for (const nowIso of [weekly.nowIso, '2027-01-03T15:00:58Z', '2027-01-04T07:00:00+08:00']) {
      const plan = planSchedule({ ...weekly, nowIso });
      expect(plan).toHaveLength(1);
      expect(plan[0]).toMatchObject({ ...target, ledgerId: 'synthetic', action: 'check', exists: false });
      expect(plan[0]?.cutoffAt).not.toBe('2027-01-03T15:59:59.999Z');
    }
    expect(nextScheduleTarget('weekly', weekly.nowIso).periodKey).toBe('weekly:2027-W01');
  });

  it('元旦 07:59 与 08:00 严格分界，月度与年度同时独立到期', () => {
    expect(planSchedule({ ...setup, nowIso: '2026-12-31T23:59:59Z' })).toEqual([]);
    const plan = planSchedule(setup);
    expect(plan.map(item => item.periodKey)).toEqual(['monthly:2026-12', 'yearly:2026']);
    expect(plan.map(item => item.startDate)).toEqual(['2026-12-01', '2026-01-01']);
    for (const item of plan) {
      expect(item).toMatchObject({
        endDate: '2026-12-31', dueAt: '2027-01-01T00:00:00.000Z',
        cutoffAt: '2026-12-31T15:59:59.999Z', action: 'check',
      });
    }
    const reports = plan.map(item => report({ ...item, id: item.periodKey }));
    for (const keep of [[], [reports[0]!], [reports[1]!], reports]) {
      const rerun = planSchedule({ ...setup, reports: keep });
      expect(rerun.filter(item => item.action === 'check')).toHaveLength(2 - keep.length);
      expect(rerun.filter(item => item.action === 'skip')).toHaveLength(keep.length);
    }
  });

  it.each(['2028-02-29', '2027-02-28', '2027-04-30', '2027-05-31'])('自然月截止 %s', endDate => {
    const next = nextScheduleTarget('monthly', endDate + 'T02:00:00Z');
    expect(next.endDate).toBe(endDate);
    expect(next.periodKey).toBe('monthly:' + endDate.slice(0, 7));
  });

  it('每月一日恰逢周日时 08:00 与 23:00 分别执行', () => {
    const context = { ...setup, history: [{ date: '2027-07-30', totalAmount: 1 }] };
    const morning = '2027-08-01T00:00:00Z';
    expect(planSchedule({ ...context, nowIso: morning }).map(i => i.reportType)).toEqual(['monthly']);
    expect(planSchedule({
      ...context, nowIso: '2027-08-01T15:00:00Z', lastCheckedAt: { monthly: morning, weekly: morning },
    }).map(i => i.reportType)).toEqual(['weekly']);
  });
});

describe('既有报告与漏期保护', () => {
  it('完整年度反复核对均跳过，跨年周的周一不会误开上一年十二月的缺口', () => {
    const reports = Array.from({ length: 53 }, (_, index) => {
      const period = canonicalWeeklyPeriod({ isoWeekYear: 2026, isoWeek: index + 1 });
      return report({ ...period, id: period.periodKey });
    });
    for (let month = 1; month <= 12; month++) {
      const key = '2026-' + String(month).padStart(2, '0');
      reports.push(report({
        id: key, reportType: 'monthly', periodKey: 'monthly:' + key, startDate: key + '-01',
        endDate: new Date(Date.UTC(2026, month, 0)).toISOString().slice(0, 10),
      }));
    }
    reports.push(report({ id: 'year', reportType: 'yearly', periodKey: 'yearly:2026', startDate: '2026-01-01', endDate: '2026-12-31' }));
    const history = Array.from({ length: 48 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 5 + i * 7)).toISOString().slice(0, 10),
      totalAmount: 100 + i, source: i < 2 ? 'historical-backfill' as const : 'manual' as const,
    }));
    const state = { ...weekly, enabled: all, reports, history };
    const before = structuredClone(state);
    for (let i = 0; i < 2; i++) {
      const result = planSchedule(state);
      expect(result).toHaveLength(66);
      expect(result.every(item => item.exists && item.action === 'skip')).toBe(true);
    }
    expect(state).toEqual(before);
  });

  it('保留归档与旧版身份，忽略用户自定义标题，遇到重复或冲突时冻结相关周期', () => {
    const old = report({ periodKey: undefined, isoWeekYear: 2026, isoWeek: 53, title: '2027年第1周' });
    const original = structuredClone(old);
    expect(scheduleReportKey(old)).toBe('weekly:2026-W53');
    expect(planSchedule({ ...weekly, reports: [old] })[0]).toMatchObject({ action: 'skip', exists: true });
    expect(planSchedule({ ...weekly, reports: [old, report({ id: 'second' })] })[0]?.action).toBe('review');
    expect(planSchedule({ ...weekly, reports: [report({ periodKey: 'weekly:2027-W01' })] })[0]?.action).toBe('review');
    expect(old).toEqual(original);
  });

  it('手工延后不影响其他类型，放弃后可重查，已删除和已排除的周期不得自动复活', () => {
    const draftKeys = ['monthly:2026-12'];
    expect(planSchedule({ ...setup, draftKeys }).map(i => i.action)).toEqual(['pending', 'check']);
    expect(planSchedule({ ...setup, draftKeys: [] }).map(i => i.action)).toEqual(['check', 'check']);
    expect(planSchedule({ ...setup, excludedKeys: draftKeys, approvedKeys: draftKeys })[0]?.action).toBe('review');
    const archived = report();
    const excludedKeys = scheduleExcludedKeys([{
      action: 'deleted', reportId: archived.id, revision: 1, capturedAt: weekly.nowIso,
      snapshot: { ...archived }, baseDataRevision: 2, id: 'rev', contentHash: 'synthetic',
    }]);
    expect(planSchedule({ ...weekly, excludedKeys })[0]?.action).toBe('review');
    const orphaned = scheduleExcludedKeys([{
      action: 'generated', reportId: archived.id, revision: 1, capturedAt: weekly.nowIso,
      snapshot: { ...archived }, baseDataRevision: 2, id: 'rev', contentHash: 'synthetic',
    }], []);
    expect(orphaned).toContain(archived.periodKey);
  });

  it('同账本跨周期编辑中的目标也要延后', () => {
    const original = report({ periodKey: 'weekly:2026-W52', startDate: '2026-12-21', endDate: '2026-12-27' });
    const draft = {
      draftId: 'draft', kind: 'report-edit' as const, targetId: original.id, ledgerId: weekly.ledgerId,
      baseRevision: 3, baseEntityRevision: 1, baseFingerprint: 'test', payloadVersion: 1, updatedAt: weekly.nowIso,
      payload: { periodYear: 2026, periodWeek: 53 },
    };
    const keys = scheduleDraftKeys(weekly.ledgerId, [original], [draft]);
    expect(keys).toContain('weekly:2026-W53');
    expect(scheduleDraftKeys('other', [original], [draft])).toEqual([]);
  });

  it('手工预览只锁本账本，手工取消后放行，先保存则跳过', () => {
    const closePreview = registerReportDraft(weekly.ledgerId, 'weekly:2026-W53');
    try {
      const draftKeys = scheduleDraftKeys(weekly.ledgerId, [], []);
      expect(planSchedule({ ...weekly, draftKeys })[0]?.action).toBe('pending');
      expect(scheduleDraftKeys('other', [], [])).toEqual([]);
    } finally { closePreview(); }
    const draftKeys = scheduleDraftKeys(weekly.ledgerId, [], []);
    expect(planSchedule({ ...weekly, draftKeys })[0]?.action).toBe('check');
    expect(planSchedule({ ...weekly, draftKeys, reports: [report()] })[0]?.action).toBe('skip');
  });

  it('按时间补扫所有离线漏期，包含上次检查前未完成的任务，重叠键只出现一次', () => {
    const plan = planSchedule({
      ...setup, enabled: enabled('monthly'), nowIso: '2027-04-01T00:00:01Z',
      lastCheckedAt: { monthly: '2027-01-01T00:00:00Z' },
      pendingKeys: ['monthly:2026-12', 'monthly:2027-01'],
    });
    expect(plan.map(item => item.periodKey)).toEqual(['monthly:2026-12', 'monthly:2027-01', 'monthly:2027-02', 'monthly:2027-03']);
    expect(plan.every(item => item.action === 'check')).toBe(true);
  });

  it('首次大量历史缺口只预览，保留最近到期机会，审批仅覆盖指定周期', () => {
    const context = { ...weekly, history: [{ date: '2026-01-01', totalAmount: 1 }] };
    const initial = planSchedule(context);
    expect(initial).toHaveLength(53);
    expect(initial.filter(i => i.action === 'review')).toHaveLength(52);
    expect(initial.filter(i => i.action === 'check').map(i => i.periodKey)).toEqual(['weekly:2026-W53']);
    expect(planSchedule({ ...context, approvedKeys: ['weekly:2026-W01'] }).filter(i => i.action === 'check')).toHaveLength(2);
    const resume = {
      ...context, lastCheckedAt: { weekly: weekly.nowIso }, reviewKeys: ['weekly:2026-W01', 'weekly:2026-W02'],
    };
    expect(planSchedule(resume).map(i => i.action)).toEqual(['review', 'review']);
    expect(planSchedule({ ...resume, approvedKeys: ['weekly:2026-W02'] }).map(i => i.action)).toEqual(['review', 'check']);
    expect(planSchedule({ ...resume, draftKeys: ['weekly:2026-W02'], approvedKeys: ['weekly:2026-W02'] })
      .map(i => i.action)).toEqual(['review', 'pending']);
  });

  it('缺少历史起点或业务时区冲突时不猜测，时钟回拨不提前执行', () => {
    expect(planSchedule({ ...weekly, history: [], nowIso: '2027-01-04T07:00:00Z' })[0]?.action).toBe('review');
    expect(planSchedule({ ...setup, timezone: 'America/New_York' }).every(i => i.action === 'review')).toBe(true);
    expect(planSchedule({ ...weekly, lastCheckedAt: { weekly: '2027-02-01T00:00:00Z' } }).some(i => i.action === 'check')).toBe(false);
  });

  it('首轮时区冲突恢复后仍逐期确认历史，普通检查不得放行整批', () => {
    const context = { ...weekly, history: [{ date: '2026-01-01', totalAmount: 1 }] };
    const blocked = planSchedule({ ...context, timezone: 'America/New_York' });
    expect(blocked).toHaveLength(53);
    expect(blocked.every(i => i.action === 'review' && i.reason.includes('时区'))).toBe(true);
    // Recreate the persisted cursor and the two sets of keys used by the scheduler on restart.
    const resume = {
      ...context, lastCheckedAt: { weekly: weekly.nowIso }, timezone: 'Asia/Shanghai',
      pendingKeys: blocked.map(i => i.periodKey), reviewKeys: blocked.filter(i => i.canApprove).map(i => i.periodKey),
    };
    expect(resume.reviewKeys).toHaveLength(52);
    const restored = planSchedule(resume);
    expect(restored.filter(i => i.action === 'check').map(i => i.periodKey)).toEqual(['weekly:2026-W53']);
    expect(restored.filter(i => i.action === 'review' && i.canApprove)).toHaveLength(52);

    const approvedKeys = ['weekly:2026-W01'];
    const blockedAgain = planSchedule({ ...resume, approvedKeys, timezone: 'America/New_York' });
    expect(blockedAgain.every(i => i.action === 'review')).toBe(true);
    expect(blockedAgain.filter(i => i.canApprove)).toHaveLength(52);
    expect(planSchedule({ ...resume, approvedKeys }).filter(i => i.action === 'check').map(i => i.periodKey))
      .toEqual(['weekly:2026-W01', 'weekly:2026-W53']);
    const excluded = planSchedule({ ...resume, approvedKeys, excludedKeys: approvedKeys })[0]!;
    expect(excluded.action).toBe('review');
    expect(excluded.canApprove).toBeFalsy();
  });

  it('失败重试有上限且间隔递增', () => {
    const now = '2027-01-01T00:00:00Z';
    const retry = [1, 2, 3].map(n => Date.parse(nextRetryAt(n, now)!));
    expect(retry[0]).toBeGreaterThan(Date.parse(now));
    expect(retry[1]).toBeGreaterThan(retry[0]!);
    expect(retry[2]).toBeGreaterThan(retry[1]!);
    expect(nextRetryAt(4, now)).toBeUndefined();
  });
});
