//! Use Task Scheduler's local COM service directly. Queries never register,
//! refresh or remove a definition. Registration requires an explicit enable.
use super::{instance, same_action, task_xml, Status, ARGUMENT, MARKER};
use windows::{
    core::{Interface, BSTR},
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, VARIANT_FALSE},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            TaskScheduler::{
                IExecAction, IRegisteredTask, ITaskDefinition, ITaskFolder, ITaskService,
                TaskScheduler, TASK_CREATE, TASK_LOGON_INTERACTIVE_TOKEN, TASK_RUNLEVEL_LUA,
            },
            Variant::VARIANT,
        },
    },
};

struct Apartment;

impl Apartment {
    fn open() -> windows::core::Result<Self> {
        // SAFETY: all interfaces and this guard live on one blocking thread.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self)
    }

    fn connect(&self) -> windows::core::Result<ITaskService> {
        // SAFETY: an empty server/user/password selects this machine and token.
        unsafe {
            let service: ITaskService =
                CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
            let empty = VARIANT::default();
            service.Connect(&empty, &empty, &empty, &empty)?;
            Ok(service)
        }
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: balances the successful CoInitializeEx above.
        unsafe { CoUninitialize() }
    }
}

fn lookup(folder: &ITaskFolder, name: &BSTR) -> windows::core::Result<Option<IRegisteredTask>> {
    // SAFETY: scoped, exact task name, never a wildcard or a remote folder.
    match unsafe { folder.GetTask(name) } {
        Ok(task) => Ok(Some(task)),
        Err(e) if e.code() == ERROR_FILE_NOT_FOUND.to_hresult() => Ok(None),
        Err(e) => Err(e),
    }
}

fn matches_definition(
    service: &ITaskService,
    definition: &ITaskDefinition,
    executable: &str,
    sid: &str,
    manual_only: bool,
) -> windows::core::Result<bool> {
    // SAFETY: all COM out-parameters have their declared ABI types. Some
    // Windows versions return a resolved domain account instead of the SID.
    unsafe {
        let mut description = BSTR::default();
        definition
            .RegistrationInfo()?
            .Description(&mut description)?;
        let principal = definition.Principal()?;
        let mut user = BSTR::default();
        let mut logon = Default::default();
        let mut level = Default::default();
        principal.UserId(&mut user)?;
        principal.LogonType(&mut logon)?;
        principal.RunLevel(&mut level)?;
        let login = service.ConnectedUser()?.to_string();
        let account = format!("{}\\{login}", service.ConnectedDomain()?);
        let username = user.to_string();
        // On local accounts IPrincipal can return just the short username.
        // Windows' serialized principal retains the unambiguous SID. Never
        // trust a short name alone or match a SID in a logon trigger.
        let mut xml = BSTR::default();
        definition.XmlText(&mut xml)?;
        let sid_element = format!("<UserId>{sid}</UserId>");
        let principal_matches = xml
            .to_string()
            .split_once("<Principals>")
            .and_then(|(_, rest)| rest.split_once("</Principals>"))
            .is_some_and(|(principals, _)| principals.contains(&sid_element));
        if description != MARKER
            || (user != sid
                && (!principal_matches
                    || !(username.eq_ignore_ascii_case(&account)
                        || username.eq_ignore_ascii_case(&login))))
            || logon != TASK_LOGON_INTERACTIVE_TOKEN
            || level != TASK_RUNLEVEL_LUA
        {
            return Ok(false);
        }
        let actions = definition.Actions()?;
        let mut count = 0;
        definition.Triggers()?.Count(&mut count)?;
        if count != if manual_only { 0 } else { 4 } {
            return Ok(false);
        }
        actions.Count(&mut count)?;
        if count != 1 {
            return Ok(false);
        }
        let action = actions.get_Item(1)?.cast::<IExecAction>()?;
        let mut path = BSTR::default();
        let mut arguments = BSTR::default();
        let mut directory = BSTR::default();
        action.Path(&mut path)?;
        action.Arguments(&mut arguments)?;
        action.WorkingDirectory(&mut directory)?;
        let settings = definition.Settings()?;
        let mut wake = VARIANT_FALSE;
        settings.WakeToRun(&mut wake)?;
        Ok(directory.is_empty()
            && !wake.as_bool()
            && same_action(&path.to_string(), &arguments.to_string(), executable))
    }
}

fn inspect(
    service: &ITaskService,
    registered: &IRegisteredTask,
    executable: &str,
    sid: &str,
    manual_only: bool,
) -> Result<bool, String> {
    // SAFETY: read-only getters on the current thread's task interface.
    let definition = unsafe { registered.Definition() }.map_err(|e| e.to_string())?;
    if !matches_definition(service, &definition, executable, sid, manual_only)
        .map_err(|e| e.to_string())?
    {
        return Err("同名计划任务与本机入口、权限或用户不符，已保留原任务".into());
    }
    unsafe { registered.Enabled() }
        .map(|enabled| enabled.as_bool())
        .map_err(|e| e.to_string())
}

pub(super) fn query(identifier: &str, requested: Option<bool>) -> Result<Status, String> {
    let sid = instance::current_sid()?;
    let path = std::env::current_exe().map_err(|e| e.to_string())?;
    crate::reject_links(&path)?;
    let executable = path.to_str().ok_or("当前程序路径不可用")?.to_owned();
    // Only a debug validation build with a dedicated UUID can create a
    // triggerless test task. Neither IPC nor argv controls the namespace.
    let validation_id = identifier
        .strip_prefix("org.wealthgrowthtracker.validation.")
        .filter(|id| {
            cfg!(debug_assertions)
                && id.len() == 32
                && id.bytes().all(|b| b.is_ascii_hexdigit())
                && path
                    .file_name()
                    .is_some_and(|name| name == "validation.exe")
        });
    let manual_only = validation_id.is_some();
    let task_name = match validation_id {
        Some(id) => format!("WealthGrowthTracker.ScheduledReports.Validation.{id}"),
        None => instance::scope(identifier, &sid),
    };
    let xml = task_xml(&executable, &sid, manual_only)?;
    let apartment = Apartment::open().map_err(|e| e.to_string())?;
    let service = apartment.connect().map_err(|e| e.to_string())?;
    let name = BSTR::from(&task_name);
    // SAFETY: only the local root folder, never a user-supplied path.
    let folder = unsafe { service.GetFolder(&BSTR::from("\\")) }.map_err(|e| e.to_string())?;
    let existing = lookup(&folder, &name).map_err(|e| e.to_string())?;
    let enabled = if let Some(task) = existing.as_ref() {
        inspect(&service, task, &executable, &sid, manual_only)?
    } else {
        false
    };
    let mut status = Status {
        supported: true,
        enabled,
        task_name,
        executable,
        arguments: ARGUMENT,
        reason: existing.is_none().then(|| "尚未注册本机任务".into()),
    };
    let Some(enable) = requested.filter(|value| *value != enabled) else {
        return Ok(status);
    };
    // SAFETY: toggle only a verified managed definition. TASK_CREATE fails
    // on a concurrent creator and cannot overwrite an unrelated task.
    unsafe {
        if let Some(task) = existing {
            task.SetEnabled(enable.into()).map_err(|e| e.to_string())?;
        } else {
            let empty = VARIANT::default();
            folder
                .RegisterTask(
                    &name,
                    &BSTR::from(xml),
                    TASK_CREATE.0,
                    &VARIANT::from(sid.as_str()),
                    &empty,
                    TASK_LOGON_INTERACTIVE_TOKEN,
                    &empty,
                )
                .map_err(|e| format!("Windows 计划任务注册失败：{e}"))?;
        }
    }
    let persisted = lookup(&folder, &name)
        .map_err(|e| e.to_string())?
        .ok_or("计划任务状态无法读回")?;
    status.enabled = inspect(&service, &persisted, &status.executable, &sid, manual_only)?;
    if status.enabled != enable {
        return Err("计划任务启用状态与请求不一致".into());
    }
    status.reason = None;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_accepts_definition_without_registering_it() {
        let apartment = Apartment::open().unwrap();
        let service = apartment.connect().unwrap();
        let sid = instance::current_sid().unwrap();
        let executable = r"C:\Synthetic\App & test\tracker.exe";
        let xml = task_xml(executable, &sid, false).unwrap();
        // SAFETY: this task exists only in memory. No registration API or
        // production task is touched, including when an assertion fails.
        unsafe {
            let definition = service.NewTask(0).unwrap();
            definition.SetXmlText(&BSTR::from(xml)).unwrap();
            assert!(matches_definition(&service, &definition, executable, &sid, false).unwrap());
            assert!(!matches_definition(&service, &definition, "other", &sid, false).unwrap());
            assert!(
                !matches_definition(&service, &definition, executable, "S-1-0-0", false).unwrap()
            );
            let mut count = 0;
            definition.Triggers().unwrap().Count(&mut count).unwrap();
            assert_eq!(count, 4);
            let manual = task_xml(executable, &sid, true).unwrap();
            definition.SetXmlText(&BSTR::from(manual)).unwrap();
            assert!(matches_definition(&service, &definition, executable, &sid, true).unwrap());
            assert!(!matches_definition(&service, &definition, executable, &sid, false).unwrap());
        }
    }
}
