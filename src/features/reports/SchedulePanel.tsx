import { useEffect, useState } from 'react';
import { formatInTimeZone } from 'date-fns-tz';
import { ConfirmDialog, Modal } from '../../components/ui/Modal';
import { Badge, Button } from '../../components/ui/primitives';
import { useReportScheduler } from '../../store/reportScheduler';
import { nextScheduleTarget, REPORT_TYPES, SCHEDULE_ZONE } from './schedule';

const types = {
  weekly: ['周报', '周日 23:00 检查当周'],
  monthly: ['月报', '每月 1 日 08:00 检查上月'],
  yearly: ['年报', '1 月 1 日 08:00 检查上年'],
} as const;
const status = { created: '已新增', skipped: '已跳过', pending: '待补', review: '待核对', failed: '失败' };
const triggers: Record<string, string> = {
  startup: '启动', resume: '恢复', unlock: '解锁', timer: '定时', manual: '手动', windows: 'Windows 任务', retry: '重试',
};
const localTime = (iso: string) => Number.isFinite(Date.parse(iso))
  ? formatInTimeZone(iso, SCHEDULE_ZONE, 'yyyy-MM-dd HH:mm') : '时间未知';

export function SchedulePanel() {
  const { enabled, busy, message, task, results, setEnabled, run, setTaskEnabled } = useReportScheduler();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => new Date().toISOString());
  const [selection, setSelection] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<'enable' | 'disable' | 'history' | null>(null);
  const [error, setError] = useState('');
  const enabledCount = REPORT_TYPES.filter(type => enabled[type]).length;
  const latest = new Set<string>();
  const unresolved = results.filter(result => {
    if (latest.has(result.periodKey)) return false;
    latest.add(result.periodKey);
    return result.status !== 'created' && result.status !== 'skipped';
  });
  const approved = unresolved.filter(r => r.canApprove && enabled[r.reportType] && selection.includes(r.periodKey)).map(r => r.periodKey);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);

  function close() {
    setConfirm(null);
    setSelection([]);
    setOpen(false);
  }

  async function execute(action: () => Promise<void>) {
    if (busy) return;
    setNow(new Date().toISOString());
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作未完成，请稍后重试'); }
  }

  const taskAction = confirm === 'enable' ? '启用' : '停用';
  return (
    <>
      <button type="button" aria-haspopup="dialog" className="font-medium text-[var(--positive)] underline underline-offset-2"
        onClick={() => { setNow(new Date().toISOString()); setOpen(true); }}>
        自动补报 · {enabledCount ? '已启用 ' + enabledCount + ' 类' : '未开启'}
        {unresolved.length > 0 && ' · 待处理 ' + unresolved.length}
      </button>
      <Modal open={open} onClose={close} title="自动补报" size="lg" footer={
        <>
          <Button variant="ghost" onClick={close}>关闭面板</Button>
          <Button disabled={busy || !enabledCount} onClick={() => void execute(() => run())}>
            {busy ? '检查中…' : '检查并重试'}
          </Button>
        </>
      }>
        <div className="space-y-4 text-sm text-slate-700">
          <div>
            <p className="font-medium">北京时间 · {SCHEDULE_ZONE}（UTC+08:00）</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              应用运行时会检查已开启的类型，只补缺失报告。已有报告和日快照保持原样，手工草稿优先。首次检查会回看有记录的历史，大批缺口需另行确认。
            </p>
          </div>
          <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] px-3">
            {REPORT_TYPES.map(type => {
              const last = results.find(r => r.reportType === type);
              return (
                <div key={type} className="py-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                      <input type="checkbox" className="h-4 w-4 accent-emerald-700" checked={enabled[type]} disabled={busy}
                        onChange={event => setEnabled(type, event.target.checked)} />
                      {types[type][0]}
                    </label>
                    <span className="text-xs text-slate-600">{types[type][1]}</span>
                  </div>
                  <p className="text-xs tabular-nums">{enabled[type]
                    ? '下次检查 ' + localTime(nextScheduleTarget(type, now).dueAt) : '已关闭'}</p>
                  <p className="text-xs text-slate-600">{last
                    ? '最近 ' + localTime(last.checkedAt) + ' · ' + status[last.status] + ' · ' + last.reason : '暂无检查记录'}</p>
                </div>
              );
            })}
          </div>
          {(error || message) && <p role="status" className="break-words text-[var(--warning)]">{error || message}</p>}

          {unresolved.length > 0 && <section className="space-y-2">
            <h3 className="font-semibold">待补与核对 · {unresolved.length}</h3>
            <ul className="max-h-52 space-y-2 overflow-y-auto text-xs">
              {unresolved.map(result => (
                <li key={result.periodKey} className="rounded-lg bg-[var(--panel-muted)] p-2">
                  <div className="flex items-center gap-2">
                    {result.canApprove && <input type="checkbox" aria-label={'补查 ' + result.periodKey}
                      checked={selection.includes(result.periodKey)} disabled={busy || !enabled[result.reportType]}
                      onChange={event => setSelection(event.target.checked
                        ? [...selection, result.periodKey] : selection.filter(key => key !== result.periodKey))} />}
                    <span className="font-medium">{result.periodKey}</span>
                    <Badge tone={result.status === 'failed' ? 'red' : 'amber'}>{status[result.status]}</Badge>
                  </div>
                  <p className="mt-1">{result.reason}</p>
                  {result.retryAt && <p>下次重试 {localTime(result.retryAt)}</p>}
                </li>
              ))}
            </ul>
            {unresolved.some(r => r.canApprove) && <Button size="sm" variant="outline" disabled={busy || !approved.length}
              onClick={() => setConfirm('history')}>补查所选历史周期（{approved.length}）</Button>}
          </section>}

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">应用关闭后</h3>
              {task?.supported && <Button variant="outline" size="sm" disabled={busy || (!enabledCount && !task.enabled)}
                onClick={() => setConfirm(task.enabled ? 'disable' : 'enable')}>
                {task.enabled ? '停用 Windows 任务' : '启用 Windows 任务'}
              </Button>}
            </div>
            <p className="text-xs leading-relaxed text-slate-600">{task?.reason || (task?.supported
              ? (task.enabled ? 'Windows 任务已启用。' : 'Windows 任务尚未启用。') + '任务可在当前用户登录且解锁时启动应用。关机、睡眠或锁定期间错过的检查将延后。'
              : '当前仅可确认应用内检查。关闭后启动需要 Windows 桌面版计划任务。')}</p>
          </section>

          {results.length > 0 && <details>
            <summary className="cursor-pointer font-medium">检查记录</summary>
            <ul className="mt-2 max-h-52 divide-y divide-[var(--line)] overflow-y-auto text-xs">
              {results.map((r, index) => (
                <li key={r.periodKey + ':' + index} className="space-y-1 py-2">
                  <p>{r.periodKey} · {status[r.status]} · {triggers[r.trigger] ?? r.trigger}</p>
                  <p className="text-slate-600">计划 {localTime(r.dueAt)} · 检查 {localTime(r.checkedAt)}</p>
                  <p>{r.reason}</p>
                </li>
              ))}
            </ul>
          </details>}
        </div>
      </Modal>

      <ConfirmDialog open={confirm !== null} danger={false}
        title={confirm === 'history' ? '确认补查历史周期' : taskAction + ' Windows 计划任务'}
        message={confirm === 'history' ? (
          <div>
            <p>仅对下列历史缺口重新核对资料。符合条件时会新增报告，保留已有记录。</p>
            <p className="mt-2 break-words">{approved.join('、')}</p>
          </div>
        ) : (
          <div className="space-y-2 break-all">
            <p>{task?.taskName}</p>
            <p>{task?.executable} {task?.arguments}</p>
            <p>使用当前用户的普通权限。周日 23:00、每月 1 日 08:00、登录和解锁时触发。不会主动唤醒电脑。</p>
            <p>可在此处停用系统任务，应用内各类型开关独立保留。</p>
          </div>
        )}
        confirmLabel={confirm === 'history' ? '确认补查' : '确认' + taskAction}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (confirm === 'history') {
            if (approved.length) void execute(() => run(approved));
            setSelection([]);
          } else if (confirm && task?.supported) void execute(() => setTaskEnabled(confirm === 'enable'));
        }} />
    </>
  );
}
