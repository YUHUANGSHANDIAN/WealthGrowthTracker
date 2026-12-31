//! Global events give each Windows user one app owner across sessions.
//! Only two signals cross the process boundary: show and check. No user
//! paths, ledger contents, or command strings are accepted over IPC.
use super::{Launch, Pending};
use sha2::{Digest, Sha256};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager};
use windows::{
    core::{HSTRING, PWSTR},
    Win32::{
        Foundation::{
            GetLastError, LocalFree, ERROR_ALREADY_EXISTS, HANDLE, HLOCAL, WAIT_OBJECT_0,
        },
        Security::{
            Authorization::ConvertSidToStringSidW, GetTokenInformation, TokenUser, TOKEN_QUERY,
            TOKEN_USER,
        },
        System::{
            RemoteDesktop::{
                WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx,
                WTSINFOEXW, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK,
            },
            Threading::{
                CreateEventW, GetCurrentProcess, OpenProcessToken, SetEvent,
                WaitForMultipleObjects, INFINITE,
            },
        },
    },
};

pub(super) fn current_sid() -> Result<String, String> {
    // SAFETY: the token is owned until all SID reads have completed. The
    // aligned buffer includes TOKEN_USER followed by the variable-length SID.
    unsafe {
        let mut raw = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw).map_err(|e| e.to_string())?;
        let token = OwnedHandle::from_raw_handle(raw.0);
        let mut bytes = 0;
        let _ = GetTokenInformation(raw, TokenUser, None, 0, &mut bytes);
        if bytes < size_of::<TOKEN_USER>() as u32 {
            return Err("无法读取 Windows 用户身份".into());
        }
        let mut buffer = vec![0usize; (bytes as usize).div_ceil(size_of::<usize>())];
        GetTokenInformation(
            HANDLE(token.as_raw_handle()),
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            bytes,
            &mut bytes,
        )
        .map_err(|e| e.to_string())?;
        let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
        let mut sid = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut sid).map_err(|e| e.to_string())?;
        let result = sid.to_string().map_err(|e| e.to_string());
        let _ = LocalFree(Some(HLOCAL(sid.0.cast())));
        result
    }
}

pub(super) fn interactive_session() -> bool {
    let mut buffer = PWSTR::null();
    let mut bytes = 0;
    // SAFETY: check the response size and level before reading the union.
    // Disconnected, locked and indeterminate sessions all defer to unlock.
    unsafe {
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut bytes,
        )
        .is_err()
            || buffer.is_null()
        {
            return false;
        }
        let ready = if bytes as usize >= size_of::<WTSINFOEXW>() {
            let info = &*buffer.0.cast::<WTSINFOEXW>();
            info.Level == 1
                && info.Data.WTSInfoExLevel1.SessionState == WTSActive
                && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
        } else {
            false
        };
        WTSFreeMemory(buffer.0.cast());
        ready
    }
}

pub(super) fn scope(identifier: &str, sid: &str) -> String {
    let hash = Sha256::digest(format!("{identifier}:{sid}"));
    format!("WealthGrowthTracker.ScheduledReports.{hash:x}")
}

fn event(name: &str) -> Result<(OwnedHandle, bool), String> {
    let name = HSTRING::from(name);
    // SAFETY: Windows returns a new handle to the named auto-reset event.
    // Capture GetLastError immediately so an existing owner is never missed.
    unsafe {
        let handle = CreateEventW(None, false, false, &name)
            .map_err(|e| format!("无法获取应用互斥事件：{e}"))?;
        let exists = GetLastError() == ERROR_ALREADY_EXISTS;
        Ok((OwnedHandle::from_raw_handle(handle.0), exists))
    }
}

pub(crate) struct Instance {
    focus: OwnedHandle,
    trigger: OwnedHandle,
}

impl Instance {
    pub(crate) fn acquire(scope: &str, launch: Launch) -> Result<Option<Self>, String> {
        // Create focus first. When trigger already exists both events are
        // available, including while the owner is still starting its webview.
        let (focus, _) = event(&format!(r"Global\{scope}.focus"))?;
        let (trigger, already_running) = event(&format!(r"Global\{scope}.trigger"))?;
        if already_running {
            let target = match launch {
                Launch::Interactive => &focus,
                Launch::Scheduled => &trigger,
            };
            // SAFETY: both owned handles remain live until the signal returns.
            unsafe { SetEvent(HANDLE(target.as_raw_handle())) }.map_err(|e| e.to_string())?;
            return Ok(None);
        }
        Ok(Some(Self { focus, trigger }))
    }

    pub(crate) fn listen(self, app: tauri::AppHandle) -> std::io::Result<()> {
        std::thread::Builder::new()
            .name("scheduled-report-events".into())
            .spawn(move || loop {
                match self.wait(INFINITE) {
                    Some(Launch::Scheduled) => {
                        app.state::<Pending>().trigger();
                        let _ = app.emit_to("main", "scheduled-reports", ());
                    }
                    Some(Launch::Interactive) => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                    None => {
                        // Never silently release exclusivity with a live writer.
                        app.exit(1);
                        break;
                    }
                }
            })?;
        Ok(())
    }

    fn wait(&self, timeout: u32) -> Option<Launch> {
        let handles = [
            HANDLE(self.trigger.as_raw_handle()),
            HANDLE(self.focus.as_raw_handle()),
        ];
        // SAFETY: self owns both handles for the entire wait.
        let ready = unsafe { WaitForMultipleObjects(&handles, false, timeout) };
        match ready {
            WAIT_OBJECT_0 => Some(Launch::Scheduled),
            value if value.0 == WAIT_OBJECT_0.0 + 1 => Some(Launch::Interactive),
            _ => None,
        }
    }
}

// Keep a separate per-root reservation across the whole read/backup/commit
// sequence, even for two Windows users or two isolated app identifiers.
// No lock file is added to the user's ledger or included in backups.
#[derive(Default)]
pub(crate) struct DataRootLease(Mutex<Option<(PathBuf, OwnedHandle)>>);

impl DataRootLease {
    pub(crate) fn acquire(&self, root: &Path) -> Result<(), String> {
        self.with_root(root, false, || Ok(()))
    }

    pub(crate) fn switch<T>(
        &self,
        root: &Path,
        commit_config: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        crate::reject_links(root)?;
        self.with_root(root, true, commit_config)
    }

    fn with_root<T>(
        &self,
        root: &Path,
        switching: bool,
        operation: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let mut current = self.0.lock().map_err(|_| "账本互斥状态不可用")?;
        let canonical = match root.canonicalize() {
            Ok(path) => path,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Before first use, the parent might not exist either.
                let mut ancestor = root;
                while !ancestor.exists() {
                    ancestor = ancestor.parent().ok_or("找不到账本的父目录")?;
                }
                ancestor
                    .canonicalize()
                    .map_err(|e| e.to_string())?
                    .join(root.strip_prefix(ancestor).map_err(|e| e.to_string())?)
            }
            Err(e) => return Err(e.to_string()),
        };
        if current.as_ref().is_some_and(|(path, _)| path == &canonical) {
            return operation();
        }
        // An external config edit cannot redirect a later leg of a pending
        // transaction. Only the app's explicit switch/recovery can rebind.
        if current.is_some() && !switching {
            return Err("数据根在应用外发生变化，请关闭后重新核对账本".into());
        }
        let digest = Sha256::digest(canonical.to_string_lossy().to_lowercase().as_bytes());
        let (handle, taken) = event(&format!(r"Global\WealthGrowthTracker.DataRoot.{digest:x}"))?;
        if taken {
            return Err("账本正由其他应用实例使用，已暂停读写".into());
        }
        let result = operation()?;
        *current = Some((canonical, handle));
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_across_processes_and_releases_on_exit() {
        const CHILD: &str = "WGT_TEST_INSTANCE_SCOPE";
        if let Ok(name) = std::env::var(CHILD) {
            assert!(Instance::acquire(&name, Launch::Scheduled)
                .unwrap()
                .is_none());
            assert!(Instance::acquire(&name, Launch::Interactive)
                .unwrap()
                .is_none());
            return;
        }
        let name = scope(
            &format!("test-{}", std::process::id()),
            &current_sid().unwrap(),
        );
        let owner = Instance::acquire(&name, Launch::Interactive)
            .unwrap()
            .unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "scheduler::instance::tests::forwards_across_processes_and_releases_on_exit",
            ])
            .env(CHILD, &name)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(owner.wait(2000), Some(Launch::Scheduled));
        assert_eq!(owner.wait(2000), Some(Launch::Interactive));
        assert_eq!(owner.wait(0), None);
        drop(owner);
        assert!(Instance::acquire(&name, Launch::Scheduled)
            .unwrap()
            .is_some());
    }

    #[test]
    fn second_application_identity_cannot_open_the_same_root() {
        let root = std::env::temp_dir().join(format!("wgt-lease-{}", std::process::id()));
        let first = DataRootLease::default();
        let other = DataRootLease::default();
        first.acquire(&root).unwrap();
        first.acquire(&root).unwrap();
        assert!(other.acquire(&root).is_err());
        drop(first);
        other.acquire(&root).unwrap();
        assert_ne!(scope("app", "A"), scope("app", "B"));
        assert_ne!(scope("app", "A"), scope("app-test", "A"));
    }

    #[test]
    fn rejects_external_root_changes_and_keeps_old_lease_on_failed_switch() {
        let old = std::env::temp_dir().join(format!("wgt-old-{}", std::process::id()));
        let new = std::env::temp_dir().join(format!("wgt-new-{}", std::process::id()));
        let owner = DataRootLease::default();
        let other = DataRootLease::default();
        owner.acquire(&old).unwrap();
        assert!(owner.acquire(&new).is_err());
        assert!(owner
            .switch(&new, || Err::<(), _>("simulated failure".into()))
            .is_err());
        assert!(other.acquire(&old).is_err());
        owner.switch(&new, || Ok(())).unwrap();
        assert!(other.acquire(&new).is_err());
        other.acquire(&old).unwrap();
    }
}
