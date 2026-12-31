//! «Открывать при входе»: системный список объектов входа (`SMAppService`, macOS 13+). Человек
//! видит Shade в Системных настройках и может убрать его там, поэтому состояние всегда
//! спрашиваем у системы и у себя не храним.

use objc::runtime::{Class, Object, BOOL, YES};
use objc::{msg_send, sel, sel_impl};
use std::ffi::CStr;

#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LoginItem {
    Off,
    On,
    /// Включено, но человек запретил его в Системных настройках.
    NeedsApproval,
    /// Система такое не умеет или не знает эту сборку (запуск из разработки).
    Unavailable,
}

fn service() -> Option<*mut Object> {
    let class = Class::get("SMAppService")?;
    let s: *mut Object = unsafe { msg_send![class, mainAppService] };
    (!s.is_null()).then_some(s)
}

pub fn status() -> LoginItem {
    let Some(s) = service() else { return LoginItem::Unavailable };
    let code: i64 = unsafe { msg_send![s, status] };
    from_code(code)
}

/// `notFound` система отвечает и про программу, которую ещё ни разу не включали.
fn from_code(code: i64) -> LoginItem {
    match code {
        1 => LoginItem::On,
        2 => LoginItem::NeedsApproval,
        0 | 3 => LoginItem::Off,
        _ => LoginItem::Unavailable,
    }
}

pub fn set(on: bool) -> Result<LoginItem, String> {
    let s = service().ok_or("SMAppService is not available")?;
    let mut error: *mut Object = std::ptr::null_mut();
    let ok: BOOL = unsafe {
        if on {
            msg_send![s, registerAndReturnError: &mut error]
        } else {
            msg_send![s, unregisterAndReturnError: &mut error]
        }
    };
    let now = status();
    // «Нужно разрешение» система возвращает ошибкой, но это состояние, а не сбой
    if ok == YES || now == LoginItem::NeedsApproval || (!on && now == LoginItem::Off) {
        return Ok(now);
    }
    Err(describe(error))
}

fn describe(error: *mut Object) -> String {
    if error.is_null() {
        return "unknown error".into();
    }
    unsafe {
        let text: *mut Object = msg_send![error, localizedDescription];
        let p: *const std::ffi::c_char = msg_send![text, UTF8String];
        if p.is_null() { "unknown error".into() } else { CStr::from_ptr(p).to_string_lossy().into_owned() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_the_system_ones() {
        assert_eq!(from_code(0), LoginItem::Off);
        assert_eq!(from_code(1), LoginItem::On);
        assert_eq!(from_code(2), LoginItem::NeedsApproval);
        assert_eq!(from_code(3), LoginItem::Off);
        assert_eq!(from_code(9), LoginItem::Unavailable);
    }

    #[test]
    fn asking_the_system_changes_nothing() {
        // Тестовая сборка не программа: ответ любой, главное, что не падает
        let _ = status();
    }
}
