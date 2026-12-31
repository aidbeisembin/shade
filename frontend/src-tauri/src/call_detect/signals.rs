//! Сигналы созвона на Mac: кто держит микрофон, кто играет звук, кто пометил звонок.
//!
//! Звук не слушается, адреса и названия вкладок не читаются, новых разрешений macOS не нужно:
//! это список звуковых процессов Core Audio (macOS 14+) и открытый список «не засыпать»
//! (`IOPMCopyAssertionsByProcess`). Из текста пометок наружу выходит только вид звонка.
//!
//! Этот же файл собирает программа замера `tools/call-probe`, поэтому здесь нет зависимостей
//! от остального Shade.

use cidre::{cf, core_audio as ca, ns};
use std::collections::{BTreeMap, HashMap};
use std::ffi::{c_char, c_int, c_void, CStr};
use std::path::{Path, PathBuf};

/// Пометка звонка, которую программа сама ставит в системе.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallMark {
    /// Chromium: «WebRTC has active PeerConnections».
    WebRtc,
    /// Teams: «Microsoft Teams Call in progress».
    Teams,
    /// Webex: «On a call».
    Webex,
}

/// Вид пометки по её тексту. Незнакомый текст не выходит из функции никуда.
pub fn call_mark(name: &str) -> Option<CallMark> {
    if name.contains("WebRTC has active PeerConnections") {
        Some(CallMark::WebRtc)
    } else if name.contains("Teams Call in progress") {
        Some(CallMark::Teams)
    } else if name.trim() == "On a call" {
        Some(CallMark::Webex)
    } else {
        None
    }
}

/// Одна программа со всеми её помощниками.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AppSignal {
    /// bundle id главной программы.
    pub bundle_id: String,
    pub mic: bool,
    pub output: bool,
    pub mark: Option<CallMark>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    /// macOS старше 14: списка звуковых процессов нет.
    Unsupported,
    /// Core Audio или список «не засыпать» не ответили.
    Failed(String),
}

/// Главная программа процесса.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MainApp {
    bundle_id: String,
}

/// Читатель держит кеш «процесс → программа»: путь и bundle id у живого процесса не меняются.
#[derive(Default)]
pub struct SignalReader {
    apps: HashMap<i32, Option<MainApp>>,
}

impl SignalReader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Снимок сигналов по программам, у которых есть хоть один из трёх.
    pub fn read(&mut self) -> Result<Vec<AppSignal>, ReadError> {
        if !supported() {
            return Err(ReadError::Unsupported);
        }
        let own = std::process::id() as i32;
        let mut by_app: BTreeMap<String, AppSignal> = BTreeMap::new();
        let mut seen: Vec<i32> = Vec::new();

        let processes =
            ca::System::processes().map_err(|e| ReadError::Failed(format!("process list: {e:?}")))?;
        for process in processes {
            // Процесс мог завершиться между списком и вопросом: это не сбой чтения
            let Ok(pid) = process.pid() else { continue };
            let mic = process.is_running_input().unwrap_or(false);
            let output = process.is_running_output().unwrap_or(false);
            if !mic && !output {
                continue;
            }
            seen.push(pid);
            if pid == own {
                continue;
            }
            let hal_id = process.bundle_id().map(|s| s.to_string()).unwrap_or_default();
            let Some(bundle_id) = self.main_bundle_id(pid, &hal_id, own) else { continue };
            let app = by_app.entry(bundle_id.clone()).or_default();
            app.bundle_id = bundle_id;
            app.mic |= mic;
            app.output |= output;
        }

        for (pid, name) in assertions()? {
            let Some(mark) = call_mark(&name) else { continue };
            seen.push(pid);
            if pid == own {
                continue;
            }
            let Some(bundle_id) = self.main_bundle_id(pid, "", own) else { continue };
            let app = by_app.entry(bundle_id.clone()).or_default();
            app.bundle_id = bundle_id;
            app.mark = Some(mark);
        }

        // Номера процессов переиспользуются: помним только тех, кто сейчас на виду
        self.apps.retain(|pid, _| seen.contains(pid));
        Ok(by_app.into_values().collect())
    }

    /// bundle id главной программы. `None`: свой процесс (или его помощник) либо программа
    /// без bundle id, про неё спросить всё равно нечего.
    fn main_bundle_id(&mut self, pid: i32, hal_id: &str, own: i32) -> Option<String> {
        self.apps
            .entry(pid)
            .or_insert_with(|| {
                // Свой WebKit GPU живёт отдельным процессом, но отвечает за него Shade
                if responsible_pid(pid) == Some(own) {
                    return None;
                }
                main_app(pid).or_else(|| {
                    (!hal_id.is_empty()).then(|| MainApp { bundle_id: hal_id.to_string() })
                })
            })
            .as_ref()
            .map(|a| a.bundle_id.clone())
    }
}

/// Есть ли на этом Mac список звуковых процессов.
pub fn supported() -> bool {
    macos_major() >= 14
}

pub fn macos_major() -> i64 {
    ns::ProcessInfo::current().os_version().major as i64
}

/// Помощник внутри программы (Chrome Helper) узнаётся по пути: берём внешний `.app`.
/// Системный помощник (WebKit GPU у Safari) лежит вне программы: тогда спрашиваем систему,
/// кто за него отвечает.
fn main_app(pid: i32) -> Option<MainApp> {
    let from_path = |pid: i32| process_path(pid).and_then(|p| outer_app(&p)).and_then(|p| bundle_id_at(&p));
    from_path(pid)
        .or_else(|| responsible_pid(pid).filter(|r| *r != pid).and_then(from_path))
        .map(|bundle_id| MainApp { bundle_id })
}

/// Самый внешний `.app` на пути к исполняемому файлу.
pub fn outer_app(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.components() {
        out.push(part);
        if Path::new(part.as_os_str()).extension().is_some_and(|e| e == "app") {
            return Some(out);
        }
    }
    None
}

fn bundle_id_at(app: &Path) -> Option<String> {
    let path = ns::String::with_str(app.to_str()?);
    let bundle = ns::Bundle::with_path(&path)?;
    bundle.bundle_id().map(|s| s.to_string())
}

fn process_path(pid: i32) -> Option<PathBuf> {
    extern "C" {
        fn proc_pidpath(pid: c_int, buffer: *mut c_void, size: u32) -> c_int;
    }
    let mut buf = vec![0u8; 4096];
    let len = unsafe { proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    buf.truncate(len as usize);
    String::from_utf8(buf).ok().map(PathBuf::from)
}

/// Кто отвечает за процесс. Функция системная, но не описанная: берём её по имени, и если
/// Apple её уберёт, помощники Safari останутся без имени, а остальное продолжит работать.
fn responsible_pid(pid: i32) -> Option<i32> {
    extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;
    static NAME: &CStr = c"responsibility_get_pid_responsible_for_pid";
    static ADDR: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let addr = *ADDR.get_or_init(|| unsafe { dlsym(RTLD_DEFAULT, NAME.as_ptr()) as usize });
    if addr == 0 {
        return None;
    }
    let f: extern "C" fn(c_int) -> c_int = unsafe { std::mem::transmute(addr) };
    let r = f(pid);
    (r > 0).then_some(r)
}

/// Пары «процесс, текст пометки» из системного списка «не засыпать».
fn assertions() -> Result<Vec<(i32, String)>, ReadError> {
    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMCopyAssertionsByProcess(out: *mut Option<cidre::arc::R<cf::Dictionary>>) -> c_int;
    }
    let mut dict = None;
    let code = unsafe { IOPMCopyAssertionsByProcess(&mut dict) };
    if code != 0 {
        return Err(ReadError::Failed(format!("assertions: {code}")));
    }
    let Some(dict) = dict else { return Ok(Vec::new()) };
    let name_key = cf::String::from_str("AssertName");
    let mut out = Vec::new();
    let (keys, values) = dict.keys_with_values();
    for (key, value) in keys.into_iter().zip(values) {
        let Some(pid) = key.try_as_number().and_then(|n| n.to_i32()) else { continue };
        if value.get_type_id() != cf::Array::type_id() {
            continue;
        }
        let list: &cf::ArrayOf<cf::Type> = unsafe { std::mem::transmute(value) };
        for item in list.iter() {
            if item.get_type_id() != cf::Dictionary::type_id() {
                continue;
            }
            let item: &cf::Dictionary = unsafe { std::mem::transmute(item) };
            if let Some(name) = item.value(name_key.as_ref()).and_then(|v| v.try_as_string()) {
                out.push((pid, name.to_string()));
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_are_known_texts_only() {
        assert_eq!(call_mark("WebRTC has active PeerConnections"), Some(CallMark::WebRtc));
        assert_eq!(call_mark("Microsoft Teams Call in progress"), Some(CallMark::Teams));
        assert_eq!(call_mark("On a call"), Some(CallMark::Webex));
        assert_eq!(call_mark("Playing audio"), None);
        assert_eq!(call_mark("On a call with Anna"), None);
        assert_eq!(call_mark(""), None);
    }

    #[test]
    fn helper_path_leads_to_the_outer_app() {
        let p = "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper";
        assert_eq!(outer_app(Path::new(p)), Some(PathBuf::from("/Applications/Google Chrome.app")));
        assert_eq!(outer_app(Path::new("/usr/sbin/coreaudiod")), None);
    }

    #[test]
    fn reads_without_failing_on_a_live_mac() {
        // Настоящий вызов: на раннере и на Mac владельца чтение не требует разрешений
        let mut reader = SignalReader::new();
        match reader.read() {
            Ok(_) | Err(ReadError::Unsupported) => {}
            Err(e) => panic!("{e:?}"),
        }
    }
}
