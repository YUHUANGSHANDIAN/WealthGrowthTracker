import { create } from 'zustand';
import type { ReportType } from '../types';
import { canonicalJson } from '../utils/canonicalHash';
import { normalizeChannelAmounts } from '../utils/channels';
import { STORAGE_KEYS as keys } from '../constants/storageKeys';
import { isTauri, storageService, StorageRecoveryError } from '../services/storage';
import { reportFileBase } from '../features/reports/reportFile';
import { prepareAutomaticReport } from '../features/reports/transaction';
import {
  REPORT_TYPES, nextRetryAt, planSchedule, scheduleDraftKeys, scheduleExcludedKeys,
  scheduleTargetForKey, scheduleReportKeys, type ScheduleItem, type ScheduleTarget,
} from '../features/reports/schedule';
import { beginLedgerMaintenance, commitScheduledProposal, useAppStore } from './appStore';

type Trigger = 'startup' | 'timer' | 'windows' | 'resume' | 'unlock' | 'manual' | 'retry';
type Cursor = Partial<Record<ReportType, string>>;
export interface ScheduleResult extends ScheduleTarget {
  status: 'created' | 'skipped' | 'review' | 'pending' | 'failed';
  reason: string;
  trigger: Trigger;
  checkedAt: string;
  attempts: number;
  retryAt?: string;
  canApprove?: boolean;
  checkedRevision?: number;
  heldByDraft?: boolean;
  disappeared?: boolean;
  waitingForSession?: boolean;
}
interface Settings {
  enabled: Record<ReportType, boolean>;
  lastCheckedAt: Cursor;
  results: ScheduleResult[];
}
interface NativeTask {
  supported: boolean;
  enabled: boolean;
  taskName: string;
  executable: string;
  arguments: string;
  reason: string | null;
}
interface Scheduler extends Settings {
  ledgerId: string;
  task: NativeTask | null;
  busy: boolean;
  message: string;
  setEnabled: (type: ReportType, value: boolean) => void;
  setTaskEnabled: (enabled: boolean) => Promise<void>;
  run: (approvedKeys?: string[]) => Promise<void>;
}

const defaults = (): Settings => ({
  enabled: { weekly: false, monthly: false, yearly: false }, results: [], lastCheckedAt: {},
});
const app = useAppStore.getState;
const active = (ledgerId: string) => {
  const s = app();
  return s.hydrated && !s.recoveryError && !s.locked && s.saveStatus === 'saved' &&
    !!ledgerId && s.ledgerIdentity.ledgerId === ledgerId;
};
const pending = (item: ScheduleResult) => item.status !== 'skipped' && item.status !== 'created';
const native = async <T>(command: string, args?: Record<string, unknown>) =>
  (await import('@tauri-apps/api/core')).invoke<T>(command, args);

let observedSchedule: string | null = null;

function scheduleChanged(ledgerId: string) {
  return storageService.readSchedule(ledgerId) !== observedSchedule;
}

function save(ledgerId: string, { enabled, lastCheckedAt, results }: Settings) {
  if (scheduleChanged(ledgerId)) throw new Error('其他窗口已更新调度设置');
  const serialized = JSON.stringify({ version: 1, enabled, lastCheckedAt, results });
  storageService.writeSchedule(ledgerId, serialized);
  observedSchedule = serialized;
}

export const useReportScheduler = create<Scheduler>((set, get) => ({
  ...defaults(), ledgerId: '', task: null, busy: false, message: '',
  setEnabled(type, value) {
    const state = get();
    if (state.busy || !active(state.ledgerId)) {
      set({ message: '请等待账本解锁并保存后再修改设置' });
      return;
    }
    try {
      if (scheduleChanged(state.ledgerId)) {
        resetScheduleForLedger();
        set({ message: '已同步其他窗口的设置，请核对开关' });
        return;
      }
      const enabled = { ...state.enabled, [type]: value };
      save(state.ledgerId, { ...state, enabled });
      set({ enabled, message: value ? '已开启，将检查到期周期' : '已暂停该类自动补报' });
      if (value) void checkScheduledReports('startup');
    } catch {
      set({ message: '调度设置未保存，请检查本机存储权限' });
    }
  },
  async setTaskEnabled(enabled) {
    if (!isTauri() || get().busy || !active(get().ledgerId)) return;
    set({ busy: true });
    try {
      const task = await native<NativeTask>('report_scheduler_set_enabled', { enabled });
      set({ task, message: task.reason ?? (task.enabled ? 'Windows 任务已启用' : 'Windows 任务已停用') });
    } catch {
      set({ message: '无法更改 Windows 任务，请检查权限和程序位置' });
    } finally { set({ busy: false }); }
  },
  run: approved => checkScheduledReports('manual', approved),
}));

let generation = 0;

export function resetScheduleForLedger() {
  generation++;
  const ledgerId = app().ledgerIdentity.ledgerId;
  const state = defaults();
  let message = '';
  try {
    const raw = storageService.readSchedule(ledgerId);
    observedSchedule = raw;
    if (raw) {
      const saved = JSON.parse(raw) as Settings & { version: number };
      if (saved.version !== 1 || !Array.isArray(saved.results) ||
          !REPORT_TYPES.every(t => typeof saved.enabled[t] === 'boolean' &&
            (saved.lastCheckedAt[t] === undefined || Number.isFinite(Date.parse(saved.lastCheckedAt[t]!)))) ||
          !saved.results.every(r => typeof r.periodKey === 'string' && scheduleTargetForKey(r.periodKey)?.reportType === r.reportType &&
            typeof r.reason === 'string' && typeof r.checkedAt === 'string' && Number.isSafeInteger(r.attempts) &&
            ['created', 'skipped', 'review', 'pending', 'failed'].includes(r.status))) throw new Error();
      state.enabled = saved.enabled;
      state.lastCheckedAt = saved.lastCheckedAt;
      state.results = saved.results;
    }
  } catch { message = '调度配置无法读取，已暂停，请核对本机存储'; }
  useReportScheduler.setState({ ...state, ledgerId, busy: false, message, task: null });
}

export async function refreshNativeTask() {
  if (!isTauri()) return;
  try { useReportScheduler.setState({ task: await native<NativeTask>('report_scheduler_status') }); }
  catch { useReportScheduler.setState({ message: '未能读取 Windows 调度状态' }); }
}

function protectedKeys() {
  const s = app();
  return {
    draftKeys: scheduleDraftKeys(s.ledgerIdentity.ledgerId, s.reports, s.workspaceDrafts.drafts),
    excludedKeys: scheduleExcludedKeys(s.reportRevisions.revisions, s.reports),
  };
}

function guardInsert(item: ScheduleItem) {
  const { draftKeys, excludedKeys } = protectedKeys();
  if (!active(item.ledgerId) || scheduleChanged(item.ledgerId) || !useReportScheduler.getState().enabled[item.reportType] ||
      excludedKeys.includes(item.periodKey) || draftKeys.some(k => k === '*' || k === item.periodKey || k === item.reportType + ':*')) {
    throw new Error('账本或手工操作已变化');
  }
}

async function verifyLedger() {
  const s = app();
  const values = [
    [keys.ledgerIdentity, s.ledgerIdentity], [keys.dataRevision, s.dataRevision],
    [keys.workspaceDrafts, s.workspaceDrafts], [keys.financialReports, s.reports],
    [keys.wealthTrackerData, { channels: s.channels, history: s.history }],
    [keys.reportRevisions, s.reportRevisions],
  ] as const;
  for (const [key, expected] of values) {
    const raw = await storageService.getJSON<unknown>(key);
    if (key === keys.wealthTrackerData && raw && typeof raw === 'object' && 'channels' in raw && Array.isArray(raw.channels)) {
      raw.channels = normalizeChannelAmounts(raw.channels);
    }
    if (canonicalJson(raw) !== canonicalJson(expected)) throw new Error('账本已变化，请重新加载');
  }
}

type Outcome = Pick<ScheduleResult, 'status' | 'reason' | 'canApprove'>;
async function insert(item: ScheduleItem): Promise<Outcome> {
  if (item.action === 'skip') return { status: 'skipped', reason: item.reason };
  if (item.action !== 'check') return { status: item.action, reason: item.reason, canApprove: item.canApprove };
  const release = beginLedgerMaintenance('正在核对缺失报告');
  try {
    await storageService.flush();
    await verifyLedger();
    guardInsert(item);
    const s = app();
    const result = prepareAutomaticReport({ ...s, baseRevision: s.dataRevision }, item, new Date().toISOString());
    if (result.action !== 'create') return { status: result.action === 'skip' ? 'skipped' : 'pending', reason: result.reason };
    if (isTauri() && !await native<boolean>('report_scheduler_ready')) {
      return { status: 'pending', reason: '系统会话、数据根或磁盘空间暂不可用' };
    }
    await commitScheduledProposal(result.proposal, () => guardInsert(item));
    return { status: 'created', reason: result.reason };
  } catch (error) {
    if (error instanceof StorageRecoveryError) useAppStore.setState({ recoveryError: error.message });
    return { status: 'failed', reason: '未确认写入，请核对账本、备份和存储权限后重试' };
  } finally { release(); }
}

async function syncProjections(ledgerId: string, inspect: boolean) {
  const manager = storageService.getDesktopManager();
  if (!manager || !active(ledgerId) || app().maintenanceLabel) return;
  await storageService.verifyReportStorage();
  if (inspect && app().reports.length) {
    const release = beginLedgerMaintenance('正在检查报告导出');
    try {
      const reports = app().reports;
      const { missing, indexMissing } = await manager.missingReportFiles(reports.map(r =>
        ({ id: r.id, kind: r.reportType, base: reportFileBase(r) })));
      const queue = app().reportProjectionQueue;
      if (missing.some(id => !queue.reportIds.includes(id)) || (indexMissing && !queue.indexPending)) {
        await verifyLedger();
        const updated = { ...queue, generation: queue.generation + 1, indexPending: true,
          reportIds: [...new Set([...queue.reportIds, ...missing])] };
        if (!active(ledgerId)) return;
        await storageService.setBatch([{ key: keys.reportProjectionQueue, value: JSON.stringify(updated) }]);
        useAppStore.setState({ reportProjectionQueue: updated });
      }
    } finally { release(); }
  }
  const queue = app().reportProjectionQueue;
  if (active(ledgerId) && (queue.indexPending || queue.reportIds.length)) await app().retryReportProjection();
}

export async function checkScheduledReports(trigger: Trigger, approved: string[] = []) {
  const { getState } = useReportScheduler;
  const initial = getState();
  if (initial.busy || !initial.ledgerId) return;
  // In another browser tab a user may have disabled a type or resolved a backlog.
  // Never resubmit a stale selection or replace that tab's cursor.
  try {
    if (scheduleChanged(initial.ledgerId)) {
      resetScheduleForLedger();
      approved = [];
    }
  } catch {
    useReportScheduler.setState({ message: '调度配置无法读取，已暂停，请核对本机存储' });
    return;
  }
  const currentGeneration = generation;
  const setState = (patch: Partial<Scheduler>) => {
    if (generation === currentGeneration) useReportScheduler.setState(patch);
  };
  const { ledgerId, enabled, lastCheckedAt, results } = getState();
  if (!REPORT_TYPES.some(type => enabled[type])) return;
  if (!active(ledgerId) || app().maintenanceLabel) {
    setState({ message: '等待解锁、恢复或保存完成后再检查' });
    return;
  }
  const checkedAt = new Date().toISOString();
  const manual = trigger === 'manual';
  const present = new Set(app().reports.flatMap(scheduleReportKeys));
  const missingSettled = results.filter(r => (r.disappeared || !pending(r)) && !present.has(r.periodKey));
  const unresolved = results.filter(pending);
  const protectedAtStart = protectedKeys();
  const held = (r: ScheduleTarget) => protectedAtStart.draftKeys.some(k =>
    k === '*' || k === r.reportType + ':*' || k === r.periodKey);
  const retryable = unresolved.filter(r => manual || trigger === 'unlock' ||
    (r.waitingForSession && (trigger === 'windows' || trigger === 'resume')) ||
    (r.status === 'pending' && (trigger === 'startup' || r.checkedRevision !== app().dataRevision || (r.heldByDraft && !held(r)))) ||
    (r.status === 'review' ? trigger !== 'timer' : r.retryAt && r.retryAt <= checkedAt));
  const approvedKeys = approved.filter(k => unresolved.some(r => r.periodKey === k && r.canApprove));
  setState({ busy: true });
  try {
    const s = app();
    const items = planSchedule({ ledgerId, nowIso: checkedAt, history: s.history, reports: s.reports,
      timezone: s.profile.defaultTimezone, enabled, lastCheckedAt, ...protectedAtStart,
      excludedKeys: [...protectedAtStart.excludedKeys, ...missingSettled.map(r => r.periodKey)],
      approvedKeys, pendingKeys: [...retryable, ...(trigger === 'timer' ? [] : missingSettled)].map(i => i.periodKey),
      reviewKeys: retryable.filter(i => i.canApprove).map(i => i.periodKey) });
    const id = () => generation === currentGeneration && getState().ledgerId === ledgerId;
    const retryExport = app().reportProjectionQueue;
    const exportDue = retryExport.indexPending && (trigger !== 'timer' || retryExport.attempts < 4);
    const waiting = isTauri() && !!(items.length || exportDue || manual || trigger === 'startup' || trigger === 'windows')
      && !await native<boolean>('report_scheduler_ready');
    const waitMessage = '等待 Windows 会话解锁、已有数据根及可用磁盘空间';
    const next = new Map(results.map(r => [r.periodKey, r]));
    let inserts = 0;
    for (const item of items) {
      if (!id() || !active(ledgerId) || app().maintenanceLabel) return;
      const waitingForSession = waiting && item.action === 'check';
      const outcome: Outcome = waitingForSession ? { status: 'pending', reason: waitMessage } : await insert(item);
      const { reportType, periodKey, startDate, endDate, dueAt } = item;
      const previous = next.get(periodKey);
      const attempts = previous && pending(previous) ? previous.attempts + 1 : 1;
      const retryAt = outcome.status === 'pending' || outcome.status === 'failed' ? nextRetryAt(attempts, checkedAt) : undefined;
      next.delete(periodKey);
      next.set(periodKey, { reportType, periodKey, startDate, endDate, dueAt, ...outcome, attempts,
        checkedAt, trigger, retryAt, waitingForSession, checkedRevision: app().dataRevision, heldByDraft: held(item),
        disappeared: missingSettled.some(r => r.periodKey === periodKey) });
      if (outcome.status === 'created' && ++inserts % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!id() || !active(ledgerId)) return;
    const cursor = { ...lastCheckedAt };
    for (const type of REPORT_TYPES) {
      if (enabled[type] && (!cursor[type] || Date.parse(cursor[type]!) <= Date.parse(checkedAt))) cursor[type] = checkedAt;
    }
    const ordered = [...next.values()].sort((a, b) => b.checkedAt.localeCompare(a.checkedAt) || b.dueAt.localeCompare(a.dueAt));
    let settledCount = 0;
    const kept = ordered.filter(r => pending(r) || ++settledCount <= 180);
    const settings = { enabled, lastCheckedAt: cursor, results: kept };
    if (items.length || trigger !== 'timer') save(ledgerId, settings);
    setState({ ...settings, message: waiting ? waitMessage : items.length ? '检查 ' + items.length + ' 期，新增 ' + inserts + ' 份'
      : '当前没有新的到期周期' });
    if (waiting) return;
    if (inserts || exportDue || manual || trigger === 'startup' || trigger === 'windows') {
      await syncProjections(ledgerId, manual || trigger === 'startup' || trigger === 'windows');
      if (app().reportProjectionQueue.lastError) setState({ message: '主数据已保存，报告文件待重试' });
    }
  } catch (error) {
    if (error instanceof StorageRecoveryError) useAppStore.setState({ recoveryError: error.message });
    setState({ message: '检查未完成，请核对存储、导出队列和 Windows 调度状态' });
  } finally {
    if (getState().ledgerId === ledgerId) setState({ busy: false });
  }
}
