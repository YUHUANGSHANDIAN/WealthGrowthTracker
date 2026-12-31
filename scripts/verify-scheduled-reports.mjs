#!/usr/bin/env node
// Windows only, from a disposable source copy with installed lockfile dependencies:
// node scripts/verify-scheduled-reports.mjs <new-run-directory> <built-frontend-directory>
// Keep the Cargo target, source copy and new run directory under one isolated parent.
// By default no task is registered. After explicit authorization, --manual-task
// also registers a unique, triggerless test task and leaves it disabled for review.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const [outArg, distArg, option] = process.argv.slice(2);
const manualTask = option === '--manual-task';
assert(process.argv.length === (manualTask ? 5 : 4), 'Unexpected verification arguments');
assert.equal(process.platform, 'win32');
assert(outArg && distArg && isAbsolute(process.env.CARGO_TARGET_DIR ?? ''), 'Specify a new run directory, frontend and isolated CARGO_TARGET_DIR');
const repo = realpathSync(join(import.meta.dirname, '..'));
assert(!existsSync(join(repo, '.wgt-local.json')), 'Use an isolated source copy');
if (existsSync(join(repo, '.git'))) {
  const origin = execFileSync('git', ['--no-optional-locks', 'remote', 'get-url', 'origin'],
    { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim();
  const source = origin.startsWith('file:///') ? fileURLToPath(origin) : origin;
  assert(/^[A-Za-z]:[\\/]/.test(source), 'Expected a clone with a local drive as origin');
  const local = realpathSync(source);
  assert.notEqual(local.toLowerCase(), repo.toLowerCase(), 'Clone must not point to itself');
  assert(existsSync(join(local, '.git')), 'Expected an existing local checkout as origin');
}
const parent = dirname(repo);
const target = realpathSync(process.env.CARGO_TARGET_DIR);
const frontendDist = realpathSync(distArg);
// An absolute Windows drive path is also a valid URL. A relative directory
// selects Tauri's embedded asset loader instead of a file:// directory index.
const assetsDir = relative(join(repo, 'src-tauri'), frontendDist).split(sep).join('/');
const output = resolve(outArg);
const inside = path => {
  const rel = relative(parent, path);
  return rel && !isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..';
};
assert(inside(target) && inside(frontendDist) && inside(output), 'All inputs must share the isolated parent');
assert.equal(dirname(target).toLowerCase(), parent.toLowerCase(), 'Cargo target must be an isolated sibling');
assert.notEqual(target.toLowerCase(), repo.toLowerCase());
assert.equal(realpathSync(dirname(output)).toLowerCase(), parent.toLowerCase(), 'Create a new sibling of the source copy');
const entry = readFileSync(join(frontendDist, 'index.html'), 'utf8').match(/src="\.\/(assets\/index-[\w-]+\.js)"/)?.[1];
assert(entry && existsSync(join(frontendDist, entry)), 'Missing built frontend module');
mkdirSync(output);
const config = join(output, 'app-directories');
const ledger = join(output, 'synthetic-ledger');
const webview = join(output, 'webview');
const exe = join(output, 'validation.exe');
const statePath = join(ledger, 'data', 'app-state.json');
const runId = randomUUID().replaceAll('-', '');
const identifier = 'org.wealthgrowthtracker.validation.' + runId;
const validationTask = 'WealthGrowthTracker.ScheduledReports.Validation.' + runId;
const argument = '--scheduled-reports';
const write = (file, obj) => writeFileSync(file, JSON.stringify(obj), { flag: 'wx' });
const read = file => JSON.parse(readFileSync(file, 'utf8'));
for (const path of [config, ledger, join(ledger, 'data'), webview]) mkdirSync(path);
write(join(config, 'storage-config.json'), { dataRootMode: 'custom', customDataRoot: ledger });

// The last due month changes at 00:00 UTC, equivalent to 08:00 in Shanghai.
const now = new Date();
const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
const month = date.slice(0, 7);
const periodKey = 'monthly:' + month;
const { outputFiles } = await build({
  entryPoints: [join(repo, 'tests/e2e/fixture.ts')], write: false, bundle: true, format: 'esm', platform: 'node',
});
const fixture = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const payload = fixture.syntheticStorage();
const snapshot = JSON.parse(payload.wealth_tracker_data).history.at(-1);
// Seed the same parent amounts the app would have persisted after hydration.
for (const channel of snapshot.channels) {
  if (channel.children?.length) {
    channel.amount = channel.children.reduce((sum, child) => sum + Math.round(child.amount * 100), 0) / 100;
  }
}
snapshot.totalAmount = snapshot.channels.reduce((sum, channel) => sum + Math.round(channel.amount * 100), 0) / 100;
const observation = date + 'T10:00:00+08:00';
const history = [{ ...snapshot, date, timestamp: Date.parse(observation), updatedAt: observation }];
const ledgerId = 'isolated-' + randomUUID();
const scheduleKey = 'wgt.report-schedule.v1.' + ledgerId;
payload.wealth_tracker_data = JSON.stringify({ channels: snapshot.channels, history });
payload.ledger_identity = JSON.stringify({ schemaVersion: 1, ledgerId, createdAt: month + '-01T00:00:00+08:00' });
payload.workspace_drafts = JSON.stringify({ schemaVersion: 1, drafts: [] });
payload.financial_reports = '[]';
write(statePath, { storageSchemaVersion: 1, appVersion: payload.app_version, revision: 1, updatedAt: now.toISOString(), payload });

// No installer is built. The test-only capability permits a graceful close of
// this hidden window. Neither app permissions nor the desktop profile change.
const override = {
  identifier,
  app: {
    appDirectoriesOverride: config,
    windows: [{ label: 'main', title: 'Scheduled reports validation', visible: false, width: 1200, height: 800 }],
    security: { capabilities: [{ identifier: 'validation', windows: ['main'], permissions: ['core:default', 'core:window:allow-close'] }] },
  },
  build: { frontendDist: assetsDir, beforeBuildCommand: '', devUrl: null },
  bundle: { active: false },
};
write(join(output, 'validation-config.json'), override);
execFileSync('cargo', [
  'build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'tauri/custom-protocol', '--bin', 'wealthgrowthtracker',
], { cwd: repo, env: { ...process.env, TAURI_CONFIG: JSON.stringify(override) }, windowsHide: true, stdio: 'inherit' });
copyFileSync(join(target, 'debug', 'wealthgrowthtracker.exe'), exe, constants.COPYFILE_EXCL);
const image = readFileSync(exe);
for (const marker of [identifier, config, entry]) {
  assert(image.includes(Buffer.from(marker)) || image.includes(Buffer.from(marker, 'utf16le')), 'Binary lacks isolated profile. Refusing launch.');
}
const binarySha256 = createHash('sha256').update(image).digest('hex');

async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

async function until(check, message, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(150);
  }
  throw new Error(message);
}

function launch(args, port) {
  const profile = read(join(config, 'storage-config.json'));
  assert.equal(profile.dataRootMode, 'custom');
  assert.equal(profile.customDataRoot, ledger);
  assert.equal(JSON.parse(read(statePath).payload.ledger_identity).ledgerId, ledgerId);
  assert.equal(createHash('sha256').update(readFileSync(exe)).digest('hex'), binarySha256);
  return spawn(exe, args, {
    cwd: output, windowsHide: true, stdio: 'inherit',
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: webview, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port },
  });
}

const invoke = (page, name) => page.evaluate(cmd => window.__TAURI_INTERNALS__.invoke(cmd), name);
const schedule = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), scheduleKey);
const state = () => read(statePath).payload;

// Re-read the exact Windows definition independently of the app. The sole
// optional Run call happens only after checking all action and user fields.
function inspectManualTask(enabled, invokeNow = false) {
  assert(manualTask);
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $name = $env:WGT_VALIDATION_TASK
    if ($name -cnotmatch '^WealthGrowthTracker\.ScheduledReports\.Validation\.[a-f0-9]{32}$') { throw 'Invalid task namespace' }
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $registered = $service.GetFolder('\').GetTask($name)
    $def = $registered.Definition
    [xml]$xml = $registered.Xml
    $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ($registered.Name -cne $name -or $registered.Enabled -ne ($env:WGT_VALIDATION_ENABLED -eq '1') -or
        $xml.Task.Principals.Principal.UserId -ne $currentSid -or $def.Principal.LogonType -ne 3 -or
        $def.Principal.RunLevel -ne 0 -or $def.Settings.WakeToRun -or $def.Triggers.Count -ne 0 -or
        $def.Actions.Count -ne 1 -or $def.Actions.Item(1).Path -ne $env:WGT_VALIDATION_EXE -or
        $def.Actions.Item(1).Arguments -cne '--scheduled-reports' -or $def.Actions.Item(1).WorkingDirectory) {
      throw 'Isolated task definition mismatch'
    }
    if ($env:WGT_VALIDATION_RUN -eq '1') { $null = $registered.Run($null) }
  `;
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, stdio: 'inherit', timeout: 30_000,
    env: { ...process.env, WGT_VALIDATION_TASK: validationTask, WGT_VALIDATION_EXE: exe,
      WGT_VALIDATION_ENABLED: enabled ? '1' : '0', WGT_VALIDATION_RUN: invokeNow ? '1' : '0' },
  });
}

async function verifyManualTask(page) {
  const initial = await invoke(page, 'report_scheduler_status');
  assert.equal(initial.taskName, validationTask);
  assert.equal(initial.enabled, false);
  assert.equal(initial.reason, '尚未注册本机任务');
  const toggle = async enabled => {
    const task = await page.evaluate(value =>
      window.__TAURI_INTERNALS__.invoke('report_scheduler_set_enabled', { enabled: value }), enabled);
    assert.equal(task.taskName, validationTask);
    assert.equal(task.enabled, enabled);
    inspectManualTask(enabled);
  };
  write(join(output, 'manual-task.json'), { taskName: validationTask, binarySha256, triggers: 0 });
  try {
    await toggle(true);
    await toggle(true);
    const previous = (await schedule(page)).lastCheckedAt.monthly;
    inspectManualTask(true, true);
    await page.waitForFunction(() => window.receivedTriggers === 2, undefined, { polling: 150 });
    await until(async () => Date.parse((await schedule(page)).lastCheckedAt.monthly) > Date.parse(previous),
      'Manual Windows task did not reach the isolated application');
  } finally {
    const status = await invoke(page, 'report_scheduler_status');
    assert.equal(status.taskName, validationTask);
    if (status.reason !== '尚未注册本机任务') await toggle(false);
  }
}

async function withApp(args, check) {
  const port = await availablePort();
  const app = launch(args, port);
  let browser;
  let page;
  try {
    const url = 'http://127.0.0.1:' + port;
    await until(async () => {
      assert.equal(app.exitCode, null, 'Isolated application exited before WebView2 was ready');
      return fetch(url + '/json/version', { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false);
    }, 'WebView2 did not start');
    browser = await chromium.connectOverCDP(url, { timeout: 12_000 });
    const context = browser.contexts()[0];
    page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 12_000 });
    await page.waitForURL(/^https?:\/\/tauri\.localhost\//, { timeout: 15_000 });
    console.log('Isolated origin:', new URL(page.url()).origin, 'scheduled:', args.length > 0);
    await page.locator('.workspace-content').waitFor({ state: 'attached' });
    assert.equal(resolve(await invoke(page, 'config_dir')).toLowerCase(), config.toLowerCase());
    assert.equal(resolve(await invoke(page, 'document_dir')).toLowerCase(), ledger.toLowerCase());
    assert.equal(await invoke(page, 'report_scheduler_ready'), true, 'Session locked, storage unavailable or insufficient space');
    const task = await invoke(page, 'report_scheduler_status');
    assert(task.supported && !task.enabled && task.arguments === argument);
    assert.equal(task.taskName, validationTask);
    assert.equal(resolve(task.executable).toLowerCase(), exe.toLowerCase());
    await check(page, port);
  } catch (error) {
    console.error('Native verification failed:', error);
    if (page && !page.isClosed()) {
      const diagnostic = await page.evaluate(() => ({
        protocol: location.protocol, readyState: document.readyState, ipc: !!window.__TAURI_INTERNALS__,
        appLoaded: !!document.querySelector('.workspace-content'), status: document.querySelector('[role=status]')?.textContent,
      })).catch(() => null);
      console.error('Isolated window:', diagnostic);
    }
    throw error;
  } finally {
    if (page && !page.isClosed()) {
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }))
        .catch(error => { if (!page.isClosed()) console.warn('Window close:', error.message ?? error); });
    }
    await browser?.close().catch(() => {});
    await until(() => app.exitCode !== null, 'Test window did not close gracefully. Only its isolated profile was used.', 15_000);
    assert.equal(app.exitCode, 0);
  }
}

await withApp([], async page => {
  assert.equal(JSON.parse(state().financial_reports).length, 0);
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    version: 1, enabled: { weekly: false, monthly: true, yearly: false }, lastCheckedAt: {}, results: [],
  })), scheduleKey);
  await sleep(500);
});
const baseline = state();
assert.equal(JSON.parse(baseline.financial_reports).length, 0);
const projected = join(ledger, 'reports', 'monthly', 'monthly-' + month + '-monthly-report');
await withApp([argument], async (page, port) => {
  await until(async () => (await schedule(page))?.results?.some(item =>
    item.periodKey === periodKey && item.status === 'created' && item.trigger === 'windows'),
  'Cold scheduled start did not create the expected month');
  await until(() => existsSync(projected + '.json') && existsSync(projected + '.html')
    && existsSync(join(ledger, 'reports', 'index.json')), 'Report projection is incomplete');
  const after = state();
  const reports = JSON.parse(after.financial_reports);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].periodKey, periodKey);
  assert.equal(read(projected + '.json').id, reports[0].id);
  assert.equal(Number(after.data_revision), Number(baseline.data_revision) + 1);
  assert.deepEqual(JSON.parse(after.wealth_tracker_data), JSON.parse(baseline.wealth_tracker_data));
  await page.evaluate(async () => {
    window.receivedTriggers = 0;
    const ipc = window.__TAURI_INTERNALS__;
    await ipc.invoke('plugin:event|listen', { event: 'scheduled-reports', target: { kind: 'Any' },
      handler: ipc.transformCallback(() => { window.receivedTriggers += 1; }) });
    location.hash = '#/review/reports';
  });
  const panel = page.getByRole('button', { name: /自动补报/ }).first();
  await panel.waitFor({ state: 'attached' });
  await panel.evaluate(el => el.click());
  await page.getByText(/Asia\/Shanghai/).first().waitFor({ state: 'attached' });
  const cursor = (await schedule(page)).lastCheckedAt.monthly;
  const second = launch([argument], port);
  await until(() => second.exitCode !== null, 'Second invocation did not exit');
  assert.equal(second.exitCode, 0);
  await page.waitForFunction(() => window.receivedTriggers === 1, undefined, { polling: 150 });
  // The cursor normally excludes already checked periods. An explicit
  // "skipped" result is also safe if a second pass checks that period again.
  await until(async () => {
    const { lastCheckedAt, results } = await schedule(page);
    return Date.parse(lastCheckedAt.monthly) > Date.parse(cursor)
      || results.some(item => item.periodKey === periodKey && item.status === 'skipped' && item.trigger === 'windows');
  }, 'Forwarded request did not complete');
  if (manualTask) await verifyManualTask(page);
  const repeated = state();
  for (const key of ['financial_reports', 'report_revision_state', 'wealth_tracker_data', 'data_revision']) {
    assert.equal(repeated[key], after[key], 'Repeated request modified ' + key);
  }
});
console.log(JSON.stringify({ binarySha256, isolatedProfile: true, coldScheduledLaunch: true, created: 1,
  forwarded: manualTask ? 2 : 1, duplicateWrites: 0, projections: true, taskRegistration: manualTask,
  ...(manualTask && { triggerlessTask: validationTask, taskLeftDisabled: true }) }));
