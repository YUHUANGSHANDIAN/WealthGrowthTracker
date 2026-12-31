import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { storageService } from '../../src/services/storage';
import { STORAGE_KEYS as keys } from '../../src/constants/storageKeys';
import { useAppStore, beginLedgerMaintenance } from '../../src/store/appStore';
import { registerReportDraft } from '../../src/features/reports/schedule';
import { checkScheduledReports, resetScheduleForLedger, useReportScheduler } from '../../src/store/reportScheduler';
import { emptyProjectionQueue } from '../../src/features/reports/projectionQueue';
import { generateReport } from '../../src/features/reports/generate';
import { getISOWeek, getISOWeekYear } from 'date-fns';

const store = useAppStore;
const clock = '2027-01-01T00:00:00Z';
const both = { weekly: false, monthly: true, yearly: true };
const schedule = useReportScheduler;
const run = () => schedule.getState().run();
const history = [{ date: '2026-12-31', totalAmount: 150 }];
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clock));
  localStorage.clear();
  store.setState({ hydrated: false });
  store.setState({ hydrated: true, locked: false, recoveryError: null, maintenanceLabel: null,
    channels: [], history: structuredClone(history), reports: [], dataRevision: 60,
    reportRevisions: { schemaVersion: 1, revisions: [] }, reportProjectionQueue: emptyProjectionQueue(),
    workspaceDrafts: { schemaVersion: 1, drafts: [] },
    ledgerIdentity: { schemaVersion: 1, ledgerId: 'test-ledger', createdAt: '2026-12-01' },
    saveStatus: 'saved', saveError: null });
  resetScheduleForLedger();
  schedule.setState({ enabled: both });
  await seed();
});
async function seed() {
  const s = store.getState();
  await storageService.setBatch([
    { key: keys.wealthTrackerData, value: JSON.stringify({ channels: s.channels, history: s.history }) },
    { key: keys.financialReports, value: JSON.stringify(s.reports) },
    { key: keys.ledgerIdentity, value: JSON.stringify(s.ledgerIdentity) },
    { key: keys.workspaceDrafts, value: JSON.stringify(s.workspaceDrafts) },
    { key: keys.reportRevisions, value: JSON.stringify(s.reportRevisions) },
    { key: keys.dataRevision, value: JSON.stringify(s.dataRevision) },
  ]);
}
afterEach(async () => {
  vi.restoreAllMocks();
  await storageService.flush();
  vi.useRealTimers();
  store.setState({ hydrated: false });
});

describe('automatic report transaction', () => {
  it('commits both missing periods exactly once, survives a restart and preserves a manual edit', async () => {
    vi.setSystemTime(Date.parse(clock) - 1);
    await run();
    expect(store.getState().reports).toEqual([]);
    vi.setSystemTime(Date.parse(clock));
    await Promise.all([run(), run()]);
    expect(store.getState().reports.map(r => r.periodKey).sort()).toEqual(['monthly:2026-12', 'yearly:2026']);
    expect(store.getState().reportRevisions.revisions).toHaveLength(2);
    expect(store.getState().dataRevision).toBe(62);
    expect(store.getState().history).toEqual(history);
    expect(await storageService.getJSON(keys.financialReports)).toEqual(store.getState().reports);
    await store.getState().updateReportMetadata(store.getState().reports[0]!.id, { customSummary: '我的复盘' });
    const before = store.getState();
    resetScheduleForLedger();
    await run();
    expect(store.getState().reports).toBe(before.reports);
    expect(store.getState().reports[0]?.customSummary).toBe('我的复盘');
    expect(store.getState().dataRevision).toEqual(before.dataRevision);
  });

  it('defers during manual operations, on lock, and after root identity has changed', async () => {
    const release = beginLedgerMaintenance('人工保存');
    await run();
    release();
    store.setState({ locked: true });
    await run();
    store.setState({ locked: false, ledgerIdentity: { ...store.getState().ledgerIdentity, ledgerId: 'changed' } });
    await run();
    expect(store.getState().reports).toEqual([]);
    expect(store.getState().dataRevision).toBe(60);
  });

  it('rechecks an abandoned manual preview even after timed retries have expired', async () => {
    const release = registerReportDraft('test-ledger', 'monthly:2026-12');
    try {
      await run();
      for (const delta of [1, 6, 36, 37]) {
        vi.setSystemTime(Date.parse(clock) + delta * 60000);
        await checkScheduledReports('timer');
      }
      expect(store.getState().reports.map(r => r.periodKey)).toEqual(['yearly:2026']);
      expect(schedule.getState().results.find(r => r.reportType === 'monthly')?.attempts).toBe(4);
    } finally { release(); }
    await checkScheduledReports('timer');
    expect(store.getState().reports).toHaveLength(2);
    expect(store.getState().dataRevision).toBe(62);
  });

  it('reviews a previously settled period missing after restoring an older version of the same ledger', async () => {
    const before = store.getState();
    await run();
    expect(store.getState().reports).toHaveLength(2);
    store.setState({ hydrated: false });
    store.setState({ ...before, hydrated: true });
    await seed();
    resetScheduleForLedger();
    await checkScheduledReports('startup');
    await run();
    expect(schedule.getState().results.map(r => r.status)).toEqual(['review', 'review']);
    expect(store.getState().reports).toEqual([]);
    expect(store.getState().dataRevision).toBe(60);
  });

  it('records both deferred Windows periods, respects backoff and catches up on session resume', async () => {
    const invoke = vi.fn().mockResolvedValue(false);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    try {
      await checkScheduledReports('windows');
      expect(schedule.getState().results.map(r => r.status)).toEqual(['pending', 'pending']);
      expect(store.getState().reports).toEqual([]);
      await checkScheduledReports('timer');
      expect(invoke).toHaveBeenCalledTimes(1);
      invoke.mockResolvedValue(true);
      await checkScheduledReports('resume');
      expect(store.getState().reports).toHaveLength(2);
      expect(schedule.getState().results.map(r => r.status)).toEqual(['created', 'created']);
    } finally { vi.unstubAllGlobals(); }
  });

  it('does not overwrite settings disabled in another tab or continue a stale check', async () => {
    const external = JSON.stringify({ version: 1, enabled: { weekly: false, monthly: false, yearly: false },
      results: [], lastCheckedAt: {} });
    storageService.writeSchedule('test-ledger', external);
    await checkScheduledReports('resume');
    expect(schedule.getState().enabled.monthly).toBe(false);
    expect(storageService.readSchedule('test-ledger')).toBe(external);
    expect(store.getState().reports).toEqual([]);
  });

  it('repairs missing projections and a failed index without replacing a settled report', async () => {
    await run();
    const before = store.getState();
    const missing = [before.reports[0]!.id];
    const manager = {
      missingReportFiles: vi.fn().mockResolvedValue({ missing: [], indexMissing: false })
        .mockResolvedValueOnce({ missing, indexMissing: true }),
      writeReport: vi.fn().mockResolvedValue(undefined),
      writeReportIndex: vi.fn().mockRejectedValueOnce(new Error('index unavailable')).mockResolvedValue(undefined),
    };
    vi.spyOn(storageService, 'getDesktopManager').mockReturnValue(manager as unknown as
      NonNullable<ReturnType<typeof storageService.getDesktopManager>>);
    const write = vi.spyOn(storageService, 'commitReportBatch');
    await run();
    expect(store.getState().reportProjectionQueue).toMatchObject({ reportIds: missing, indexPending: true, attempts: 1 });
    await run();
    expect(store.getState().reportProjectionQueue.indexPending).toBe(false);
    expect(manager.writeReportIndex).toHaveBeenCalledTimes(2);
    expect(manager.writeReport).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
    expect(store.getState().reports).toBe(before.reports);
    expect(store.getState().reportRevisions).toBe(before.reportRevisions);
    expect(store.getState().dataRevision).toBe(before.dataRevision);
  });

  it('retains a failed month independently of the annual report, then retries without duplication', async () => {
    vi.spyOn(storageService, 'commitReportBatch').mockRejectedValueOnce(new Error('isolated failure'));
    await run();
    expect(store.getState().reports.map(r => r.periodKey)).toEqual(['yearly:2026']);
    expect(schedule.getState().results).toEqual(expect.arrayContaining([expect.objectContaining({ periodKey: 'monthly:2026-12', status: 'failed' })]));
    await run();
    expect(store.getState().reports).toHaveLength(2);
    expect(store.getState().dataRevision).toBe(62);
  });

  it('protects a complete year, including archived reports and estimated observations, over two passes', async () => {
    vi.setSystemTime(new Date('2027-01-03T15:00:00Z'));
    const points = Array.from({ length: 48 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, i === 0 ? 2 : 5 + (i - 1) * 7)).toISOString().slice(0, 10), totalAmount: 100 + i,
      ...(i === 1 || i === 2 ? { source: 'historical-backfill' as const, eventNote: '比例估算' } : {}),
    }));
    const weeks = Array.from({ length: 53 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, 1 + 7 * i));
      const iso = date.toISOString().slice(0, 10);
      const r = generateReport(points, 'weekly', iso, [], '2027-01-04');
      expect(r.periodKey).toBe('weekly:' + getISOWeekYear(date) + '-W' + String(getISOWeek(date)).padStart(2, '0'));
      return { ...r, isArchived: i % 3 === 0 };
    });
    const months = Array.from({ length: 12 }, (_, i) => generateReport(points, 'monthly',
      '2026-' + String(i + 1).padStart(2, '0') + '-01', [], '2027-01-04'));
    const reports = [...weeks, ...months, generateReport(points, 'yearly', '2026-06-01', [], '2027-01-04')];
    store.setState({ hydrated: false });
    store.setState({ history: points, reports, hydrated: true });
    await seed();
    schedule.setState({ enabled: { ...both, weekly: true } });
    const write = vi.spyOn(storageService, 'commitReportBatch');
    await run();
    await run();
    expect(write).not.toHaveBeenCalled();
    expect(store.getState().reports).toBe(reports);
    expect(store.getState().history).toBe(points);
    expect(store.getState().dataRevision).toBe(60);
  });
});
