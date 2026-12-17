import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { generateReport } from '../../src/features/reports/generate';
import { CommandPalette } from '../../src/features/workspace/CommandPalette';
import { useAppStore } from '../../src/store/appStore';
import { useNavigationStore } from '../../src/store/navigationStore';
import type { Channel, HistoryPoint } from '../../src/types';

const { history: initialHistory, reports: initialReports } = useAppStore.getState();

beforeEach(() => useNavigationStore.getState().navigate({ tab: 'overview' }));
afterEach(() => {
  cleanup();
  useAppStore.setState({ history: initialHistory, reports: initialReports });
  useNavigationStore.getState().navigate({ tab: 'overview' });
});

it('updates the report status when its source snapshot changes', () => {
  const channels: Channel[] = [{
    id: 'test-bank', name: '测试渠道', emoji: '🏦', color: '#123456',
    amount: 100, isParent: true, isExpanded: true, children: [],
  }];
  const snapshot: HistoryPoint = { date: '2026-12-15', totalAmount: 100, channels };
  const baseline: HistoryPoint = {
    date: '2026-11-30', totalAmount: 90, channels: channels.map(channel => ({ ...channel, amount: 90 })),
  };
  const history = [baseline, snapshot];
  const report = generateReport(history, 'monthly', snapshot.date, channels, snapshot.date);
  useAppStore.setState({ history, reports: [report] });
  render(<CommandPalette open onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('搜索本地内容'), { target: { value: report.title } });
  expect(screen.getByRole('button', { name: /已验证/ })).toBeInTheDocument();

  act(() => useAppStore.setState({ history: [baseline] }));
  expect(screen.getByRole('button', { name: /待核对/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /已验证/ })).not.toBeInTheDocument();
});

describe('local settings search', () => {
  it('matches an appearance keyword and opens the linked category', () => {
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('搜索本地内容'), { target: { value: '深色' } });
    fireEvent.click(screen.getByRole('button', { name: /设置 · 外观偏好/ }));
    expect(useNavigationStore.getState().settingsSection).toBe('appearance');
    expect(window.location.hash).toBe('#/settings?section=appearance');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('opens a security category using Enter and a PIN keyword', () => {
    render(<CommandPalette open onClose={vi.fn()} />);
    const search = screen.getByLabelText('搜索本地内容');
    fireEvent.change(search, { target: { value: 'pin' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(useNavigationStore.getState().tab).toBe('settings');
    expect(useNavigationStore.getState().settingsSection).toBe('account');
  });
});
