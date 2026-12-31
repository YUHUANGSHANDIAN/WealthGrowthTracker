//! Scheduled invocations can only ask the existing ledger to check for work.
//! The webview owns the business clock, manual edits and report transaction.
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(windows)]
pub(crate) mod instance;
#[cfg(windows)]
mod task;

const ARGUMENT: &str = "--scheduled-reports";
#[cfg(any(windows, test))]
const MARKER: &str = "WealthGrowthTracker scheduled report check v1";

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Launch {
    Interactive,
    Scheduled,
}

#[cfg(any(windows, test))]
pub(crate) fn parse_launch(args: &[&str]) -> Option<Launch> {
    match args {
        [] => Some(Launch::Interactive),
        [ARGUMENT] => Some(Launch::Scheduled),
        _ => None,
    }
}

#[derive(Default)]
pub(crate) struct Pending(AtomicBool);

impl Pending {
    #[cfg(any(windows, test))]
    fn trigger(&self) {
        self.0.store(true, Ordering::Release);
    }

    fn take(&self) -> bool {
        self.0.swap(false, Ordering::AcqRel)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    supported: bool,
    enabled: bool,
    task_name: String,
    executable: String,
    arguments: &'static str,
    reason: Option<String>,
}

async fn status(identifier: String, enabled: Option<bool>) -> Result<Status, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || task::query(&identifier, enabled))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = identifier;
        if enabled.is_some() {
            return Err("此平台不支持 Windows 计划任务".into());
        }
        Ok(Status {
            supported: false,
            enabled: false,
            task_name: String::new(),
            executable: String::new(),
            arguments: ARGUMENT,
            reason: Some("此平台仅支持应用内检查".into()),
        })
    }
}

#[tauri::command]
pub(crate) async fn report_scheduler_status(app: tauri::AppHandle) -> Result<Status, String> {
    status(app.config().identifier.clone(), None).await
}

#[tauri::command]
pub(crate) async fn report_scheduler_set_enabled(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<Status, String> {
    use tauri::Manager;
    if window.label() != "main" {
        return Err("仅主窗口可管理本机任务".into());
    }
    status(
        window.app_handle().config().identifier.clone(),
        Some(enabled),
    )
    .await
}

#[tauri::command]
pub(crate) fn report_scheduler_take_trigger(pending: tauri::State<'_, Pending>) -> bool {
    pending.take()
}

#[cfg(any(windows, test))]
fn storage_ready(available: u64, state_bytes: u64) -> bool {
    // Leave the project floor intact, including a backup, candidate and
    // readback-sized reserve, with headroom for report projections.
    let required = (40u64 << 30)
        .saturating_add(64 << 20)
        .saturating_add(state_bytes.saturating_mul(3));
    state_bytes > 0 && available >= required
}

#[cfg(windows)]
fn existing_ledger_ready(path: &std::path::Path) -> bool {
    let Some(root) = path.parent().and_then(std::path::Path::parent) else {
        return false;
    };
    std::fs::metadata(path)
        .ok()
        .filter(|metadata| metadata.is_file())
        .is_some_and(|metadata| {
            fs2::available_space(root).is_ok_and(|space| storage_ready(space, metadata.len()))
        })
}

#[tauri::command]
pub(crate) fn report_scheduler_ready(app: tauri::AppHandle) -> bool {
    #[cfg(windows)]
    {
        instance::interactive_session()
            && crate::safe_path(&app, "data/app-state.json")
                .is_ok_and(|path| existing_ledger_ready(&path))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        true
    }
}

#[cfg(windows)]
pub(crate) fn begin(
    config: &tauri::utils::config::Config,
    launch: Launch,
    pending: &Pending,
    lease: &instance::DataRootLease,
) -> Result<Option<instance::Instance>, String> {
    use tauri::utils::config::AppDirectoriesOverride;
    let scope = instance::scope(&config.identifier, &instance::current_sid()?);
    let owner = instance::Instance::acquire(&scope, launch)?;
    if owner.is_some() && launch == Launch::Scheduled {
        // An unattended launch must never initialize a new ledger or expose
        // financial information to a locked/disconnected Windows session.
        if !instance::interactive_session() {
            return Ok(None);
        }
        // Respect compile-time isolation before Tauri initializes. Never
        // silently fall back to a normal profile under an override.
        let profile = match &config.app.app_directories_override {
            Some(AppDirectoriesOverride::Root(root)) => root.clone(),
            Some(AppDirectoriesOverride::Directories(paths)) => {
                paths.config.clone().ok_or("独立配置未指定配置目录")?
            }
            None => dirs::config_dir()
                .ok_or("无法读取当前用户配置目录")?
                .join(&config.identifier),
        };
        if !profile.is_absolute() {
            return Err("定时启动要求独立配置使用绝对路径".into());
        }
        let path = profile.join("storage-config.json");
        crate::reject_links(&path)?;
        let storage = crate::read_storage_config_at(&path)?;
        if config.app.app_directories_override.is_some() && storage.data_root_mode != "custom" {
            return Err("独立配置必须指定独立账本".into());
        }
        let root = crate::desktop_base_dir(storage)?;
        let state = root.join("data").join("app-state.json");
        crate::reject_links(&state)?;
        if !existing_ledger_ready(&state) {
            return Ok(None);
        }
        lease.acquire(&root)?;
        pending.trigger();
    }
    Ok(owner)
}

#[cfg(any(windows, test))]
fn same_action(path: &str, arguments: &str, executable: &str) -> bool {
    path == executable && arguments == ARGUMENT
}

#[cfg(any(windows, test))]
fn task_xml(executable: &str, sid: &str, manual_only: bool) -> Result<String, String> {
    if executable.contains(['"', '%'])
        || executable.chars().any(char::is_control)
        || !sid.starts_with("S-1-")
        || !sid[4..].chars().all(|c| c.is_ascii_digit() || c == '-')
    {
        return Err("无法安全表示任务路径或用户标识".into());
    }
    let command = executable
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    // January's monthly trigger also checks the previous year independently.
    // Parallel lets a future trigger forward to an already open application.
    // No timeout, battery switch or task disable may kill the user's session.
    let triggers = if manual_only {
        String::new()
    } else {
        format!(
            r#"<Triggers>
    <CalendarTrigger>
      <StartBoundary>2024-01-07T23:00:00+08:00</StartBoundary>
      <ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek><Sunday/></DaysOfWeek></ScheduleByWeek>
    </CalendarTrigger>
    <CalendarTrigger>
      <StartBoundary>2024-01-01T08:00:00+08:00</StartBoundary>
      <ScheduleByMonth>
        <DaysOfMonth><Day>1</Day></DaysOfMonth>
        <Months><January/><February/><March/><April/><May/><June/><July/><August/><September/><October/><November/><December/></Months>
      </ScheduleByMonth>
    </CalendarTrigger>
    <LogonTrigger><UserId>{sid}</UserId></LogonTrigger>
    <SessionStateChangeTrigger><UserId>{sid}</UserId><StateChange>SessionUnlock</StateChange></SessionStateChangeTrigger>
  </Triggers>"#
        )
    };
    Ok(format!(
        r#"<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>{MARKER}</Description></RegistrationInfo>
  {triggers}
  <Principals>
    <Principal id="User"><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="User"><Exec><Command>{command}</Command><Arguments>{ARGUMENT}</Arguments></Exec></Actions>
</Task>"#
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_or_missing_ledger_and_full_volume_defer() {
        let threshold = (40u64 << 30) + (64 << 20) + 300;
        assert!(!storage_ready(threshold, 0));
        assert!(!storage_ready(threshold - 1, 100));
        assert!(storage_ready(threshold, 100));
        assert!(!storage_ready(u64::MAX - 1, u64::MAX));
    }

    #[test]
    fn scheduled_entry_accepts_exactly_one_fixed_argument() {
        assert_eq!(parse_launch(&[]), Some(Launch::Interactive));
        assert_eq!(
            parse_launch(&["--scheduled-reports"]),
            Some(Launch::Scheduled)
        );
        for args in [
            &["--scheduled-reports=other"][..],
            &["--scheduled-reports", "--scheduled-reports"],
            &["--scheduled-reports", "--ai-selftest"],
            &["--ai-selftest", "--scheduled-reports"],
            &["--scheduled-reports", "--root", "C:\\external"],
            &["--scheduled-reports", "--script=other"],
            &["--scheduled-reports", "weekly:2026-W53"],
        ] {
            assert_eq!(parse_launch(args), None);
        }
    }

    #[test]
    fn queued_events_survive_late_webview_subscription_and_coalesce() {
        let pending = Pending::default();
        assert!(!pending.take());
        pending.trigger();
        pending.trigger();
        assert!(pending.take());
        assert!(!pending.take());
        pending.trigger();
        assert!(pending.take());
    }

    #[test]
    fn task_is_interactive_non_elevated_and_uses_fixed_beijing_boundaries() {
        let xml = task_xml(r"C:\My Apps\A&B\tracker.exe", "S-1-5-21-123", false).unwrap();
        for marker in [
            r"<Command>C:\My Apps\A&amp;B\tracker.exe</Command>",
            "<Arguments>--scheduled-reports</Arguments>",
            "<UserId>S-1-5-21-123</UserId>",
            "<LogonType>InteractiveToken</LogonType>",
            "<RunLevel>LeastPrivilege</RunLevel>",
            "<WakeToRun>false</WakeToRun>",
            "<StartWhenAvailable>true</StartWhenAvailable>",
            "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
            "<Sunday/>",
            "T23:00:00+08:00",
            "<Day>1</Day>",
            "<Months>",
            "T08:00:00+08:00",
            "<LogonTrigger>",
            "<StateChange>SessionUnlock</StateChange>",
        ] {
            assert!(xml.contains(marker), "missing {marker}");
        }
        assert_eq!(xml.matches("<Exec>").count(), 1);
        assert!(!xml.contains("PowerShell"));
        assert!(!xml.contains("Password"));
        assert!(task_xml("bad\npath", "S-1-5-21-123", false).is_err());
        let manual = task_xml(r"C:\Synthetic\validation.exe", "S-1-5-21-123", true).unwrap();
        assert!(!manual.contains("Trigger"));
    }

    #[test]
    fn cannot_take_over_foreign_tasks_or_retarget_the_executable() {
        let executable = r"C:\Apps\tracker.exe";
        let arguments = "--scheduled-reports";
        assert!(same_action(executable, arguments, executable));
        assert!(!same_action(
            r"D:\Elsewhere\tracker.exe",
            arguments,
            executable
        ));
        assert!(!same_action(
            executable,
            "--scheduled-reports bad",
            executable
        ));
    }
}
