import { useEffect, useRef } from 'react';
import { isTauri } from '../services/storage';
import { useAppStore } from '../store/appStore';
import { checkScheduledReports, refreshNativeTask, resetScheduleForLedger } from '../store/reportScheduler';

export function useReportSchedule() {
  const ready = useAppStore(s => s.hydrated && !s.recoveryError);
  const locked = useAppStore(s => s.locked);
  const ledger = useAppStore(s => s.ledgerIdentity.ledgerId);
  const wasLocked = useRef(false);

  useEffect(() => {
    if (!ready) return;
    if (locked) { wasLocked.current = true; return; }
    const initial = wasLocked.current ? 'unlock' : 'startup';
    wasLocked.current = false;
    resetScheduleForLedger();
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let timer = 0;
    const tick = () => {
      timer = window.setTimeout(() => {
        if (!cancelled) {
          void checkScheduledReports('timer');
          tick();
        }
      }, 60_000 - Date.now() % 60_000 + 100);
    };
    const resume = () => {
      if (document.visibilityState !== 'hidden') void checkScheduledReports('resume');
    };
    const start = async () => {
      if (!isTauri()) return checkScheduledReports(initial);
      const { listen } = await import('@tauri-apps/api/event');
      const { invoke } = await import('@tauri-apps/api/core');
      if (cancelled) return;
      const take = async (first: boolean) => {
        const requested = await invoke<boolean>('report_scheduler_take_trigger');
        if (!cancelled && (first || requested)) await checkScheduledReports(requested ? 'windows' : initial);
      };
      const stop = await listen('scheduled-reports', () => { void take(false).catch(() => {}); });
      if (cancelled) { stop(); return; }
      unsubscribe = stop;
      void refreshNativeTask();
      await take(true);
    };
    // Defer through a microtask so React StrictMode cannot consume a cold trigger twice.
    void Promise.resolve().then(() => { if (!cancelled) return start(); })
      .catch(() => { if (!cancelled) void checkScheduledReports(initial); });
    tick();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('focus', resume);
    return () => {
      cancelled = true;
      unsubscribe?.();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('focus', resume);
    };
  }, [ready, locked, ledger]);
}
