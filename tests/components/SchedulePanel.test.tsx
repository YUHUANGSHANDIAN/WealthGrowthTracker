import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SchedulePanel } from '../../src/features/reports/SchedulePanel';

const scheduler = vi.hoisted(() => ({
  enabled: { weekly: true, monthly: false, yearly: true },
  busy: false, message: '',
  results: [
    { reportType: 'weekly', periodKey: 'weekly:2026-W53', status: 'pending', reason: '等待手工草稿',
      checkedAt: '2027-01-03T15:00:30Z', dueAt: '2027-01-03T15:00:00Z', trigger: 'startup', attempts: 1 },
    { reportType: 'yearly', periodKey: 'yearly:2026', status: 'skipped', reason: '已存在年报',
      checkedAt: '2027-01-01T00:01:00Z', dueAt: '2027-01-01T00:00:00Z', trigger: 'startup', attempts: 1 },
  ],
  task: { supported: true, enabled: false, taskName: 'SyntheticTask', executable: 'synthetic.exe', arguments: '--check', reason: null },
  setEnabled: vi.fn(), run: vi.fn(async () => {}), setTaskEnabled: vi.fn(async () => {}),
}));
vi.mock('../../src/store/reportScheduler', () => ({ useReportScheduler: () => scheduler }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function open() {
  render(<SchedulePanel />);
  fireEvent.click(screen.getByRole('button', { name: /自动补报/ }));
}

describe('自动补报设置', () => {
  it('显示北京时间、当前启用类型、各自下次执行以及延后原因，打开时不修改配置', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-04T01:00:00Z'));
    open();
    expect(screen.getByText(/Asia\/Shanghai/)).toBeVisible();
    expect(screen.getByText(/2027-01-10 23:00/)).toBeVisible();
    expect(screen.getByText(/2028-01-01 08:00/)).toBeVisible();
    expect(screen.getAllByText(/等待手工草稿/)[0]).toBeVisible();
    expect(screen.getAllByText(/已存在年报/)[0]).toBeVisible();
    expect(scheduler.run).not.toHaveBeenCalled();
    expect(scheduler.setEnabled).not.toHaveBeenCalled();
    expect(scheduler.setTaskEnabled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /检查并重试/ }));
    expect(scheduler.run).toHaveBeenCalledOnce();
    expect(scheduler.setTaskEnabled).not.toHaveBeenCalled();
  });

  it('应用内启用与计划任务分开，未确认不得注册系统任务', () => {
    open();
    fireEvent.click(screen.getByRole('checkbox', { name: /月报/ }));
    expect(scheduler.setEnabled).toHaveBeenCalledWith('monthly', true);
    fireEvent.click(screen.getByRole('button', { name: '启用 Windows 任务' }));
    expect(scheduler.setTaskEnabled).not.toHaveBeenCalled();
    expect(screen.getAllByText(/SyntheticTask/)[0]).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(scheduler.setTaskEnabled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '启用 Windows 任务' }));
    fireEvent.click(screen.getByRole('button', { name: '确认启用' }));
    expect(scheduler.setTaskEnabled).toHaveBeenCalledWith(true);
  });
});
