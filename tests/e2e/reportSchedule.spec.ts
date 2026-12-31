import { expect, test, type Page } from '@playwright/test';
import { STORAGE_KEYS } from '../../src/constants/storageKeys';
import { historyCoverage } from '../../src/features/history/historyView';
import { BROWSER_CANONICAL_KEY, BROWSER_DATABASE, BROWSER_STATE_STORE } from '../../src/services/storage/indexedDb';
import type { Channel, FinancialReport, HistoryPoint } from '../../src/types';
import { syntheticStorage } from './fixture';

async function readLedger(page: Page) {
  // Read the actual committed browser snapshot, never the retained legacy seed.
  const payload = await page.evaluate(({ name, store, key }) => new Promise<Record<string, string>>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction(store, 'readonly').objectStore(store).get(key);
      read.onsuccess = () => read.result?.payload ? resolve(read.result.payload) : reject(new Error('未找到已提交的账本快照'));
      read.onerror = () => reject(read.error);
      db.close();
    };
  }), { name: BROWSER_DATABASE, store: BROWSER_STATE_STORE, key: BROWSER_CANONICAL_KEY });
  return {
    reports: JSON.parse(payload[STORAGE_KEYS.financialReports]!) as FinancialReport[],
    revision: Number(payload[STORAGE_KEYS.dataRevision]),
    revisions: JSON.parse(payload[STORAGE_KEYS.reportRevisions]!).revisions as unknown[],
    data: JSON.parse(payload[STORAGE_KEYS.wealthTrackerData]!),
  };
}

function rollup(channels: Channel[]) {
  const sum = (items: { amount: number }[]) => items.reduce((cents, item) => cents + Math.round(item.amount * 100), 0) / 100;
  for (const parent of channels) {
    if (parent.children?.length) parent.amount = sum(parent.children);
  }
  return sum(channels);
}

async function openSchedule(page: Page, conflict = false) {
  const entries = syntheticStorage();
  const ledger = JSON.parse(entries[STORAGE_KEYS.wealthTrackerData]!) as { channels: Channel[]; history: HistoryPoint[] };
  // The visual seed stores zero on grouped parents. Build complete observations only in this test's private copy.
  rollup(ledger.channels);
  ledger.history = ledger.history.filter(point => point.date >= '2026-10-01');
  for (const point of ledger.history) {
    point.totalAmount = rollup(point.channels!);
    expect(historyCoverage(point).kind).toBe('reconciled');
  }
  if (conflict) {
    const latest = ledger.history.find(point => point.date === '2026-11-08')!;
    latest.channels!.find(parent => parent.children?.length)!.amount = 0;
    expect(historyCoverage(latest).kind).toBe('inconsistent');
  }
  entries[STORAGE_KEYS.wealthTrackerData] = JSON.stringify(ledger);
  await page.clock.setFixedTime(new Date('2026-12-01T07:59:00+08:00'));
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('schedule-seeded')) return;
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    sessionStorage.setItem('schedule-seeded', 'yes');
  }, entries);
  await page.goto('/#/review/reports');
  const settings = page.getByRole('button', { name: /^自动补报 ·/ });
  const panel = page.getByRole('dialog', { name: '自动补报' });
  const monthly = panel.getByRole('checkbox', { name: '月报' });
  const check = panel.getByRole('button', { name: '检查并重试' });
  await expect(settings).toBeVisible({ timeout: 30_000 });
  const before = await readLedger(page);
  expect(before.reports.map(r => r.periodKey)).toEqual(['monthly:2026-10']);
  await settings.click();
  await expect(monthly).not.toBeChecked();
  await expect(check).toBeDisabled();
  await monthly.check();
  await expect(panel.getByText('下次检查 2026-12-01 08:00')).toBeVisible();
  await check.click();
  await expect(panel.getByText(/^最近 .*已跳过/)).toBeVisible();
  expect(await readLedger(page)).toEqual(before);
  return { before, panel, settings, monthly, check };
}

test('财务报告开启月度补缺，跳过原件，到点新增一次并在刷新后读回', async ({ page }) => {
  const { before, panel, settings, monthly, check } = await openSchedule(page);
  await page.clock.setFixedTime(new Date('2026-12-01T08:00:00+08:00'));
  await check.click();
  await expect(panel.getByText(/^最近 .*已新增/)).toBeVisible();
  const after = await readLedger(page);
  expect(after.reports).toHaveLength(2);
  expect(after.reports.find(r => r.periodKey === 'monthly:2026-10')).toEqual(before.reports[0]);
  expect(after.reports.find(r => r.periodKey === 'monthly:2026-11')).toMatchObject({
    startDate: '2026-11-01', endDate: '2026-11-30', dataAsOf: '2026-11-08', revision: 1,
    automaticSource: { kind: 'history', baselineDate: '2026-10-15' },
  });
  expect(after.revision).toBe(before.revision + 1);
  expect(after.revisions).toHaveLength(before.revisions.length + 1);
  expect(after.data).toEqual(before.data);
  await panel.getByRole('button', { name: '关闭面板' }).click();
  await expect(page.getByText('2026-11-01 ~ 2026-11-30')).toBeVisible();
  await page.reload();
  await settings.click();
  await expect(monthly).toBeChecked();
  await expect(panel.getByText('下次检查 2027-01-01 08:00')).toBeVisible();
  await check.click();
  await expect(check).toBeEnabled();
  expect(await readLedger(page)).toEqual(after);
});

test('当月最新快照父子渠道冲突时保持待补，重试也不替换旧月报或降级取数', async ({ page }) => {
  const { before, panel, check } = await openSchedule(page, true);
  await page.clock.setFixedTime(new Date('2026-12-01T08:00:00+08:00'));
  for (let attempt = 0; attempt < 2; attempt++) {
    await check.click();
    await expect(check).toBeEnabled();
    await expect(panel.getByText(/^最近 .*待补 .*来源金额或渠道构成冲突/)).toBeVisible();
    await expect(panel.getByText('monthly:2026-11', { exact: true })).toBeVisible();
    expect(await readLedger(page)).toEqual(before);
  }
});
